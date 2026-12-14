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
 * Keeps the player's playhead clock (PlayheadClock.js) in step with dash.js's playback events, and says where it
 * starts: where dash.js starts the presentation, the same in every member of a set, not where each member's element
 * stands.
 *
 * @param {Object} deps
 * @param {Object} deps.playheadClock - The player's playhead clock.
 * @returns {Object}
 */
function createPlayheadClockSync({ playheadClock }) {
    // Where the playhead clock stood when the latest seek of the viewer's moved it (getViewerSeekFrom); NaN before
    // one, or where playback had not started.
    let viewerSeekFromInSeconds = NaN;
    // Where dash.js starts the presentation (INITIAL_STREAM_SWITCH), or a seek of the viewer's before playback
    // moved it to, where the clock starts; NaN where dash.js has not said.
    let presentationStartInSeconds = NaN;
    // No play since the source was attached: where the clock starts, and what a stream's level is measured from
    // until then, is presentationStartInSeconds.
    let isBeforeFirstPlay = true;

    /**
     * Where the playhead clock stood when the latest seek of the viewer's moved
     * it, in seconds; NaN before one, and where playback had not started. A
     * member's real playhead is behind the clock, so dash.js has pruned no
     * member's media within `bufferToKeep` of it; further back, a member that
     * still pruned has lost media that one whose buffering had completed keeps
     * (DodgeBufferControllerOverride.hasBufferAtTime).
     * @returns {number}
     */
    function getViewerSeekFrom() {
        return viewerSeekFromInSeconds;
    }

    // Where dash.js starts the presentation, from the MPD and the application's start time, the same in every
    // member. Where a member's first frame lies past it, dash.js moves the element there before playback.
    function onInitialStreamSwitch(e) {
        presentationStartInSeconds = e && !isNaN(e.startTime) ? e.startTime : NaN;
    }

    // Where the clock starts at the first play of a source: where dash.js starts the presentation, not where the
    // element stands. With a start level, playback is asked for once dash.js has moved the element to its first frame,
    // each member's own. Where the clock is forgotten later (a manifest refreshed during playback), it starts again at
    // the element.
    function _getClockStartInSeconds(elementTimeInSeconds) {
        return !isBeforeFirstPlay || isNaN(presentationStartInSeconds) ? elementTimeInSeconds :
            presentationStartInSeconds;
    }

    /**
     * Where the playhead clock will start at the first play: where dash.js starts the presentation, or the target of a
     * seek of the viewer's made before playback. A defended stream measures its level from here until playback
     * starts, as it measures it from the clock after: from the element, the member's own first frame, where dash.js
     * moves it before playback, would have decided when a start level is reached (DodgeBufferControllerOverride).
     * @returns {number} NaN where neither is known, and once the source has played
     */
    function getClockStartInSeconds() {
        return isBeforeFirstPlay ? presentationStartInSeconds : NaN;
    }

    // Playback has been asked for (dash.js's play(), the element's `play`): the clock
    // starts here, at a moment the plan sets in every member, since dash.js asks once
    // the level reaches the start level, and stands where the buffered media ends
    // until releases move that end. The element starts once its own appends are in,
    // later by what each member's segments take, which the clock does not follow.
    function onPlaybackStarted(e) {
        playheadClock.play(Date.now() / 1000, _getClockStartInSeconds(e.startTime));
        isBeforeFirstPlay = false;
    }

    // dash.js playback events drive the clock; e.playingTime is the real playhead
    // when playback (re)starts. It anchors the clock only where `play` did not,
    // and otherwise resumes it.
    function onPlaybackPlaying(e) {
        playheadClock.play(Date.now() / 1000, _getClockStartInSeconds(e.playingTime));
        isBeforeFirstPlay = false;
    }

    function onPlaybackPaused() {
        playheadClock.pause(Date.now() / 1000);
    }

    // Not triggered for an internal seek, which is how the gap controller jumps
    // a hole, so only a seek of the viewer's moves the clock. It goes to the
    // target at once and waits there for the media released after the seek;
    // the element plays again once each member's own appends of it are in.
    function onPlaybackSeeking(e) {
        viewerSeekFromInSeconds = playheadClock.getTime(Date.now() / 1000);
        playheadClock.seek(Date.now() / 1000, e ? e.seekTime : NaN);
        // Before playback the clock forgets, and starts at the next play where the seek goes.
        presentationStartInSeconds = e && !isNaN(e.seekTime) ? e.seekTime : NaN;
    }

    // A synthetic stall halts the real playhead with a rate of 0 when a member's own media runs out;
    // the clock stops where a player without holes would, at the buffer's nominal end, so it runs on.
    function onPlaybackRateChanged(e) {
        if (e.playbackRate > 0) {
            playheadClock.setRate(Date.now() / 1000, e.playbackRate);
        }
    }

    // The source is torn down or the module reset: the clock starts afresh at the next source's first play.
    function forget() {
        viewerSeekFromInSeconds = NaN;
        presentationStartInSeconds = NaN;
        isBeforeFirstPlay = true;
    }

    return {
        getViewerSeekFrom,
        getClockStartInSeconds,
        onInitialStreamSwitch,
        onPlaybackStarted,
        onPlaybackPlaying,
        onPlaybackPaused,
        onPlaybackSeeking,
        onPlaybackRateChanged,
        forget
    };
}

export { createPlayheadClockSync };
