/**
 * The copyright in this software is being made available under the BSD License,
 * included below. This software may be subject to other third party and contributor
 * rights, including patent rights, and no such rights are granted under this license.
 *
 * Copyright (c) 2013, Dash Industry Forum.
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *  * Redistributions of source code must retain the above copyright notice, this
 *  list of conditions and the following disclaimer.
 *  * Redistributions in binary form must reproduce the above copyright notice,
 *  this list of conditions and the following disclaimer in the documentation and/or
 *  other materials provided with the distribution.
 *  * Neither the name of Dash Industry Forum nor the names of its
 *  contributors may be used to endorse or promote products derived from this software
 *  without specific prior written permission.
 *
 *  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS AS IS AND ANY
 *  EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 *  WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.
 *  IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT,
 *  INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT
 *  NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
 *  PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 *  WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 *  ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
 *  POSSIBILITY OF SUCH DAMAGE.
 */

/**
 * The playhead a player without holes in its buffer would have. A defended
 * stream's buffer level is measured against it.
 *
 * The scheduler sends the next burst once the buffer level, the buffered end
 * less the playhead, falls below its target, and it looks every 500 ms. A level
 * read off the real playhead turns each title's holes into its own request timing,
 * which leaks information when videos are defended.
 *
 * This clock starts where playback starts and runs on the wall clock at the
 * playback rate. It stops only where a player without holes would stop: on a
 * pause, and where the buffer ends, until the next append. No runtime seek
 * moves it, so what a seek costs the real playhead never reaches the level.
 * A manual seek starts it again from where playback resumes.
 *
 * Times are wall-clock seconds (`nowInSeconds`) and media seconds.
 *
 * @returns {Object} The clock.
 */

// One clock per player (DodgeHandler.getPlayheadClock). BufferController reads it to compute the buffer level
// of a defended stream: level = buffered end - clock time, instead of buffered end - video.currentTime.
export function createPlayheadClock() {
    // isAnchored: the clock has a start position (set by the first play()).
    let isAnchored = false;
    // isRunning: playing (not paused); the clock advances only while running.
    let isRunning = false;
    // The clock's media time at the wall-clock moment wallClockInSeconds; advanced lazily by _advance().
    let timeInSeconds = 0;
    let wallClockInSeconds = 0;
    let playbackRate = 1;
    // Media time played while running, at the playback rate, never capped by the buffer ends:
    // how far a player whose media never ran out would have played.
    let runInSeconds = 0;
    // Per media type ('video', 'audio'), where its buffered media ends; the clock never passes the lowest.
    const bufferEndsInSeconds = new Map();

    // The earliest buffered end over all media types: playback cannot go past it without stalling.
    function _getEarliestBufferEnd() {
        let earliestInSeconds = Infinity;
        bufferEndsInSeconds.forEach((endInSeconds) => {
            earliestInSeconds = Math.min(earliestInSeconds, endInSeconds);
        });
        return earliestInSeconds;
    }

    // Move the clock forward by the wall time elapsed since the last call, times the playback rate,
    // capped at the earliest buffer end.
    function _advance(nowInSeconds) {
        if (isRunning) {
            const stepInSeconds = playbackRate * (nowInSeconds - wallClockInSeconds);
            runInSeconds += stepInSeconds;
            // Never back: an end reported below the clock leaves it where it is.
            timeInSeconds = Math.max(timeInSeconds,
                Math.min(timeInSeconds + stepInSeconds, _getEarliestBufferEnd()));
        }
        wallClockInSeconds = nowInSeconds;
    }

    /**
     * Playback is under way at media time `playheadInSeconds`. The first call
     * starts the clock there. Later ones, after a pause or a seek of the
     * runtime's own, leave its time alone: the real playhead is behind
     * it by what the seek cost.
     *
     * @param {number} nowInSeconds - Wall clock.
     * @param {number} playheadInSeconds - The real playhead.
     */
    function play(nowInSeconds, playheadInSeconds) {
        // First play (or first after forget()): start at the real playhead position.
        if (!isAnchored) {
            isAnchored = true;
            timeInSeconds = playheadInSeconds;
        } else {
            // Resuming: ignore the real playhead, which a runtime seek may have pulled
            // back; catch up to now.
            _advance(nowInSeconds);
        }
        isRunning = true;
        wallClockInSeconds = nowInSeconds;
    }

    /**
     * Called on PLAYBACK_PAUSED (DodgeHandler); the clock stops where it is.
     * 
     * @param {number} nowInSeconds - Wall clock.
     */
    function pause(nowInSeconds) {
        _advance(nowInSeconds);
        isRunning = false;
    }

    /**
     * A manual seek, or a new source: the clock starts again at the next
     * `play`, and the buffered ends are reported afresh.
     * 
     * Called on PLAYBACK_SEEKING (a manual seek; dash.js's internal gap seeks
     * do not fire it), a new extended manifest, a stream teardown and reset; the
     * next play() re-anchors at the new position.
     */
    function forget() {
        isAnchored = false;
        isRunning = false;
        bufferEndsInSeconds.clear();
    }

    /**
     * Playback rate changes; time so far is accounted at the old rate first.
     * 
     * @param {number} nowInSeconds - Wall clock.
     * @param {number} rate - The new playback rate.
     */
    function setRate(nowInSeconds, rate) {
        _advance(nowInSeconds);
        playbackRate = rate;
    }

    /**
     * Where a player without holes would stop for want of `type`'s media.
     * 
     * Reported by the Dodge buffer controller override whenever it updates a
     * defended stream's level: the real buffered end plus the mock buffer (the
     * real end alone in the trailing phase).
     *
     * @param {string} type
     * @param {number} endInSeconds
     */
    function setEnd(type, endInSeconds) {
        bufferEndsInSeconds.set(type, endInSeconds);
    }

    /**
     * The value the level is measured against; NaN means "no playback yet"
     * and callers treat it as such.
     * 
     * @param {number} nowInSeconds - Wall clock.
     * @returns {number} The clock's media time in seconds, or NaN before playback has started.
     */
    function getTime(nowInSeconds) {
        if (!isAnchored) {
            return NaN;
        }
        _advance(nowInSeconds);
        return timeInSeconds;
    }

    /**
     * Media time played since the clock was created, while it ran, and at the
     * playback rate, past the buffer ends: what a player whose media never ran
     * out would have played. Only differences mean anything. The trailing phase
     * drains a shorter member's level by it, as a longer member's falls.
     *
     * @param {number} nowInSeconds - Wall clock.
     * @returns {number}
     */
    function getRunTime(nowInSeconds) {
        _advance(nowInSeconds);
        return runInSeconds;
    }

    return {
        play,
        pause,
        forget,
        setRate,
        setEnd,
        getTime,
        getRunTime,
    };
}
