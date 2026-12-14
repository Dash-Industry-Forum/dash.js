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
import { getDodgeSettings } from '../utils/PlayerServices.js';

/**
 * Dodge override for StreamProcessor.
 *
 * A defended stream's requests follow its plan, and members of an anonymity set must send theirs alike, so the
 * places where StreamProcessor would act on what only one member has (its cache, BOLA's state of its video, the
 * end of its own appends) answer from the plan instead. StreamProcessor calls the hooks below through its
 * instance; without the module, they keep dash.js's behavior.
 *
 * Registered via mediaPlayer.extend('StreamProcessor', DodgeStreamProcessorOverride, true).
 */
function DodgeStreamProcessorOverride() {
    const context = this.context;
    const parent = this.parent;
    const _parentAppendInitSegmentFromCache = parent._appendInitSegmentFromCache;
    const _parentGetDelayLoadingTime = parent._getDelayLoadingTime;
    const _parentIsBufferingCompleted = parent.isBufferingCompleted;
    const _parentPrepareInnerPeriodPlaybackSeeking = parent.prepareInnerPeriodPlaybackSeeking;
    const _parentPrepareOuterPeriodPlaybackSeeking = parent.prepareOuterPeriodPlaybackSeeking;
    const _parentPrepareTrackSwitch = parent.prepareTrackSwitch;
    const _parentShouldWaitForPruning = parent._shouldWaitForPruning;

    // Whether a defense covers the stream: a StreamProcessor whose reset has run has no DashHandler.
    function _isDefended(dashHandler) {
        return !!dashHandler && dashHandler.getIsDefended();
    }

    /**
     * A defended stream's init segments reach the wire as its init cycles, which a switch or a seek replays (and the
     * schedule controller override replays once they have all gone out), so they are requested whenever dash.js needs
     * one, whatever it has cached with `streaming.cacheInitSegments` on: the setting changes nothing a defended stream
     * sends.
     * @param {string} representationId
     * @return {boolean}
     */
    function _appendInitSegmentFromCache(representationId) {
        const dashHandler = parent.getDashHandler();
        if (dashHandler) {
            dashHandler.updateDefendedStreamInfo(parent.getRepresentation());
        }
        if (_isDefended(dashHandler)) {
            return false;
        }
        return _parentAppendInitSegmentFromCache.call(parent, representationId);
    }

    /**
     * The handler serves the plan of the representation it is told about, and moves its counters on a change of
     * representation, so it is told before every init and media request.
     * @param {object} representation
     */
    function _beforeSegmentRequest(representation) {
        const dashHandler = parent.getDashHandler();
        if (dashHandler) {
            dashHandler.updateDefendedStreamInfo(representation);
        }
    }

    /**
     * BOLA's delay would hold a defended stream's request back past the wait that runs from the response, by an
     * amount that follows BOLA's state of this video.
     * @return {number}
     */
    function _getDelayLoadingTime() {
        return _isDefended(parent.getDashHandler()) ? NaN : _parentGetDelayLoadingTime.call(parent);
    }

    /**
     * dash.js's seek fix (`streaming.gaps.enableSeekFix`) moves the time a stream buffers at to the nearest segment
     * where no request exists for it, as after a seek into a hole in the timeline. A defended stream whose plan has
     * gone out has none because it is finished, not in a gap; moving the time would only loop with the gap controller.
     * @param {object} representation
     * @param {number} time
     * @return {boolean}
     */
    function _isSeekFixAllowed(representation, time) {
        const dashHandler = parent.getDashHandler();
        return !(dashHandler && dashHandler.isDefendedPlanFinished(representation, time));
    }

    /**
     * A defended stream's timer is re-armed at each response (DodgeHandler), and the wait runs from the response. An
     * append ends when the member's own segment has gone in, which differs between the members of an anonymity set,
     * so its end does not re-arm the timer. Nothing re-arms a stream no defense covers at its responses, so its
     * timer is re-armed where dash.js re-arms it, at the end of an append.
     * @return {boolean}
     */
    function _isScheduledByResponses() {
        return _isDefended(parent.getDashHandler());
    }

    /**
     * dash.js keeps the buffer at a switch of the track, whatever the track switch mode asks, once the playhead is
     * within the stall threshold of its stream's end. A shorter member of an anonymity set stands at the end of its own
     * content while a longer member at the same point of the plan still plays.
     * @param {object} oldRepresentation
     * @param {boolean} [replaceBuffer=false]
     * @return {Promise}
     */
    function prepareTrackSwitch(oldRepresentation, replaceBuffer = false) {
        const mode = getDodgeSettings(context).get().streaming.trackSwitchMode[parent.getType()];
        const isReplacedByMode = mode === Constants.TRACK_SWITCH_MODE_ALWAYS_REPLACE &&
            _isDefended(parent.getDashHandler());
        return _parentPrepareTrackSwitch.call(parent, oldRepresentation, replaceBuffer || isReplacedByMode);
    }

    /**
     * Prepare a defended stream for a seek within the period, before dash.js's own handling.
     *
     * Nothing buffered at the target: dash.js aborts the requests under way and the queued appends, clears the buffer
     * whole, and asks for the init segment again. The init cycle sequence is restarted first, so every member sends
     * all of it wherever it was in it. The DashHandler is given the target, so that the stream resumes from there
     * init first and drops what it had queued.
     *
     * Buffer kept: the target can lie where this member has no media, so the buffer controller puts the element at
     * the next media. The level is also reported right after dash.js's handling, since the playhead clock waits at
     * the target for every media type to report media past it. dash.js alone reports it at a moment that depends
     * on whether the member's buffering has completed, which differs between a shorter and a longer member, and
     * their requests after the seek could then go out a poll apart.
     * @param {object} e
     * @return {Promise}
     */
    function prepareInnerPeriodPlaybackSeeking(e) {
        const dashHandler = parent.getDashHandler();
        const bufferController = parent.getBufferController();
        let isKept = false;
        if (_isDefended(dashHandler) && bufferController) {
            if (!bufferController.hasBufferAtTime(e.seekTime)) {
                dashHandler.restartInitCycles(parent.getRepresentation(), true, e.seekTime);
            } else {
                isKept = true;
                // A sidecar text track's controller (NotFragmentedTextBufferController) keeps no level and plays from
                // nowhere: it has neither method.
                if (bufferController.playFromKeptTarget) {
                    bufferController.playFromKeptTarget(e.seekTime);
                }
            }
        }
        const prepared = _parentPrepareInnerPeriodPlaybackSeeking.call(parent, e);
        if (isKept && bufferController.updateBufferLevel) {
            bufferController.updateBufferLevel();
        }
        return prepared;
    }

    /**
     * A seek of the viewer's into another period clears every buffer of the period being left, and DodgeHandler drops
     * what a defended stream had assembled and not yet released, or collected in pieces, with the clear: the stream's
     * deactivation, which drops it too, comes only once the switch to the other period is made, and not by this seek
     * where a switch is already under way.
     * @param {object} e
     * @return {Promise}
     */
    function prepareOuterPeriodPlaybackSeeking(e) {
        if (_isDefended(parent.getDashHandler())) {
            context._dodgeHandler.dropQueued(parent.getStreamId(), parent.getType());
        }
        return _parentPrepareOuterPeriodPlaybackSeeking.call(parent, e);
    }

    /**
     * Stream ends the media source once every stream reports its buffering completed, and the element's `ended`
     * follows. A shorter member of an anonymity set has sent its whole plan a buffer target before a longer member's
     * playhead gets to the end of its media, so a defended stream reports it once its buffer controller no longer
     * holds the end for the end of the plan.
     * @return {boolean}
     */
    function isBufferingCompleted() {
        const bufferController = parent.getBufferController();
        // Asked of every stream processor, a sidecar text track's too, whose controller does not hold its end.
        return _parentIsBufferingCompleted.call(parent) &&
            !(bufferController && bufferController.holdsStreamEnd && bufferController.holdsStreamEnd());
    }

    /**
     * dash.js prunes the media behind the playhead in the background, every bufferPruningInterval, at moments of each
     * member's own (its playhead, and what the page keeps behind it), and a request that waited for it would go out a
     * poll late in that member alone. A defended stream's requests follow its plan, not the buffered ranges, so it
     * waits only for a removal that reaches the playhead or beyond, a seek's or a switch's clear.
     * @return {boolean}
     */
    function _shouldWaitForPruning() {
        if (!_isDefended(parent.getDashHandler())) {
            return _parentShouldWaitForPruning.call(parent);
        }
        const bufferController = parent.getBufferController();
        return bufferController.getIsPruningInProgress() && !bufferController.getIsPruningBehindPlayhead();
    }

    return {
        _appendInitSegmentFromCache,
        _beforeSegmentRequest,
        _getDelayLoadingTime,
        _isScheduledByResponses,
        _isSeekFixAllowed,
        _shouldWaitForPruning,
        isBufferingCompleted,
        prepareInnerPeriodPlaybackSeeking,
        prepareOuterPeriodPlaybackSeeking,
        prepareTrackSwitch,
    };
}

export default DodgeStreamProcessorOverride;
