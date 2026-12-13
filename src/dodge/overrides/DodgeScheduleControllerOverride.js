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
 * Dodge override for ScheduleController:
 *
 * 1. Stops a stream whose download failed for good; otherwise follows
 *    dash.js's verdict on stopping, in the trailing phase too.
 * 2. Enforces a random-walk delay on every schedule timer start when a
 *    Dodge defense is active. After a response, every restart aims at one
 *    moment, the response's time plus one draw of the delay, so the tick
 *    does not depend on when anything after the response happens.
 * 3. Refreshes the reported buffer level on every schedule tick of a defended
 *    stream, so a tick decides on the level at that moment in every phase, and
 *    at an audio tick the video level the audio target is read from.
 * 4. Has a defended stream's requests go out whatever a ManagedMediaSource's
 *    streaming signal says, which follows the real buffered ranges.
 * 5. Sends a defended stream's requests one at a time: a tick while one is
 *    loading sends nothing, and its response restarts the timer.
 *
 * Registered via mediaPlayer.extend('ScheduleController', DodgeScheduleControllerOverride, true).
 */

import { getDodgeDebug } from '../utils/DodgeDebug.js';
import { resolveNumericSetting } from '../utils/StrictMode.js';
import { areBufferRangesReadable } from '../utils/BufferRanges.js';
import FragmentModel from '../../streaming/models/FragmentModel.js';

// How much later than the wait after the period before's last response a later period's first tick comes: the period
// is loaded once the one before has finished buffering, where its last segment's append ends, which a segment of
// several megabytes can take longer than the wait to reach. Loaded ahead, the period has time to spare.
const PERIOD_FIRST_TICK_MARGIN_IN_MS = 500;

function DodgeScheduleControllerOverride(config) {
    config = config || {};
    const context = this.context;
    const parent = this.parent;
    const _parentShouldClearScheduleTimer = parent._shouldClearScheduleTimer;
    const _parentStartScheduleTimer = parent.startScheduleTimer;
    const _parentIsLongFormContent = parent._isLongFormContent;
    const _parentShouldWaitForStreaming = parent._shouldWaitForStreaming;

    const dashHandler = config.dashHandler;
    const bufferController = config.bufferController;
    const settings = config.settings;
    const streamInfo = config.streamInfo;
    const type = config.type;

    const logger = getDodgeDebug(context).getLogger({ __dashjs_factory_name: 'DodgeScheduleControllerOverride' });
    let warnedScheduleRandom = false;
    let warnedScheduleBase = false;
    // When the tick after the last response is due (its arrival plus one draw of the wait), and which response
    // that is; NaN until a restart after a response draws it, and again once a tick has run.
    let dueTimeInMs = NaN;
    let dueForResponseTimeInMs = NaN;
    // A stream of a defended period after the first: when its first tick is due, the wait after the latest response
    // the period before had, taken when the stream starts; NaN once a tick has run, and for other streams.
    let firstTickDueInMs = NaN;
    let hasStarted = false;

    function _getScheduleWait() {
        const base = resolveNumericSetting(settings, 'scheduleWaitBase');
        if (!base.valid && !warnedScheduleBase) {
            logger.warn(base.message);
            warnedScheduleBase = true;
        }
        const random = resolveNumericSetting(settings, 'scheduleWaitRandom');
        if (!random.valid && !warnedScheduleRandom) {
            logger.warn(random.message);
            warnedScheduleRandom = true;
        }

        return base.value + Math.round(Math.random() * random.value);
    }

    /**
     * True when a download failure has permanently stalled this stream.
     *
     * Reached through the DodgeHandler the player registered on the context,
     * the same way DodgeGapControllerOverride reaches it. Absent when the
     * module is not registered, which is the vanilla case.
     */
    function _isStalled() {
        const dodgeHandler = context._dodgeHandler;
        return !!(dodgeHandler && dodgeHandler.isStalled && streamInfo &&
            dodgeHandler.isStalled(streamInfo.id, type));
    }

    // When the response that the wait before the next request runs from
    // arrived (DodgeHandler.getResponseTimeInMs), NaN when none is pending.
    function _getResponseTimeInMs() {
        const dodgeHandler = context._dodgeHandler;
        return dodgeHandler && dodgeHandler.getResponseTimeInMs && streamInfo ?
            dodgeHandler.getResponseTimeInMs(streamInfo.id, type) : NaN;
    }

    /**
     * The audio scheduler's target is the video level plus a second
     * (ScheduleController._getBufferTargetForAudio), read from the level the
     * video stream last reported, at moments of its own: its appends, the element's
     * timeupdate. An audio tick refreshes it first, so it is the level against the
     * playhead clock now, as the video scheduler would read it.
     */
    function _refreshVideoLevelForAudio() {
        if (type !== 'audio') {
            return;
        }
        const dodgeHandler = context._dodgeHandler;
        // This stream's video: a multi-period presentation loads its next period while the one before it plays.
        const videoBufferController = dodgeHandler && dodgeHandler.getBufferController
            ? dodgeHandler.getBufferController('video', streamInfo ? streamInfo.id : undefined) : null;
        if (videoBufferController && videoBufferController.updateBufferLevel &&
                areBufferRangesReadable(videoBufferController)) {
            videoBufferController.updateBufferLevel();
        }
    }

    function _shouldClearScheduleTimer() {
        const dodgeHandler = context._dodgeHandler;
        if (dodgeHandler && dodgeHandler.clearResponseTime && streamInfo) {
            dodgeHandler.clearResponseTime(streamInfo.id, type);
        }
        dueTimeInMs = NaN;
        dueForResponseTimeInMs = NaN;
        firstTickDueInMs = NaN;

        // A stalled stream is finished, so this outranks the parent's verdict. `_schedule` consults this before it
        // generates anything, so clearing here is what stops the next cycle from going out. Enforcing it at the point
        // of failure instead would not hold: StreamProcessor restarts the timer for text on every fragment completion,
        // without reading the error or the sender.
        if (_isStalled()) {
            return true;
        }

        // Refresh the reported buffer level before anything reads it, on every
        // tick of a defended stream.
        if (dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended() &&
                bufferController && bufferController.updateBufferLevel && areBufferRangesReadable(bufferController)) {
            bufferController.updateBufferLevel();
            _refreshVideoLevelForAudio();
        }

        // A defended stream sends one request at a time, and each response re-arms the timer (DodgeHandler).
        // dash.js restarts the timer at play under scheduleWhilePaused: false whatever is under way, and its scheduler
        // never asks: a burst's next requests went out while a slow one was still loading, and the buffer directive
        // then found a member's own piece in or not by where it lay in the burst.
        if (_isRequestUnderWay()) {
            return true;
        }

        // dash.js's verdict, in the trailing padding too: where it stops scheduling (a paused element under
        // scheduleWhilePaused: false, a text track turned off), a longer member's stream stops there.
        return _parentShouldClearScheduleTimer.call(parent);
    }

    // Whether a request of this defended stream is still loading. A completed request has left FragmentModel's
    // list before its response re-arms the timer, so no tick that response brings finds it.
    function _isRequestUnderWay() {
        const fragmentModel = config.fragmentModel;
        return !!(fragmentModel && dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended() &&
            fragmentModel.getRequests({ state: FragmentModel.FRAGMENT_MODEL_LOADING }).length > 0);
    }

    // The handler learns that the stream is defended at its first request; before then, the representation the stream
    // processor selected is looked up as the handler does.
    function _isDefendedStream() {
        if (dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended()) {
            return true;
        }
        const dodgeHandler = context._dodgeHandler;
        const representationController = config.representationController;
        return !!(dodgeHandler && dodgeHandler.isDefendedRepresentation && representationController &&
            dodgeHandler.isDefendedRepresentation(representationController.getCurrentRepresentation()));
    }

    /**
     * A period that loads while the one before it plays starts once that one has finished buffering, where its last
     * segment's append ends, which takes each member of a set its own time: the first tick of a defended period's
     * stream after the first runs from the latest response the period before had; the wait after it, as a tick after
     * a response does; and PERIOD_FIRST_TICK_MARGIN_IN_MS more, so that a member whose last append outlasted the wait
     * does not tick at once where its set-mates wait.
     * @returns {number} When the first tick is due, or NaN.
     */
    function _takeFirstTickDue() {
        if (hasStarted) {
            return firstTickDueInMs;
        }
        hasStarted = true;
        const dodgeHandler = context._dodgeHandler;
        const latestInMs = dodgeHandler && dodgeHandler.getLatestResponseTimeInMs ?
            dodgeHandler.getLatestResponseTimeInMs() : NaN;
        if (streamInfo && streamInfo.index > 0 && _isDefendedStream() && !isNaN(latestInMs)) {
            firstTickDueInMs = latestInMs + _getScheduleWait() + PERIOD_FIRST_TICK_MARGIN_IN_MS;
        }
        return firstTickDueInMs;
    }

    function startScheduleTimer(value) {
        const dueInMs = _takeFirstTickDue();
        if (!isNaN(dueInMs) && isNaN(_getResponseTimeInMs())) {
            _parentStartScheduleTimer.call(parent, Math.max(value || 0, dueInMs - Date.now(), 0));
            return;
        }
        if (dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended()) {
            // While no tick has run since the last response, every restart aims at
            // the same moment, drawn once: the response's arrival plus the wait.
            // What happens after the response, such as its segments' appends,
            // takes each member of a set its own time, so it must not move
            // the tick.
            const responseTimeInMs = _getResponseTimeInMs();
            let minDelay;
            if (isNaN(responseTimeInMs)) {
                minDelay = _getScheduleWait();
            } else {
                if (responseTimeInMs !== dueForResponseTimeInMs) {
                    dueForResponseTimeInMs = responseTimeInMs;
                    dueTimeInMs = responseTimeInMs + _getScheduleWait();
                }
                minDelay = Math.max(0, dueTimeInMs - Date.now());
            }
            _parentStartScheduleTimer.call(parent, Math.max(value || 0, minDelay));
        } else {
            _parentStartScheduleTimer.call(parent, value);
        }
    }

    /**
     * A defended stream's init segments go out as its plan's init cycles, which can be several requests (pieces, the
     * init segments of other representations its quality overrides use). Once they are used up, a new request for an
     * init segment (a quality change, or a seek that aborted the SourceBuffer) replays them: Dodge owns how init
     * segments reach the buffer, and skipping the request would leave the SourceBuffer without one. A stream the
     * DashHandler stub answers for (-1) is left to dash.js.
     * @param {object} representation
     * @param {boolean} isInitSegmentNeeded
     * @return {number}
     */
    function _getInitRequestsLeft(representation, isInitSegmentNeeded) {
        if (!dashHandler || !dashHandler.getRemainingInitCycles) {
            return -1;
        }
        let remaining = dashHandler.getRemainingInitCycles(representation);
        if (isInitSegmentNeeded && remaining === 0) {
            remaining = dashHandler.restartInitCycles(representation);
        }
        return remaining;
    }

    /**
     * Members of an anonymity set do not share their declared durations, so a defended stream's target at the top
     * quality follows its plan's length instead, which trailing padding makes the same in every member.
     * @param {object} representation
     * @return {boolean}
     */
    function _isLongFormContent(representation) {
        if (dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended()) {
            return dashHandler.getDefendedPlanDurationInSeconds(representation) >
                settings.get().streaming.buffer.longFormContentDurationThreshold;
        }
        return _parentIsLongFormContent.call(parent, representation);
    }

    /**
     * A ManagedMediaSource, which dash.js creates wherever the browser has one, asks for no more data and for more
     * from the real buffered ranges (WebKit: no more once the next 30 s from the playhead are buffered, more once the
     * next 10 s are not), which differ between the members of an anonymity set by their holes and the lengths of
     * their segments. A defended stream's requests follow its plan and its level against the playhead clock, and
     * do not wait for that signal, before their first request too: a later period's streams, loaded while the
     * buffer is fullest, would otherwise wait for a signal one member had and its set-mates did not.
     * @return {boolean}
     */
    function _shouldWaitForStreaming() {
        if (_isDefendedStream()) {
            return false;
        }
        return _parentShouldWaitForStreaming.call(parent);
    }

    return {
        _getInitRequestsLeft,
        _isLongFormContent,
        _shouldClearScheduleTimer,
        _shouldWaitForStreaming,
        startScheduleTimer,
    };
}

export default DodgeScheduleControllerOverride;
