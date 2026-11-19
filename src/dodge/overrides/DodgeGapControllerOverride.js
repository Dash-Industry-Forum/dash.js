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
 * Dodge override for GapController.
 *
 * A defended stream crosses a hole in the time the skipped media takes to play
 * and then seeks across it. Some browsers (e.g., Chrome) play the sound on through
 * a hole in the video alone, so the playhead is usually across by then, but its
 * video decoder waits at the hole until something seeks: without the seek, the
 * picture stands still for the rest of the session. The seek holds the real
 * playhead for about 0.15 s while the decoder restarts, which the level a
 * defended stream reports does not see.
 *
 * When playback stands at the end of real content while padding cycles are
 * downloaded, GapController would seek to the stream end. That seek is handled
 * gracefully by DodgeDashHandlerOverride.getSegmentRequestForTime(), but the
 * visual seek and metric increment are unnecessary. A hole inside the content
 * still to play is jumped as at any other time: a shorter member of a set
 * trails while up to a buffer target of its real content remains.
 *
 * Registered via mediaPlayer.extend('GapController', DodgeGapControllerOverride, true).
 */
function DodgeGapControllerOverride() {
    const context = this.context;
    const parent = this.parent;
    const _parentGapJumpWaitMs = parent._gapJumpWaitMs;

    function _shouldJumpGap(jump) {
        const dodgeHandler = context._dodgeHandler;
        if (dodgeHandler && dodgeHandler.isDodgeTrailing && dodgeHandler.isDodgeTrailing()) {
            return !!(jump && jump.isToNextRange);
        }
        return true;
    }

    /**
     * A defended stream plays into a hole before seeking across it, so a playhead
     * that starts again inside a short hole, where the video ran out, can be across it
     * before the next check: seek then, as soon as a check finds it behind.
     */
    function _shouldSeekCrossedGap() {
        const dodgeHandler = context._dodgeHandler;
        return !!(dodgeHandler && dodgeHandler.isDodgeActive && dodgeHandler.isDodgeActive());
    }

    /**
     * A defended stream crosses a gap in the time the skipped media takes to
     * play, so playback goes on through the hole rather than skipping what is
     * left of the range before it. dash.js jumps a static stream's gap at once,
     * up to `gaps.threshold` before it, and the playhead gains the gap and the
     * rest of the range.
     * 
     * For defended playback: wait the media time to the gap end (at the current
     * playback rate) before seeking, instead of dash.js's immediate jump, so no
     * content before the hole is skipped. Otherwise, dash.js's own wait.
     */
    function _gapJumpWaitMs(gap) {
        const dodgeHandler = context._dodgeHandler;
        if (dodgeHandler && dodgeHandler.isDodgeActive && dodgeHandler.isDodgeActive()) {
            return gap.timeUntilGapEnd * 1000 / gap.playbackRate;
        }
        return _parentGapJumpWaitMs.call(parent, gap);
    }

    return {
        _shouldJumpGap,
        _shouldSeekCrossedGap,
        _gapJumpWaitMs,
    };
}

export default DodgeGapControllerOverride;
