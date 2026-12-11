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

// Where the clock counts as having got to a time: the wall clock in seconds near 1.7e9 carries about 1e-7 of
// rounding, and a timer fires on whole milliseconds.
const STOP_TOLERANCE_IN_SECONDS = 0.001;

/**
 * The playhead a player without holes in its buffer would have. A defended
 * stream's buffer level is measured against it.
 *
 * The scheduler sends the next burst once the buffer level, the buffered end
 * less the playhead, falls below its target, and it looks every 500 ms. A level
 * read off the real playhead turns each title's holes into its own request timing,
 * which leaks information when videos are defended.
 *
 * This clock starts where playback starts and, once a media type has said where
 * its media ends, runs on the wall clock at the playback rate. It stops only
 * where a player without holes would stop: on a pause, and where the buffer
 * ends, until the next append. No runtime seek moves it, so what a seek costs
 * the real playhead never reaches the level. A manual seek moves it to the
 * seek's target, where it waits for media.
 *
 * Times are wall-clock seconds (`nowInSeconds`) and media seconds.
 *
 * @param {Object} [options]
 * @param {function(string): boolean} [options.isWaitedFor] - Whether the player
 *        plays a media type now, and so stops for want of its media; every type
 *        when absent. A player plays on without a type it no longer plays, such
 *        as text switched off, whose buffered end then goes unreported.
 * @returns {Object} The clock.
 */

// One clock per player (DodgeHandler.getPlayheadClock). BufferController reads it to compute the buffer level
// of a defended stream: level = buffered end - clock time, instead of buffered end - video.currentTime.
export function createPlayheadClock({ isWaitedFor = () => true } = {}) {
    // isAnchored: the clock has a start position (set by the first play()).
    let isAnchored = false;
    // isRunning: playing (not paused); the clock advances only while running.
    let isRunning = false;
    // The clock's media time at the wall-clock moment wallClockInSeconds; advanced lazily by _advance().
    let timeInSeconds = 0;
    let wallClockInSeconds = 0;
    let playbackRate = 1;
    // Per media type ('video', 'audio', 'text'), where its buffered media ends; the clock never passes the lowest
    // of the types the player plays.
    const bufferEndsInSeconds = new Map();
    // A seek of the viewer's moved the clock, and the element has not played since.
    let isAwaitingPlay = false;
    // A seek of the viewer's moved the clock, and not every media type it waits for has reported media past its target
    // since.
    let isAwaitingMedia = false;

    // The earliest buffered end over the media types the player plays: playback cannot go past it without stalling.
    // NaN until one of them has said where its media ends.
    function _getEarliestBufferEnd() {
        let earliestInSeconds = NaN;
        bufferEndsInSeconds.forEach((endInSeconds, type) => {
            if (isWaitedFor(type)) {
                earliestInSeconds = isNaN(earliestInSeconds) ? endInSeconds : Math.min(earliestInSeconds, endInSeconds);
            }
        });
        return earliestInSeconds;
    }

    // Move the clock forward by the wall time elapsed since the last call, times the playback rate,
    // capped at the earliest buffer end. Until a media type it waits for has said where its media ends, it stands
    // (getTime takes up the real playhead). After a seek of the viewer's, it waits at the target until a media
    // type reports media past it.
    function _advance(nowInSeconds) {
        if (isRunning) {
            const stepInSeconds = playbackRate * (nowInSeconds - wallClockInSeconds);
            const endInSeconds = _getEarliestBufferEnd();
            if (isAwaitingMedia && endInSeconds > timeInSeconds) {
                isAwaitingMedia = false;
            }
            if (!isAwaitingMedia && !isNaN(endInSeconds)) {
                // Never back: an end reported below the clock leaves it where it is.
                timeInSeconds += Math.max(0, Math.min(stepInSeconds, endInSeconds - timeInSeconds));
            }
        }
        wallClockInSeconds = nowInSeconds;
    }

    /**
     * Playback is under way at media time `playheadInSeconds`. The first call
     * starts the clock there, where it stands until a media type says where its
     * media ends. Later ones, after a pause or a seek, leave its
     * time alone: after a seek of the runtime's own the real playhead is
     * behind it by what the seek cost, and a seek of the viewer's has
     * moved it already (seek()).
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
        isAwaitingPlay = false;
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
     * A new source: the clock starts again at the next `play`, and the
     * buffered ends are reported afresh.
     * 
     * Called on a new extended manifest, a stream teardown and reset, and by
     * seek() before playback has started; the next play() re-anchors at the
     * new position.
     */
    function forget() {
        isAnchored = false;
        isRunning = false;
        isAwaitingPlay = false;
        isAwaitingMedia = false;
        bufferEndsInSeconds.clear();
    }

    /**
     * A seek of the viewer's to `targetInSeconds`. During playback the clock
     * goes there at once, running or paused as it was, and waits there until
     * every media type it waits for reports media past it. After a seek that
     * clears the buffer that is the response that releases the target's
     * segment, a moment the plan sets, as at startup; started again where the
     * element plays, it would wait on each member's own appends of that
     * segment. At a seek that keeps the buffer, each defended stream reports
     * its level at the seek (DodgeStreamProcessorOverride). Before playback
     * has started it forgets, and starts where playback is asked for.
     *
     * @param {number} nowInSeconds - Wall clock.
     * @param {number} targetInSeconds - Where the seek goes.
     */
    function seek(nowInSeconds, targetInSeconds) {
        if (!isAnchored || isNaN(targetInSeconds)) {
            forget();
            return;
        }
        _advance(nowInSeconds);
        timeInSeconds = targetInSeconds;
        Array.from(bufferEndsInSeconds.keys()).forEach((type) => {
            bufferEndsInSeconds.set(type, targetInSeconds);
        });
        isAwaitingPlay = true;
        isAwaitingMedia = true;
    }

    /**
     * Whether playback has started, and played again since a seek of the
     * viewer's: until then the decoder has read nothing where the playhead
     * stands, and the clock may already have a time.
     *
     * @returns {boolean}
     */
    function isUnderWay() {
        return isAnchored && !isAwaitingPlay;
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
     * defended stream's level: the real buffered end plus the mock buffer, whose
     * credit in the trailing phase stands for the media a longer member of the
     * set plays past this member's content. It is told right after getTime() at
     * the same moment, so the clock has run up to now against the ends it knew:
     * told first, the new end would make up the time the clock stood as if the
     * media had been there all along.
     *
     * @param {string} type
     * @param {number} endInSeconds
     */
    function setEnd(type, endInSeconds) {
        bufferEndsInSeconds.set(type, endInSeconds);
    }

    /**
     * Wall-clock seconds until the clock gets to `targetInSeconds` at the
     * playback rate, or to the lowest buffered end where that comes first,
     * past which it does not go: 0 once it is at either (to within a
     * millisecond). Infinity while it does not run toward them: before playback
     * starts, before a media type it waits for has said where its media ends,
     * while paused short of them, and while it waits at the target of a seek
     * of the viewer's for media past it.
     *
     * A defended stream's end waits for the clock to get to where the
     * stream's media and its mock buffer end, the end of the plan.
     *
     * @param {number} targetInSeconds
     * @param {number} nowInSeconds - Wall clock.
     * @returns {number}
     */
    function getSecondsToStop(targetInSeconds, nowInSeconds) {
        if (!isAnchored) {
            return Infinity;
        }
        _advance(nowInSeconds);
        if (timeInSeconds >= targetInSeconds - STOP_TOLERANCE_IN_SECONDS) {
            return 0;
        }
        const earliestEndInSeconds = _getEarliestBufferEnd();
        // After a seek of the viewer's, the buffered ends are the target's until a media type reports media past it.
        if (isAwaitingMedia || isNaN(earliestEndInSeconds)) {
            return Infinity;
        }
        const stopInSeconds = Math.min(targetInSeconds, earliestEndInSeconds);
        if (timeInSeconds >= stopInSeconds - STOP_TOLERANCE_IN_SECONDS) {
            return 0;
        }
        return isRunning && playbackRate > 0 ? (stopInSeconds - timeInSeconds) / playbackRate : Infinity;
    }

    /**
     * The value the level is measured against; NaN means "no playback yet"
     * and callers treat it as such.
     *
     * Until a media type it waits for has said where its media ends, the clock
     * takes up the real playhead, `playheadInSeconds`, where that is past it. At
     * startup that moves nothing, since the element stands where playback
     * started until media is in, and a defended stream reports before then.
     * Under `strictMode: false` an earlier period no plan covers plays before
     * any defended stream reports, and the next period's level, measured against
     * the clock while it loads, would read that period's length too high.
     * 
     * @param {number} nowInSeconds - Wall clock.
     * @param {number} [playheadInSeconds] - The real playhead.
     * @returns {number} The clock's media time in seconds, or NaN before playback has started.
     */
    function getTime(nowInSeconds, playheadInSeconds) {
        if (!isAnchored) {
            return NaN;
        }
        _advance(nowInSeconds);
        if (isNaN(_getEarliestBufferEnd()) && playheadInSeconds > timeInSeconds) {
            timeInSeconds = playheadInSeconds;
        }
        return timeInSeconds;
    }

    return {
        play,
        pause,
        forget,
        seek,
        setRate,
        setEnd,
        getTime,
        getSecondsToStop,
        isUnderWay,
    };
}
