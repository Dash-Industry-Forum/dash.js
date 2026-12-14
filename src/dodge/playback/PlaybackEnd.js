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

import Constants from '../../streaming/constants/Constants.js';

// How long dash.js's own end of playback stays off once the element has been put at the end of the plan, for the
// element's own `ended` to come; past it, dash.js's end may act, as for an element that never ends.
const PLAN_END_ENDED_WAIT_IN_MS = 1000;

// How often the playhead clock is looked at while a period's end waits for it, at most; the last look is set
// for when the clock is due at the end.
const PERIOD_END_CHECK_IN_MS = 250;

// How close to a period's edge a gap controller's jump counts as going to it.
const PERIOD_EDGE_TOLERANCE_IN_SECONDS = 0.001;

/**
 * When a defended source's playback, and each of its periods, may end. dash.js would end them where each member's
 * real playhead gets to the end of its own media, a moment that member's holes, stalls and content length set; here
 * they end where the playhead clock gets to the end of the plan, or of the period, at the same moment in every member
 * of a set. Also what the gap controller's jumps wait for there, and where the element stands before a hole.
 *
 * Where every active stream processor is reached, a buffer controller's Dodge methods are checked: the sidecar text
 * one (NotFragmentedTextBufferController) has none. Everything else the player always gives is called directly.
 *
 * @param {Object} deps
 * @param {Object} deps.streamController
 * @param {Object} deps.mediaPlayer
 * @param {Object} deps.settings - The player's Settings.
 * @param {Object} deps.eventBus
 * @param {Object} deps.events
 * @param {Object} deps.logger - DodgeHandler's logger.
 * @param {Object} deps.playheadClock - The player's playhead clock (PlayheadClock.js).
 * @param {function(): boolean} deps.isDodgeActive - Whether an active stream processor runs a defense.
 * @param {function(Object): boolean} deps.isDefendedRepresentation - Whether the extended manifest defends a
 *        representation.
 * @returns {Object}
 */
function createPlaybackEnd({ streamController, mediaPlayer, settings, eventBus, events, logger, playheadClock,
    isDodgeActive, isDefendedRepresentation }) {
    // When the element was put at the end of its media where the playhead clock got to the end of the plan
    // (markPlaybackAtPlanEnd), wall-clock ms; NaN before then and after a seek of the viewer's.
    let planEndAtInMs = NaN;
    // Playback has ended since then (PLAYBACK_ENDED, which the element's `ended` raises).
    let isEndedSincePlanEnd = false;
    // The timer that looks again whether the playhead clock has got to the end of the period.
    let periodEndTimer = null;
    // The period ended where the clock got to its end, until a seek of the viewer's.
    let endedPeriodId = null;

    /**
     * True when Dodge playback is in the trailing padding phase: at least one
     * active stream processor's handler is trailing, or its buffer controller
     * still holds the phase open, from the first trailing cycle until the
     * stream has left the phase (see DodgeBufferControllerOverride
     * .isTrailingPhaseOpen). The gap controller reads this to suppress the
     * jump to the declared end, so it has to cover the whole phase: the last
     * response's flight, and the hand-off from the released completion to the
     * media source's end-of-stream. dash.js leaves the stream's finished
     * buffering standing through a seek back once it has finished, while the
     * seek has every buffer controller buffer again, so the phase is over only
     * where each stream processor's own buffering has completed as well
     * (_isEveryTypeCompleted).
     * @returns {boolean}
     */
    function isDodgeTrailing() {
        const stream = streamController.getActiveStream();
        if (stream && stream.getHasFinishedBuffering() && _isEveryTypeCompleted()) {
            return false;
        }
        return streamController.getActiveStreamProcessors().some((sp) => {
            const dashHandler = sp.getDashHandler();
            if (dashHandler && dashHandler.getIsTrailing()) { return true; }
            const bc = sp.getBufferController();
            return !!(bc && bc.isTrailingPhaseOpen && bc.isTrailingPhaseOpen());
        });
    }

    /**
     * True while playback must not end yet: a defended stream is in its
     * trailing phase (isDodgeTrailing), or a stream's end waits for the playhead
     * clock to get to the end of the plan (DodgeBufferControllerOverride
     * .holdsStreamEnd), with or without trailing padding. StreamController
     * does not end playback itself while it is, and the gap controller does not
     * jump to the stream's end. The buffer controllers answer for
     * the end, and the active stream's finished buffering does not: dash.js leaves
     * that set through a seek back once playback has ended, and the end waits again.
     * Once the element has been put at the end of the plan, it stays true until the
     * element's `ended`, for a second at most: between the two, dash.js's own end of
     * playback would seek an element at or past the period's end to the period's end
     * as a seek of the viewer's.
     *
     * In a defended period other than the last, once it has finished buffering and
     * playback has started, it is true: the period ends where the playhead clock gets
     * to its end. Asked with the clock there, it ends the period once the
     * task that asked is over, and asked before, it has the clock looked at again
     * until it gets there. A period ends so once, until a seek of the viewer's.
     * @returns {boolean}
     */
    function holdsPlaybackEnd() {
        const periodInfo = _getEndingPeriodInfo();
        if (periodInfo && periodInfo.id === endedPeriodId) {
            return true;
        }
        const secondsToPeriodEnd = periodInfo ? _getSecondsToPeriodEnd(periodInfo) : NaN;
        if (!isNaN(secondsToPeriodEnd)) {
            _watchPeriodEnd(secondsToPeriodEnd);
            return true;
        }
        if (isDodgeTrailing()) { return true; }
        if (isPlaybackAtPlanEnd() && !isEndedSincePlanEnd && Date.now() - planEndAtInMs < PLAN_END_ENDED_WAIT_IN_MS) {
            return true;
        }
        return streamController.getActiveStreamProcessors().some((sp) => {
            const bc = sp.getBufferController();
            return !!(bc && bc.holdsStreamEnd && bc.holdsStreamEnd());
        });
    }

    /**
     * The active period's stream info where it is a defended period other than the
     * last whose buffering has finished, whose end waits for the playhead clock;
     * null otherwise. dash.js leaves the stream's finished buffering standing
     * through a seek of the viewer's within the period (only a deactivation and a
     * track change reset it), while the seek has every buffer controller buffer
     * again (BufferController.prepareForPlaybackSeek): until they have, the clock
     * stands at the end of what is buffered wherever the rate falls short, which
     * is not the end of the period's media, so each stream processor's own
     * completion counts too, the audio's and the video's as the stream counts them.
     * @returns {Object|null}
     * @private
     */
    function _getEndingPeriodInfo() {
        const stream = streamController.getActiveStream();
        const streamInfo = stream ? stream.getStreamInfo() : null;
        const isFinished = !!stream && stream.getHasFinishedBuffering();
        if (!streamInfo || streamInfo.isLast !== false || !isFinished || !isDodgeActive()) {
            return null;
        }
        return _isEveryTypeCompleted() ? streamInfo : null;
    }

    // Whether the active stream's audio and video stream processors have each completed their buffering, as the stream
    // counts them.
    function _isEveryTypeCompleted() {
        return streamController.getActiveStreamProcessors()
            .filter((sp) => sp.getType() === Constants.AUDIO || sp.getType() === Constants.VIDEO)
            .every((sp) => sp.isBufferingCompleted());
    }

    /**
     * Wall-clock seconds until the playhead clock gets to the end of the period
     * `streamInfo` describes, once playback has started; NaN before. 0 once the
     * clock is at the period's end, or stands short of it at the end of the
     * period's media.
     *
     * dash.js ends a period where its 200 ms check finds the real playhead past the
     * period's end (StreamController._isPlaybackEndReached). A member's real
     * playhead runs behind the clock by what its seeks across holes and its stalls
     * cost it, so left to dash.js each member's period would end at a moment its own
     * media sets: a check can find one member's playhead there and the next member's
     * only 200 ms later, and the switch's work on the main thread, and the next
     * period's first requests where its buffers are not kept, come then. The
     * period's finished buffering comes at a moment the plan sets, and with it the
     * clock stands at the end of the period's media, where every member's clock is
     * at the same moment: past it only where the next period's media is in already.
     * @param {Object} streamInfo
     * @returns {number}
     * @private
     */
    function _getSecondsToPeriodEnd(streamInfo) {
        const nowInSeconds = Date.now() / 1000;
        if (isNaN(playheadClock.getTime(nowInSeconds))) {
            return NaN;
        }
        return playheadClock.getSecondsToStop(streamInfo.start + streamInfo.duration, nowInSeconds);
    }

    /**
     * Whether a jump of the gap controller waits for Dodge: a jump to the
     * end of a defended period or past it while that end waits for the playhead
     * clock, which would show the next period's media before the period ends;
     * and a jump from before the start of the active period, a defended one after
     * the first, into it, which the buffer controller makes once the element gets
     * there (DodgeBufferControllerOverride.playFromPeriodStart). The element of a
     * member whose earlier period is shorter than its set's, declared at the set's
     * length, stands at the end of its media while the clock plays through its
     * trailing padding: the gap controller would jump the hole up to the next
     * period's media once that is in, at a moment of the member's own, and,
     * from a real playhead behind the clock, wait the whole hole again first.
     * @param {Object} jump - `{ isToNextRange, toInSeconds, fromInSeconds }`, as the gap controller asks.
     * @returns {boolean}
     */
    function holdsGapJump(jump) {
        if (!jump || isNaN(jump.toInSeconds) || !isDodgeActive()) {
            return false;
        }
        const periodInfo = _getEndingPeriodInfo();
        const periodEndInSeconds = periodInfo ? periodInfo.start + periodInfo.duration : NaN;
        if (jump.toInSeconds >= periodEndInSeconds - PERIOD_EDGE_TOLERANCE_IN_SECONDS) {
            return true;
        }
        const stream = streamController.getActiveStream();
        const streamInfo = stream ? stream.getStreamInfo() : null;
        return !!streamInfo && streamInfo.index > 0 &&
            jump.fromInSeconds < streamInfo.start - PERIOD_EDGE_TOLERANCE_IN_SECONDS &&
            jump.toInSeconds >= streamInfo.start - PERIOD_EDGE_TOLERANCE_IN_SECONDS;
    }

    /**
     * The element's buffered ranges: where every media type has media, so where
     * the element can play (DodgeBufferControllerOverride.playFromPeriodStart).
     * @returns {TimeRanges|null}
     */
    function getElementBufferedRanges() {
        return mediaPlayer.getVideoElement().buffered;
    }

    /**
     * Whether the element stands right before a hole in what it can play: in a hole, or where its media ends within
     * `gaps.threshold` with more after it (DodgeGapControllerOverride._shouldIgnoreSeekingState).
     * @returns {boolean}
     */
    function isSeekingBeforeHole() {
        const element = mediaPlayer.getVideoElement();
        const ranges = element.buffered;
        const timeInSeconds = element.currentTime;
        for (let i = 0; i < ranges.length; i++) {
            if (ranges.end(i) <= timeInSeconds) {
                continue;
            }
            if (ranges.start(i) > timeInSeconds) {
                return true;
            }
            return ranges.end(i) - timeInSeconds <= settings.get().streaming.gaps.threshold && i + 1 < ranges.length;
        }
        return false;
    }

    // A period has begun to play. Its streams tell the playhead clock where their media ends at once: until then the
    // clock knows the ends the period before reported, which reach into this period's media only where the two are
    // contiguous, and would wait there. Where the element still stands short of the period, a defended stream's buffer
    // controller puts it at the period's start, at once from a hole, or once the media before it has played.
    // A period that was not loaded ahead (a seek of the viewer's cancels the loading) begins to play before its
    // streams' first requests, when their handlers learn that they are defended, so the representation each stream
    // processor selected is looked up, as the buffer controller looks it up for its level.
    function onPeriodSwitchCompleted() {
        const bufferControllers = streamController.getActiveStreamProcessors()
            .filter(_isDefendedStreamProcessor)
            .map((p) => p.getBufferController())
            .filter((bc) => !!bc);
        bufferControllers.forEach((bc) => {
            if (bc.updateBufferLevel) {
                bc.updateBufferLevel();
            }
        });
        const mover = bufferControllers.find((bc) => !!bc.playFromPeriodStart);
        if (mover) {
            mover.playFromPeriodStart();
        }
    }

    function _isDefendedStreamProcessor(streamProcessor) {
        const dashHandler = streamProcessor.getDashHandler();
        if (dashHandler && dashHandler.getIsDefended()) {
            return true;
        }
        return isDefendedRepresentation(streamProcessor.getRepresentation());
    }

    function _watchPeriodEnd(secondsToEnd) {
        if (periodEndTimer !== null) {
            return;
        }
        periodEndTimer = setTimeout(_onPeriodEndTimer, Math.min(secondsToEnd * 1000, PERIOD_END_CHECK_IN_MS));
    }

    // dash.js takes PLAYBACK_ENDED for a period other than the last as that period's end and goes on to the next
    // (StreamController._onPlaybackEnded), as when its own check finds the real playhead past the period's end, which
    // holdsPlaybackEnd keeps it from doing first. A seek of the viewer's or a pause has the clock looked at again.
    function _onPeriodEndTimer() {
        periodEndTimer = null;
        const periodInfo = _getEndingPeriodInfo();
        if (!periodInfo || periodInfo.id === endedPeriodId) {
            return;
        }
        const secondsToEnd = _getSecondsToPeriodEnd(periodInfo);
        if (secondsToEnd > 0) {
            _watchPeriodEnd(secondsToEnd);
        } else if (secondsToEnd === 0 &&
                !streamController.getIsStreamSwitchInProgress()) {
            logger.debug(`The playhead clock got to the end of period ${periodInfo.id}, ending it`);
            endedPeriodId = periodInfo.id;
            eventBus.trigger(events.PLAYBACK_ENDED, { isLast: false });
        }
    }

    /**
     * The last period has finished buffering, and StreamController ends the media
     * source once this returns, in the same task. Where the playhead clock has got to
     * the end of the plan, the buffer controllers put the element at the end of its
     * media first (DodgeBufferControllerOverride.playToTheEnd).
     * @param {object} e
     */
    function onStreamBufferingCompleted(e) {
        if (!e || !e.streamInfo || !e.streamInfo.isLast) {
            return;
        }
        streamController.getActiveStreamProcessors().forEach((sp) => {
            const bc = sp.getBufferController();
            if (bc && bc.playToTheEnd) {
                bc.playToTheEnd();
            }
        });
    }

    /**
     * Notes that the element has been put at the end of its media where the
     * playhead clock got to the end of the plan (DodgeBufferControllerOverride),
     * until a seek of the viewer's: nothing is left to play then.
     */
    function markPlaybackAtPlanEnd() {
        if (!isPlaybackAtPlanEnd()) {
            planEndAtInMs = Date.now();
            isEndedSincePlanEnd = false;
        }
    }

    /**
     * Whether the element has been put at the end of the plan, and no seek of the
     * viewer's has come since. The gap controller jumps no gap then.
     * @returns {boolean}
     */
    function isPlaybackAtPlanEnd() {
        return !isNaN(planEndAtInMs);
    }

    // The element's `ended` raises PLAYBACK_ENDED, and so does the end of a period other than the last
    // (_onPeriodEndTimer).
    function onPlaybackEnded() {
        isEndedSincePlanEnd = true;
    }

    // A seek of the viewer's: the element is no longer at the end of the plan, and a period ended on the clock can
    // end again.
    function onPlaybackSeeking() {
        planEndAtInMs = NaN;
        isEndedSincePlanEnd = false;
        endedPeriodId = null;
    }

    // The source is torn down or the module reset.
    function forget() {
        planEndAtInMs = NaN;
        isEndedSincePlanEnd = false;
        clearTimeout(periodEndTimer);
        periodEndTimer = null;
        endedPeriodId = null;
    }

    return {
        isDodgeTrailing,
        holdsPlaybackEnd,
        holdsGapJump,
        getElementBufferedRanges,
        isSeekingBeforeHole,
        markPlaybackAtPlanEnd,
        isPlaybackAtPlanEnd,
        onPeriodSwitchCompleted,
        onStreamBufferingCompleted,
        onPlaybackEnded,
        onPlaybackSeeking,
        forget
    };
}

export { createPlaybackEnd };
