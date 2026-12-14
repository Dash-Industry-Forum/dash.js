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

import DefenseRegistry from '../DefenseRegistry.js';
import {
    getResumeCycleIndex, getIncompleteFloor, getReleasedFloor, getBurstOrdinal, getBurstStart,
    getFirstTrailingIndex, getTrailingReleaseIndex, getPlanIndexCount, getFinalizedPlanIndexCount
} from '../plan/CyclePlan.js';
import DodgeConstants from '../constants/DodgeConstants.js';
import { createStrictModeReader } from '../utils/StrictMode.js';
import { createCycleRequestBuilder } from '../requests/CycleRequestBuilder.js';
import { getNominalDurationInSeconds, getNominalIndex, getSeekResumeIndex } from '../plan/NominalTime.js';
import Events from '../../core/events/Events.js';
import MediaPlayerEvents from '../../streaming/MediaPlayerEvents.js';

/**
 * Dodge override for DashHandler: a defended stream's requests are the cycles
 * of its plan, in order, from the extended manifest (DefenseRegistry), not
 * the segments dash.js would pick. The requests themselves are built by
 * requests/CycleRequestBuilder.js; this file decides which cycle goes next,
 * and where the plan resumes after a switch, a seek or a failed request.
 *
 * A stream no defense covers is dash.js's, unless strict mode refuses it
 * (_shouldBlockUndefended).
 *
 * Registered via mediaPlayer.extend('DashHandler', DodgeDashHandlerOverride, true).
 */
function DodgeDashHandlerOverride(config) {
    const context = this.context;
    const parent = this.parent;
    const _parentInitialize = parent.initialize;
    const _parentReset = parent.reset;
    const _parentGetInitRequest = parent.getInitRequest;
    const _parentGetNextSegmentRequest = parent.getNextSegmentRequest;
    const _parentGetNextSegmentRequestIdempotent = parent.getNextSegmentRequestIdempotent;
    const _parentGetSegmentRequestForTime = parent.getSegmentRequestForTime;
    const _parentIsLastSegmentRequested = parent.isLastSegmentRequested;
    const _parentRepeatSegmentRequest = parent.repeatSegmentRequest;
    const _parentGetCurrentIndex = parent.getCurrentIndex;
    const _parentGetLastSegment = parent.getLastSegment;

    const defenseRegistry = DefenseRegistry(context).getInstance();
    const settings = config.settings;
    const adapter = config.adapter;
    const baseURLController = config.baseURLController;
    const urlUtils = config.urlUtils;
    const timelineConverter = config.timelineConverter;
    const segmentsController = config.segmentsController;
    const playbackController = config.playbackController;
    const eventBus = config.eventBus;
    const events = config.events;
    const debug = config.debug;

    let logger,
        getStrictMode,
        // builds the FragmentRequests of the plan's cycles (requests/CycleRequestBuilder.js).
        requestBuilder;

    // The cursor: the plan of the representation in use, the last init and data cycles requested, and the last
    // segment a real data cycle was for.
    let defendedStreamInfo,
        lastInitIndex,
        lastCycleIndex,
        lastSegment,
        mediaHasFinished,
        lastResolvedLabel,
        reportedLabels,
        // Segment index below which segments are already in the buffer: their cycles go out as padding (demoted).
        resumeFloor,
        // After a switch that replaced the buffer, or a seek that cleared it, which take the trailing credit out of the
        // level, the trailing index the resume is for: no trailing index below it is credited again, as a longer member
        // releases no segment below the one it needs. -Infinity otherwise.
        creditFloor;

    // Where the plan resumes. Every resume is read off buffer directives, so it is the same in every member of an
    // anonymity set; the transitions:
    // - _resumeFor: the cursor is set back to the start of the burst that resumes a segment; switchFloors become this
    //   resume's, and pendingResume, floorsAtSeek, and replacedSwitchResume go.
    // - _takeSwitchResume (a change of representation, updateDefendedStreamInfo): the cursor is set where the new plan
    //   resumes, and switchFloors become that resume's; or, while a switch that replaced the buffer waits for the
    //   playhead clock, the resume is kept in replacedSwitchResume; or, while a seek that cleared the buffer has
    //   yet to resume, it is applied and its floors kept in floorsAtSeek.
    // - _resumeAtClock (a switch that replaced the buffer): isResumingAtClock until getSegmentRequestForTime resumes
    //   at the playhead clock's segment.
    // - _setAsideForSeek (a seek that cleared the buffer, restartInitCycles): isResumingAtSeekTarget until
    //   getSegmentRequestForTime resumes at the target; switchFloors are set aside in floorsAtSeek, and come back only
    //   where the target lies past the plan while cycles remain.
    // - pendingResume (progressive plans only): the segment to resume for, where the plan is not generated as far as
    //   the resume yet; getNextSegmentRequest sets the cursor once the batch holding its cycles arrives.
    let pendingResume,
        // {from, need, burst} of the last resume, so a switch right after a resume cannot resume earlier.
        switchFloors,
        // The floors a seek of the viewer's that clears the buffer set aside, or that a switch first seen while such
        // a seek's resume is pending set aside: where the seek's resume lies past the plan while cycles remain, the
        // plan goes on from where it was, and so do they.
        floorsAtSeek,
        // A switch that replaces the buffer is under way: the next request is at the playhead, not where the outgoing
        // representation's buffer directives had reached, and at the playhead clock's position, not the real
        // playhead's.
        isResumingAtClock,
        // The resume a switch that replaces the buffer would have had from the outgoing representation's cursor, as
        // any other switch has, in place of the playhead clock's, for the plan of the representation switched to last:
        // a seek that takes the clock's resume over and lies past the plan goes on from there.
        replacedSwitchResume,
        // A seek of the viewer's that the stream takes for unbuffered, which clears all of its buffer, is under
        // way: the next request is for where it resumes (its target, or the segment before it, getSeekResumeIndex), not
        // for dash.js's own seek to the end of the stream.
        isResumingAtSeekTarget;

    // The requests built since the last resume, the last init and data requests among them (the data request until it
    // is answered), and the init and data cycles to be requested again because the download of that request failed or
    // a seek past the plan aborted it; null when there is none. A resume forgets them.
    let builtRequests,
        lastInitRequest,
        lastDataRequest,
        retryInitIndex,
        retryCycleIndex;

    function setup() {
        logger = debug.getLogger({ __dashjs_factory_name: 'DodgeDashHandlerOverride' });
        getStrictMode = createStrictModeReader(settings, logger, () => defenseRegistry.getStrictModeAtLoad());
        requestBuilder = createCycleRequestBuilder({
            parent,
            settings,
            adapter,
            baseURLController,
            urlUtils,
            timelineConverter,
            segmentsController,
            logger
        });
        _resetState();
        // MediaPlayerEvents, not the core Events: dash.js adds the player's events to the core Events instance at
        // run time (MediaPlayer), and the Dodge bundle carries a copy of that module it never adds them to.
        eventBus.on(MediaPlayerEvents.FRAGMENT_LOADING_COMPLETED, _onFragmentLoadingCompleted);
        // Core events, which the core Events module defines itself.
        eventBus.on(Events.BUFFER_REPLACEMENT_STARTED, _onBufferReplacementStarted);
        eventBus.on(Events.SET_FRAGMENTED_TEXT_AFTER_DISABLED, _onFragmentedTextEnabled);
    }

    /**
     * A switch that replaces the buffer (a switch of the audio track, or
     * a quality switch the application forces to replace what is buffered):
     * dash.js clears the buffer and asks for media at the playhead, as after a
     * seek. Resumed where the outgoing representation's buffer directives had
     * reached, the new plan would leave the stretch from the playhead to
     * there unfetched, and playback would stand there for good.
     * @param {Object} e
     */
    function _onBufferReplacementStarted(e) {
        if (!e || e.mediaType !== parent.getType() || e.streamId !== parent.getStreamId()) {
            return;
        }
        _resumeAtClock();
    }

    /**
     * Fragmented text turned back on: StreamProcessor asks for the segment at the real playhead
     * (_onSetFragmentedTextAfterDisabled), which each member's own holes and stalls set, as a switch that replaces
     * the buffer asks for it. It resumes at the playhead clock's position as that does, and what text had queued
     * goes, as at such a switch: a response that came in while text was off can have left a segment whole in one
     * member and in pieces still to come in a set-mate.
     * @param {Object} e
     */
    function _onFragmentedTextEnabled(e) {
        if (!e || e.mediaType !== parent.getType() || e.streamId !== parent.getStreamId()) {
            return;
        }
        const dodgeHandler = context._dodgeHandler;
        if (dodgeHandler) {
            dodgeHandler.dropQueued(e.streamId, e.mediaType);
        }
        _resumeAtClock();
    }

    // The next request is for the segment at the playhead clock's position (getSegmentRequestForTime).
    function _resumeAtClock() {
        isResumingAtClock = true;
        switchFloors = null;
        floorsAtSeek = null;
        replacedSwitchResume = null;
        _forgetBeforeResume();
    }

    // The playhead clock's time, the same in every member of a set, or NaN before playback has started.
    function _getPlayheadClockTime() {
        const dodgeHandler = context._dodgeHandler;
        const playheadClock = dodgeHandler ? dodgeHandler.getPlayheadClock() : null;
        return playheadClock ? playheadClock.getTime(Date.now() / 1000) : NaN;
    }

    // The index of the segment, or of the trailing index past the content, that holds `time`, at the duration the
    // MPD declares: the members of a set share it, while their segments' own durations and lengths differ.
    function _getNominalIndex(representation, time) {
        return getNominalIndex(time, representation.adaptation.period.start,
            getNominalDurationInSeconds(representation));
    }

    // Whether `time` lies at the end of a plan whose length is settled or past it, its trailing buffer directives
    // included, at the duration the MPD declares: a member whose media runs a little long has media there, the others
    // none. A plan generated during playback has its length settled once finalized.
    function _isPastPlan(representation, time) {
        return _getNominalIndex(representation, time) >= getFinalizedPlanIndexCount(defendedStreamInfo);
    }

    /**
     * Whether a seek's target lies at the end of a plan that has gone out in full, or past it: every member has
     * sent its whole plan, and there is nothing left to fetch there.
     * @param {Object} representation
     * @param {number} time
     * @returns {boolean}
     */
    function isPastFinishedPlan(representation, time) {
        return !!representation && _allCyclesRequested() && _isPastPlan(representation, time);
    }

    /**
     * Where a seek of the viewer's that cleared the buffer resumes the plan: at the target, or, where the plan resumes
     * for the segment before the target's (getSeekResumeIndex), half a segment into that one.
     * @param {Object} representation
     * @param {number} time
     * @returns {number}
     */
    function _getSeekResumeTime(representation, time) {
        const duration = getNominalDurationInSeconds(representation);
        if (!(duration > 0)) {
            return time;
        }
        const periodStartInSeconds = representation.adaptation.period.start;
        const index = getSeekResumeIndex(time, periodStartInSeconds, duration);
        return index === _getNominalIndex(representation, time) ? time :
            periodStartInSeconds + (index + 0.5) * duration;
    }

    /**
     * A request this handler built last failed after HTTPLoader's retries:
     * its cycle is requested again, built from the plan at the same
     * place, and the stream does not move on without it. Every member of an
     * anonymity set under the same network sends the same requests then, as
     * none of them depends on the member. DodgeHandler schedules the stream
     * again after dash.js's retry interval.
     * @param {Object} e
     */
    function _onFragmentLoadingCompleted(e) {
        if (!e.request || !builtRequests.has(e.request)) {
            return;
        }
        if (!e.error) {
            // Answered: a seek's abort no longer cuts it off (getSegmentRequestForTime).
            if (e.request === lastDataRequest) {
                lastDataRequest = null;
            }
            return;
        }
        if (e.request === lastDataRequest) {
            retryCycleIndex = lastDataRequest.cyclePosition;
            lastDataRequest = null;
            mediaHasFinished = false;
        } else if (e.request === lastInitRequest) {
            retryInitIndex = lastInitRequest.initCyclePosition;
            lastInitRequest = null;
        } else {
            // Later requests were built since this one, with no resume between: it cannot be requested again without
            // them, and the plan cannot go on without it.
            const dodgeHandler = context._dodgeHandler;
            if (dodgeHandler) {
                dodgeHandler.recordStall(parent.getStreamId(), parent.getType(),
                    'a request failed after later ones of its plan were requested');
            }
        }
    }

    // What a resume leaves behind: the requests built before it, which are not requested again, and an earlier
    // replacement's credit floor.
    function _forgetBeforeResume() {
        creditFloor = -Infinity;
        builtRequests = new WeakSet();
        lastInitRequest = null;
        lastDataRequest = null;
        retryInitIndex = null;
        retryCycleIndex = null;
    }

    // The init cycle the stream requests next: the one whose download failed, else the one after the last requested.
    function _getNextInitIndex() {
        return retryInitIndex !== null ? retryInitIndex : lastInitIndex + 1;
    }

    // The data cycle the stream requests next: the one whose download failed, else the one after the last requested.
    function _getNextCycleIndex() {
        return retryCycleIndex !== null ? retryCycleIndex : lastCycleIndex + 1;
    }

    function _resetState() {
        defendedStreamInfo = null;
        lastInitIndex = -1;
        lastCycleIndex = -1;
        lastSegment = null;
        requestBuilder.reset();
        mediaHasFinished = false;
        lastResolvedLabel = null;
        reportedLabels = new Set();
        resumeFloor = -Infinity;
        pendingResume = null;
        switchFloors = null;
        floorsAtSeek = null;
        _forgetBeforeResume();
        isResumingAtClock = false;
        replacedSwitchResume = null;
        isResumingAtSeekTarget = false;
    }

    // Whether this stream's requests are refused because no defense covers its representation while an extended
    // manifest is in force: every strict mode other than NONE enforces per-representation defense requirements.
    function _shouldBlockUndefended() {
        return getStrictMode() !== DodgeConstants.STRICT_MODE.NONE && defenseRegistry.hasContent();
    }

    function reset() {
        // StreamProcessor drops its DashHandler at its reset.
        eventBus.off(MediaPlayerEvents.FRAGMENT_LOADING_COMPLETED, _onFragmentLoadingCompleted);
        eventBus.off(Events.BUFFER_REPLACEMENT_STARTED, _onBufferReplacementStarted);
        eventBus.off(Events.SET_FRAGMENTED_TEXT_AFTER_DISABLED, _onFragmentedTextEnabled);
        _resetState();
        _parentReset.call(parent);
    }

    function initialize(isDynamic) {
        mediaHasFinished = false;
        _parentInitialize.call(parent, isDynamic);
    }

    function getInitRequest(mediaInfo, representation) {
        if (!representation || !defendedStreamInfo) {
            if (_shouldBlockUndefended()) {
                return null; // block undefended request
            }
            // No extended manifest loaded, fall back to vanilla DashHandler.
            return _parentGetInitRequest.call(parent, mediaInfo, representation);
        }

        const initIndex = _getNextInitIndex();
        const cycle = defendedStreamInfo['init'][initIndex];
        if (!cycle) {
            return null;
        }

        // Resolve the effective representation for this init cycle. When
        // cycle.quality is present, fetch the alternate representation's init
        // segment so it is cached in the Dodge-owned cache under that rep's ID
        // (required by the handling in DodgeBufferControllerOverride). On any
        // resolution failure, stall + never silently fall back to the home
        // representation, which would corrupt the defense.
        const effectiveRep = requestBuilder.resolveCycleRepresentation(representation, cycle);
        if (!effectiveRep) {
            return null;
        }

        const request = requestBuilder.generateInitRequest(mediaInfo, effectiveRep, representation.mediaInfo.type,
            cycle.range, cycle.padding);
        if (!request) {
            // URL resolution failed: stall without advancing lastInitIndex, so
            // the scheduler retries this same init cycle. Advancing here would
            // skip the cycle and corrupt the defense's init sequence.
            return null;
        }

        lastInitIndex = Math.max(lastInitIndex, initIndex);
        retryInitIndex = null;

        request.full = !!cycle.full;
        request.buffer = !!cycle.buffer;
        if (effectiveRep.id !== representation.id) {
            request.homeRepresentationId = representation.id;
        }
        request.initCyclePosition = initIndex;
        lastInitRequest = request;
        builtRequests.add(request);
        return request;
    }

    /**
     * Whether the cycle at `position` sits past all playable content.
     *
     * A progressive stream cannot answer this yet. `maxNoPad` and the length of
     * `data` describe the cycles generated so far rather than the ones the
     * defense will end up with, so a batch ending in padding, which is an
     * ordinary shape, would read as the trailing phase while content is still
     * being generated. `finalizeStream` settles it, the same way it settles
     * `isLastSegmentRequested`.
     *
     * @param {number} position - Cycle position within `data`.
     * @returns {boolean} True when the cycle is trailing padding.
     */
    function _isTrailingCycle(position) {
        return !defendedStreamInfo['progressive'] && position > defendedStreamInfo['maxNoPad'];
    }

    /**
     * Whether the last resume, a representation switch in the trailing padding,
     * needs nothing but trailing indices (CyclePlan):
     * every segment was released before it, so the content cycles its refetch
     * reaches back to are padding and the trailing phase goes on through them,
     * what it has credited with it.
     *
     * @returns {boolean}
     */
    function _isTrailingResume() {
        return !defendedStreamInfo['progressive'] && resumeFloor >= getFirstTrailingIndex(defendedStreamInfo);
    }

    /**
     * Whether a defended stream has gone out in full, so that a request
     * finding no cycle means the stream is finished rather than stuck in a gap.
     *
     * @param {Object} representation
     * @param {number} bufferingTime
     * @returns {boolean}
     */
    function isDefendedPlanFinished(representation, bufferingTime) {
        return !!defendedStreamInfo && isLastSegmentRequested(representation, bufferingTime);
    }

    // Whether a defense covers the stream and its plan is finalized, so its length is settled (finalizeStream).
    function _isPlanFinalized() {
        return !!defendedStreamInfo && !defendedStreamInfo['progressive'];
    }

    /** Every cycle of a finalized stream has been requested: the stream is done. */
    function _allCyclesRequested() {
        return _isPlanFinalized() && _getNextCycleIndex() > defendedStreamInfo['data'].length - 1;
    }

    /**
     * Stall the stream: a cycle names a segment that cannot be fetched.
     *
     * Returning null retries the cycle, and for this condition no retry
     * can help. Dodge only ever runs on static manifests, so whether an index
     * resolves is a fixed property of the presentation rather than something
     * that settles: the availability window does not move, and a segment
     * outside the period is outside it for good.
     *
     * @param {number} position - Position of the cycle in the list.
     * @param {number} index - Segment index the cycle asked for.
     * @param {Object} representation - Representation it was looked up in.
     */
    function _stallOnUnresolvedCycle(position, index, representation) {
        const dodgeHandler = context._dodgeHandler;
        if (dodgeHandler) {
            dodgeHandler.recordStall(parent.getStreamId(), parent.getType(),
                'cycle ' + position + ' asks for segment index ' + index +
                ' of representation ' + (representation ? representation.id : '(unknown)') +
                ', which the presentation does not contain');
        }
    }

    function getSegmentRequestForTime(mediaInfo, representation, time) {
        if (!representation || !representation.segmentInfoType || !defendedStreamInfo) {
            if (_shouldBlockUndefended()) {
                return null; // block undefended request
            }
            // No extended manifest, fall back to vanilla DashHandler.
            return _parentGetSegmentRequestForTime.call(parent, mediaInfo, representation, time);
        }

        // After a switch that replaces the buffer, dash.js asks for the real playhead's time, which each member's own
        // holes and stalls set; the playhead clock is the same in every member. A shorter member's clock may stand in
        // its trailing padding, past its own content, where a longer member's stands in a segment.
        if (isResumingAtClock) {
            isResumingAtClock = false;
            // A switch that replaces the buffer resumes at the clock, a seek of the viewer's before it included. No
            // seek takes this resume over from here, whether it finds a cycle or not (a clock outside the plan), so the
            // resume the switch kept for that goes too: a switch before dash.js asks again would read its floors.
            isResumingAtSeekTarget = false;
            replacedSwitchResume = null;
            const clockTimeInSeconds = _getPlayheadClockTime();
            if (!isNaN(clockTimeInSeconds)) {
                const index = _getNominalIndex(representation, clockTimeInSeconds);
                logger.debug('Resume after a switch that replaced the buffer: clock ' + clockTimeInSeconds + ', index ' + index);
                const request = _resumeFor(index, mediaInfo, representation);
                creditFloor = index;
                if (request && request.trailingIndex < creditFloor) {
                    request.trailingIndex = -1;
                }
                return request;
            }
        }

        // A seek to within one segment of the stream end is dash.js's own seek to the end of the stream (its gap
        // jump to the declared duration, or PlaybackController's seek on PLAYBACK_ENDED), not a request for content.
        // getNextSegmentRequest takes it: the next trailing cycle while any remain, null once all have gone out.
        // Two cases are not that seek:
        // - A seek of the viewer's that cleared the buffer (restartInitCycles), unless it resumes past the plan:
        //   every member fetches from the target, or the segment before it (getSeekResumeIndex).
        // - A stream that has requested no data cycle yet and so has no plan to continue. dash.js can mark playback
        //   ended before then: the element waits within smallGapLimit of the stream's end, or at the target of a seek
        //   into the next period while the period before is still active.
        const resumeTime = isResumingAtSeekTarget ? _getSeekResumeTime(representation, time) : time;
        const isEndOfStream = isResumingAtSeekTarget ? _isPastPlan(representation, resumeTime) :
            ((lastCycleIndex >= 0 && playbackController.getTimeSinceStreamEnd() > 0) || _allCyclesRequested()) &&
                playbackController.getStreamEndTime(representation.mediaInfo.streamInfo) - time <
                    representation.segmentDuration;
        if (isEndOfStream) {
            // Past the plan while cycles remain, the plan goes on from where it was, with the floors of the
            // resume it goes on from. The request under way, which dash.js aborted at the seek and the cursor has
            // passed, is requested again first, as a failed one is: without it its segment would go in short of that
            // piece, or its buffer directive would never come.
            if (isResumingAtSeekTarget && floorsAtSeek) {
                switchFloors = floorsAtSeek;
                floorsAtSeek = null;
            }
            if (isResumingAtSeekTarget && lastDataRequest) {
                retryCycleIndex = lastDataRequest.cyclePosition;
                lastDataRequest = null;
                mediaHasFinished = false;
            }
            isResumingAtSeekTarget = false;
            return getNextSegmentRequest(mediaInfo, representation);
        }

        // Start with the segment. Resolve segment.index from the current
        // representation's timeline (authoritative for playback). Past the
        // member's content, in the trailing padding of a period shorter than its
        // set's, declared at the set's length, a timeline of the member's own
        // (SegmentTimeline) has none: the trailing index there, as
        // a resume at the playhead clock finds it.
        const segment = segmentsController.getSegmentByTime(representation, resumeTime);
        const index = segment ? segment.index :
            (_isPastPlan(representation, resumeTime) ? NaN : _getNominalIndex(representation, resumeTime));
        if (isNaN(index)) {
            logger.debug('No segment found for time ' + time);
            return null;
        }
        logger.debug('Index for time ' + time + (resumeTime !== time ? ' (resumed for ' + resumeTime + ')' : '') + ' is ' +
            index + (segment ? '' : ', past the content'));
        const request = _resumeFor(index, mediaInfo, representation);
        // A retry of a request that came to nothing (a progressive plan not generated that far yet) is for the
        // same target.
        if (request) {
            isResumingAtSeekTarget = false;
            // No trailing index below the target is credited again, as a longer member releases no segment below
            // the one it needs: the resume can go back a burst or more for the prefetch.
            creditFloor = index;
            if (request.trailingIndex < creditFloor) {
                request.trailingIndex = -1;
            }
        }
        return request;
    }

    // Resume at the first cycle of the group holding the segment's first real
    // cycle (getResumeCycleIndex), and serve every cycle from there: earlier
    // segments' cycles go out as padding (resumeFloor). `index` may be a
    // trailing index (CyclePlan), which the resume reads as a segment.
    function _resumeFor(index, mediaInfo, representation) {
        let floor = index;
        let need = floor;
        if (switchFloors && floor < switchFloors.from) {
            floor = switchFloors.from;
            need = Math.max(switchFloors.need, floor);
        }
        // Start of the burst group that resumes `floor` (prefetchBursts bursts
        // back for prefetch defended streams; see CyclePlan).
        const cycleIndex = getResumeCycleIndex(defendedStreamInfo, floor);
        logger.debug('Resume for segment ' + index + ', from ' + floor + ', needs from ' + need +
            ', at cycle ' + cycleIndex + (switchFloors ? ', switch floors ' + switchFloors.from + '/' + switchFloors.need : ''));
        if (cycleIndex < 0) {
            return null;
        }
        // Rewind the cursor to just before the resume cycle; segments below `need`
        // will be fetched as padding.
        _forgetBeforeResume();
        lastCycleIndex = cycleIndex - 1;
        lastSegment = null;
        resumeFloor = need;
        pendingResume = null;
        // A switch before this resume's first real request resumes from here.
        switchFloors = { from: floor, need, burst: getBurstOrdinal(defendedStreamInfo, cycleIndex) };
        floorsAtSeek = null;
        replacedSwitchResume = null;
        // Serve the first request of the resumed stream via the normal path.
        return getNextSegmentRequest(mediaInfo, representation);
    }

    function getNextSegmentRequest(mediaInfo, representation) {
        if (!representation || !representation.segmentInfoType || !defendedStreamInfo) {
            if (_shouldBlockUndefended()) {
                return null; // block undefended request
            }
            // No extended manifest, fall back to vanilla DashHandler.
            return _parentGetNextSegmentRequest.call(parent, mediaInfo, representation);
        }

        // Init-only defended stream (e.g. non-fragmented text): no data cycles to serve.
        if (defendedStreamInfo['data'].length === 0) {
            // A progressive manifest may not have its first data batch yet:
            // stall (await the next append) rather than finishing.
            if (defendedStreamInfo['progressive']) {
                return null;
            }
            mediaHasFinished = true;
            return null;
        }

        // A switch whose resume point a progressive stream has not reached yet
        // (the segment's cycles, or with prefetchBursts its buffer directive, are
        // in a batch still to come) waits for it rather than starting somewhere else.
        if (pendingResume !== null) {
            const resumeIndex = getResumeCycleIndex(defendedStreamInfo, pendingResume);
            if (resumeIndex < 0) {
                return null;
            }
            _forgetBeforeResume();
            lastCycleIndex = resumeIndex - 1;
            pendingResume = null;
        }

        // A resume starts at a burst boundary every member of the anonymity
        // set shares, so cycles of segments the player already has (below resumeFloor)
        // can follow it. They are fetched as padding: their bytes are discarded and
        // their buffer directives release nothing, but the request goes out,
        // because another member may have a real piece at the same place.
        const cycleIndex = _getNextCycleIndex();
        const cycle = defendedStreamInfo['data'][cycleIndex];

        const isDemoted = !!cycle && !cycle.padding && Number(cycle.index) < resumeFloor;
        if (!cycle) {
            // Progressive (incomplete) manifest: playback has caught up to the
            // end of the cycles generated so far. Stall (return null without
            // setting mediaHasFinished) so the scheduler retries once the next
            // batch is appended; finalizeStream() turns progressive off when the
            // defense is complete.
            if (defendedStreamInfo['progressive']) {
                logger.debug('No cycle at index ' + cycleIndex + ' yet; progressive manifest not finalized, stalling');
                return null;
            }
            logger.debug('No cycle found with index ' + cycleIndex);
            mediaHasFinished = true;
            return null;
        }

        // Resolve the effective representation for this cycle (may be an
        // alternate quality override). A failed override returns null and
        // must stall, as falling back to the current representation would
        // silently corrupt the defense shape. A missing cycle.quality is not
        // a failure; resolveCycleRepresentation just returns currentRep.
        const effectiveRep = requestBuilder.resolveCycleRepresentation(representation, cycle);
        if (!effectiveRep) {
            return null;
        }

        // Reuse the cached lastSegment only when the effective representation
        // matches the current one AND the cache was produced under that same
        // representation, otherwise the cached segment would carry a stale
        // representation and generate an incorrect URL.
        const canReuseLast = lastSegment && cycle.index == lastSegment.index &&
            effectiveRep.id === representation.id &&
            lastSegment.representation.id === representation.id;

        // Reuse lastSegment or look up segment by index.
        const segment = canReuseLast
            ? lastSegment
            : requestBuilder.getSegmentByIndex(effectiveRep, cycle.index);
        if (!segment) {
            if (cycle.quality !== undefined && cycle.quality !== null) {
                logger.error('Cycle quality override: alternate representation "' + effectiveRep.id + '" has no segment for index ' + cycle.index);
            } else {
                logger.debug('No segment found, lastSegment = ' + !!lastSegment);
            }
            _stallOnUnresolvedCycle(cycleIndex, cycle.index, effectiveRep);
            return null;
        }

        if (canReuseLast) {
            effectiveRep.segmentDuration = segment.duration;
        }

        // Determine whether a quality override changed the representation.
        const homeRep = (effectiveRep.id !== representation.id) ? representation : null;

        const request = requestBuilder.getRequestForSegment(mediaInfo, segment, cycle.range, cycle.padding || isDemoted,
            homeRep);
        if (!request) {
            // URL resolution failed: stall without advancing lastCycleIndex or
            // mutating lastSegment, so the scheduler retries this same cycle.
            return null;
        }

        // Update invariants only after a request was successfully built. A cycle requested again was
        // requested before: the cursor already stands at it.
        lastCycleIndex = Math.max(lastCycleIndex, cycleIndex);
        retryCycleIndex = null;
        if (!cycle.padding && !isDemoted) {
            lastSegment = segment;
        }

        request.full = !!cycle.full && !isDemoted;
        request.buffer = Array.isArray(cycle.buffer) ? cycle.buffer : !!cycle.buffer;
        request.padding = !!cycle.padding || isDemoted;
        // A demoted cycle's bytes are a copy of a segment the player already has,
        // possibly at a better representation.
        request.demoted = isDemoted;
        request.demotedFull = isDemoted && !!cycle.full;
        request.trail = _isTrailingCycle(cycleIndex) || _isTrailingResume();
        // What a trailing buffer directive releases, which the buffer controller credits once: a switch can
        // request it again.
        request.trailingIndex = _isTrailingCycle(cycleIndex) && (cycle.buffer === true || Array.isArray(cycle.buffer))
            ? getTrailingReleaseIndex(defendedStreamInfo, cycleIndex)
            : -1;
        if (request.trailingIndex < creditFloor) {
            request.trailingIndex = -1;
        }
        // The request's position in the plan; DodgeHandler records it as the last
        // completed cycle (switch guard cursor).
        request.cyclePosition = cycleIndex;
        lastDataRequest = request;
        builtRequests.add(request);
        return request;
    }

    /**
     * CMCD probing: return null during defended playback so that nor/nrr
     * headers are not emitted - advertising the next cycle's URL or byte
     * range is not desirable.
     */
    function getNextSegmentRequestIdempotent(mediaInfo, representation) {
        if (!representation || !representation.segmentInfoType || !defendedStreamInfo) {
            if (_shouldBlockUndefended()) {
                return null;
            }
            // Fall back to vanilla DashHandler.
            return _parentGetNextSegmentRequestIdempotent.call(parent, mediaInfo, representation);
        }

        return null;
    }

    function isLastSegmentRequested(representation, bufferingTime) {
        if (!defendedStreamInfo) {
            if (_shouldBlockUndefended()) {
                return false; // stall undefended stream
            }
            // Fall back to vanilla DashHandler.
            return _parentIsLastSegmentRequested.call(parent, representation, bufferingTime);
        }

        // Progressive (incomplete) manifest: never report the last segment as
        // requested until finalizeStream() clears the flag, even if playback
        // has temporarily caught up to the last generated cycle. Otherwise the
        // player would declare the stream finished while more cycles are still
        // being generated.
        if (defendedStreamInfo['progressive']) {
            return false;
        }

        // Init-only defended stream: finished once getNextSegmentRequest has been called.
        if (defendedStreamInfo['data'].length === 0) {
            return mediaHasFinished;
        }

        // After a switch in the trailing padding, no real cycle is requested again, so
        // lastSegment stays empty: every segment was requested before the switch.
        if (!representation || lastCycleIndex < 0 || (!lastSegment && !_isTrailingResume())) {
            return false;
        }

        if (retryCycleIndex !== null) {
            return false;
        }

        if (mediaHasFinished) {
            return true;
        }

        if (lastSegment && !isNaN(bufferingTime) &&
                lastSegment.presentationStartTime + lastSegment.duration > bufferingTime) {
            return false;
        }

        if (lastCycleIndex >= defendedStreamInfo['data'].length - 1) {
            return true;
        }

        return false;
    }

    function repeatSegmentRequest(mediaInfo, representation) {
        // An undefended stream's segments are dash.js's own, so is its last one.
        if (!defendedStreamInfo) {
            if (_shouldBlockUndefended()) {
                return null; // block undefended request
            }
            return _parentRepeatSegmentRequest.call(parent, mediaInfo, representation);
        }
        if (!lastSegment) {
            return null;
        }
        return getSegmentRequestForTime(mediaInfo, representation, lastSegment.presentationStartTime);
    }

    function getCurrentIndex() {
        if (!defendedStreamInfo) {
            return _parentGetCurrentIndex.call(parent);
        }
        return lastSegment ? lastSegment.index : -1;
    }

    function getLastSegment() {
        if (!defendedStreamInfo) {
            return _parentGetLastSegment.call(parent);
        }
        return lastSegment;
    }

    /**
     * How many init cycles are still needed, for the representation the
     * caller names. ScheduleController uses this to choose the init path
     * over the media path, and it asks before StreamProcessor has called
     * updateDefendedStreamInfo for the switch it is about to make, so the state
     * here still describes the representation being switched away from. That
     * one has no init cycles left, and answering 0 sends the scheduler down the
     * media path: the new representation's first media segment would then go
     * out before any of its init cycles. Answer for the representation asked
     * about instead. Callers that mean "the stream in use" pass nothing.
     *
     * @param {Object} [representation] - The representation being asked about.
     * @returns {number} Remaining init cycles, or -1 when no defense covers it.
     */
    function getRemainingInitCycles(representation) {
        if (!defendedStreamInfo) { return -1; }

        if (representation && representation.id !== lastResolvedLabel) {
            const pending = defenseRegistry.getDefendedStreamInfo(representation.id,
                representation.adaptation.period.index);
            return pending ? pending['init'].length : -1;
        }

        return defendedStreamInfo['init'].length - _getNextInitIndex();
    }

    /**
     * Serve the init cycle sequence again from the start.
     *
     * ScheduleController calls this when the player asks for an init segment
     * on a representation whose cycles are already used up. A seek aborts the
     * SourceBuffer, and StreamProcessor then sets `initSegmentRequired` so the
     * init segment is appended again. The stream processor override also calls
     * it before a seek to where nothing is buffered, whether the cycles are
     * used up or not, since such a seek can abort a piece of an init in the
     * middle of the sequence.
     *
     * Only the init counter moves. `lastCycleIndex` and `lastSegment` describe
     * where playback is in the data cycles, which a re-init does not change.
     *
     * @param {Object} [representation] - The representation being initialized,
     *          for its stream end and segment duration.
     * @param {boolean} [isClearingSeek=false] - The stream processor override's
     *          call, before a seek of the viewer's that the stream takes for
     *          unbuffered: the buffer is cleared whole, and the stream
     *          fetches from the target, or the segment before it
     *          (getSeekResumeIndex), init first, wherever it lies. In a
     *          period that has sent its plan, its next period loading, every
     *          seek within it is one, and a target within its last segment
     *          would be taken for dash.js's seek to the end of the stream.
     * @param {number} [seekTimeInSeconds=NaN] - With isClearingSeek, the
     *          seek's target.
     * @returns {number} Init cycles now to be sent, or -1 when no defense covers
     *          the stream.
     */
    function restartInitCycles(representation, isClearingSeek = false, seekTimeInSeconds = NaN) {
        if (!defendedStreamInfo) {
            return -1;
        }

        // dash.js asks for the init again on its end-of-stream seek; once the
        // defended stream is done, do not replay it (0 cycles). After a seek
        // that clears the buffer, it asks for the target's.
        if (representation && !isClearingSeek && !isResumingAtSeekTarget &&
                (playbackController.getTimeSinceStreamEnd() > 0 || _allCyclesRequested()) &&
                playbackController.getStreamEndTime(representation.mediaInfo.streamInfo) -
                    playbackController.getTime() < representation.segmentDuration) {
            logger.debug('Init asked for again at the end of the stream with the defended stream done; not replaying it');
            return 0;
        }
        // A seek that clears the buffer resumes at its target; one that keeps the buffer changes nothing here.
        if (isClearingSeek) {
            _setAsideForSeek();
            _dropQueuedBeforeResume(representation, seekTimeInSeconds);
        }

        lastInitIndex = -1;
        lastInitRequest = null;
        retryInitIndex = null;
        return defendedStreamInfo['init'].length;
    }

    // A seek that clears the buffer is to resume at its target (getSegmentRequestForTime).
    // - The floors of the last resume are set aside, as the seek resumes with none (_resumeFor). They come back only
    //   past the plan while cycles remain, where the plan goes on from where it was.
    // - A switch that replaced the buffer and has not resumed yet gives its resume up to the seek. The buffer
    //   controller counts the level from where a seek resumes (getSeekResumeIndex): resumed at the clock's segment
    //   instead, the clock would wait for the end of an append each member times. The switch's cursor is applied
    //   first, since the switch had set the cursor back to the start of the plan: past the plan while cycles remain the
    //   seek has no resume of its own, and the plan would go out again from its first cycle.
    function _setAsideForSeek() {
        isResumingAtSeekTarget = true;
        if (switchFloors) {
            floorsAtSeek = switchFloors;
        }
        switchFloors = null;
        if (isResumingAtClock && replacedSwitchResume) {
            _applySwitchResume(replacedSwitchResume);
            floorsAtSeek = replacedSwitchResume.floors;
        }
        replacedSwitchResume = null;
        isResumingAtClock = false;
    }

    /**
     * At a seek that clears the buffer, what the media type had assembled and not yet released, or collected in pieces,
     * covers media the clear takes out: released at the next buffer directive, it would go in after the clear and
     * count in InsufficientBufferRule's warm-up after the seek, in a member that had a segment waiting at the moment
     * of the seek, which that moment decides. The plan fetches again what it needs from where the seek resumes, so
     * DodgeHandler drops it.
     * @param {Object} representation
     * @param {number} seekTimeInSeconds
     * @private
     */
    function _dropQueuedBeforeResume(representation, seekTimeInSeconds) {
        const dodgeHandler = context._dodgeHandler;
        if (!dodgeHandler || (representation &&
                _isPastPlan(representation, _getSeekResumeTime(representation, seekTimeInSeconds)))) {
            return;
        }
        dodgeHandler.dropQueued(parent.getStreamId(), parent.getType());
    }

    // Where a change of representation resumes (updateDefendedStreamInfo), as the resume state stands.
    function _takeSwitchResume(resume) {
        if (isResumingAtClock && !isResumingAtSeekTarget) {
            // A switch that replaces the buffer resumes at the playhead (_onBufferReplacementStarted), at the
            // playhead clock's position (getSegmentRequestForTime), and so does a second switch before that
            // resume, which keeps the first one's resume for its own plan.
            replacedSwitchResume = resume;
        } else if (isResumingAtSeekTarget) {
            // A seek that cleared the buffer and has yet to resume (restartInitCycles) resumes from its target, not
            // from where this cursor, from before the seek, stood: as floors, the cursor's would hold the seek's
            // resume there, the element waiting at the target for good. Past the plan while cycles remain, the
            // plan goes on from the switch's resume, and with its floors (getSegmentRequestForTime).
            _applySwitchResume(resume);
            floorsAtSeek = resume.floors;
        } else {
            _applySwitchResume(resume);
            switchFloors = resume.floors;
            floorsAtSeek = null;
        }
    }

    // Set the cursor where a switch resumes (updateDefendedStreamInfo): a progressive plan not generated that far yet
    // resumes once it is.
    function _applySwitchResume(resume) {
        if (resume.resumeIndex >= 0) {
            lastCycleIndex = resume.resumeIndex - 1;
            resumeFloor = resume.floor;
        } else if (defendedStreamInfo['progressive']) {
            pendingResume = resume.resumeFrom;
            resumeFloor = resume.floor;
        } else {
            logger.warn('Representation "' + resume.label + '" has no data cycle for segment index ' +
                resume.resumeFrom + ', where the representation switched away from was to resume. ' +
                'Playback restarts at the beginning of this representation\'s cycles. ' +
                'Give every defended representation the same segment indices!');
        }
    }

    function updateDefendedStreamInfo(representation) {
        if (!representation) {
            defendedStreamInfo = null;
            return false;
        }

        const period = representation.adaptation.period.index;
        const adaptation = representation.adaptation.index;
        const quality = representation.index;
        const label = representation.id;

        // On a home representation switch (e.g. ABR picked a different
        // quality), the counters cannot carry over: each stream entry owns its
        // cycle array, so cycle N of the new one is an unrelated part of the
        // defense. StreamProcessor calls this method before every init/segment
        // request, so same-label re-queries preserve state; only a genuine
        // label change moves the counters.
        const previousLabel = lastResolvedLabel;
        const previousSegment = lastSegment;
        const previousStream = defendedStreamInfo;
        const previousCycle = lastCycleIndex;
        lastResolvedLabel = label;

        defendedStreamInfo = defenseRegistry.getDefendedStreamInfo(label, period);

        if (previousLabel !== null && previousLabel !== label) {
            logger.debug('Home representation switched from ' + previousLabel + ' to ' + label);

            // The new representation needs its own init segment, so its init
            // cycles start over. lastSegment described a segment of the old
            // representation and would generate that representation's URL,
            // so it goes; the next request looks the segment up afresh.
            lastInitIndex = -1;
            lastCycleIndex = -1;
            lastSegment = null;
            mediaHasFinished = false;
            resumeFloor = -Infinity;
            pendingResume = null;
            _forgetBeforeResume();

            // Data cycles resume at the segment index that was last requested,
            // rather than restarting the video from the beginning of the new
            // cycle array. That index is re-fetched under the new representation
            // instead of skipped: a switch can arrive between two cycles of the
            // same segment, and continuing past a segment that was never
            // assembled would leave a hole in the buffer.
            // While a seek's resume is pending, the floors of the resume before it are the ones it set aside; while a
            // switch that replaced the buffer waits for the playhead clock's resume, those of the resume it keeps.
            const floorsBefore = isResumingAtSeekTarget ? floorsAtSeek :
                (replacedSwitchResume ? replacedSwitchResume.floors : switchFloors);
            if (defendedStreamInfo && (previousSegment || floorsBefore || (previousStream && previousCycle >= 0))) {
                const dodgeHandler = context._dodgeHandler;
                // Where the new representation's plan resumes, read off the buffer directives (getReleasedFloor).
                let floor = previousSegment ? previousSegment.index : Infinity; // no request to bound it
                let resumeFrom = previousSegment ? floor : -Infinity;
                let resumeIndex;
                if (previousStream && previousCycle >= 0) {
                    const lastCompletedCycle = dodgeHandler ?
                        dodgeHandler.getLastCompletedCycle(parent.getStreamId(), parent.getType(), previousLabel) : -1;
                    const cursor = lastCompletedCycle >= previousCycle ? previousCycle + 1 : previousCycle;
                    floor = Math.min(floor, getIncompleteFloor(previousStream, cursor));
                    resumeFrom = getReleasedFloor(previousStream, cursor);
                    floor = Math.max(floor, resumeFrom);
                }
                if (floorsBefore) {
                    // A resume puts the cursor back by up to prefetchBursts
                    // bursts, so a cursor read soon after one stands behind what
                    // had already been requested.
                    resumeFrom = Math.max(resumeFrom, floorsBefore.from);
                    if (floor === Infinity) {
                        floor = floorsBefore.need;
                    }
                    floor = Math.max(floor, floorsBefore.need, resumeFrom);
                }
                // A segment the outgoing representation has whole but not released is queued, and DodgeHandler drops
                // it at this switch: needed from there, the new plan fetches it.
                const lowestQueued = dodgeHandler ?
                    dodgeHandler.getLowestQueuedIndex(parent.getStreamId(), parent.getType()) : Infinity;
                floor = Math.max(resumeFrom, Math.min(floor, lowestQueued));
                let burst;
                // In the trailing padding a switch resumes for a trailing index as
                // a longer member's resumes for a segment (getReleasedFloor). Past
                // the last buffer directive nothing is left to resume for: resume
                // by burst count instead.
                if (previousStream && getResumeCycleIndex(previousStream, resumeFrom) < 0) {
                    // Every segment and trailing index was released. Resume by burst count.
                    burst = getBurstOrdinal(previousStream, previousCycle) -
                        (defendedStreamInfo['prefetchBursts'] || 0);
                    if (floorsBefore && floorsBefore.burst !== undefined) {
                        burst = Math.max(burst, floorsBefore.burst);
                    }
                    resumeIndex = getBurstStart(defendedStreamInfo, burst);
                } else {
                    resumeIndex = getResumeCycleIndex(defendedStreamInfo, resumeFrom);
                    burst = resumeIndex >= 0 ? getBurstOrdinal(defendedStreamInfo, resumeIndex) : undefined;
                }
                const resume = {
                    resumeIndex, resumeFrom, floor, label, floors: { from: resumeFrom, need: floor, burst }
                };
                logger.debug('Switch resumes for segment ' + resumeFrom + ' (needs from ' + floor + ') at cycle ' + resumeIndex +
                    ', cursor ' + previousCycle + (isResumingAtClock ? ', unless at the playhead clock' : ''));
                _takeSwitchResume(resume);
            }

            // What the outgoing representation queued covers media that a seek of the viewer's clearing the buffer,
            // made before this switch was seen, took out: DodgeHandler drops it rather than release it.
            eventBus.trigger(events.REPRESENTATION_SWITCHED,
                { previousRepresentationId: previousLabel, isAfterClearingSeek: isResumingAtSeekTarget },
                { streamId: parent.getStreamId(), mediaType: parent.getType() }
            );
        }

        if (defendedStreamInfo) {
            logger.debug('Defended stream info set for label ' + label + ', period ' + period + ', adaptation ' + adaptation + ', quality ' + quality);
        } else if (!reportedLabels.has(label)) {
            reportedLabels.add(label);
            if (_shouldBlockUndefended()) {
                logger.error('Dodge strict mode is enabled and no defended stream info for label ' + label + ', blocking requests');
            } else {
                logger.debug('Defended stream info not found for label ' + label + ', period ' + period + ', adaptation ' + adaptation + ', quality ' + quality);
            }
        }

        return !!defendedStreamInfo;
    }

    function getIsDefended() {
        return !!defendedStreamInfo;
    }

    /**
     * The segment or trailing index the last resume was made for, or -Infinity when
     * none stands (before any resume, and after a seek that clears the buffer until its own). A switch made
     * before the cursor has passed its release resumes for it too (updateDefendedStreamInfo),
     * so the switch guard prices such a switch from it (DodgeHandler.shouldHoldSwitch).
     * Read off buffer directives only, so the same in every member of an anonymity set.
     * @returns {number}
     */
    function getSwitchFloor() {
        return switchFloors ? switchFloors.from : -Infinity;
    }

    /**
     * The plan's length at the representation's segment duration: its segments and its trailing buffer
     * directives, each of which the mock buffer credits a segment duration. The long-form buffer target
     * follows it rather than the declared duration, which the members of an anonymity set do not share.
     * NaN for a stream no defense covers and for one generated during playback.
     * @param {Object} representation - The representation playing.
     * @returns {number}
     */
    function getDefendedPlanDurationInSeconds(representation) {
        if (!defendedStreamInfo) {
            return NaN;
        }

        return getPlanIndexCount(defendedStreamInfo) * representation.segmentDuration;
    }

    // Whether a finalized stream still has cycles to request, trailing padding
    // included. A progressive stream answers false: its end is settled by
    // finalizeStream, which isLastSegmentRequested already waits for.
    function hasUnrequestedCycles() {
        return _isPlanFinalized() && _getNextCycleIndex() <= defendedStreamInfo['data'].length - 1;
    }

    // Reads one cycle earlier than _isTrailingCycle: the phase begins as soon
    // as the last content cycle has been requested, because what follows it is
    // padding, and lasts while cycles remain. A switch in the phase does
    // not end it, even where its refetch reaches back to content cycles
    // (_isTrailingResume).
    function getIsTrailing() {
        return hasUnrequestedCycles() &&
            (lastCycleIndex >= defendedStreamInfo['maxNoPad'] || _isTrailingResume());
    }

    setup();

    return {
        initialize,
        reset,
        getInitRequest,
        getNextSegmentRequest,
        getNextSegmentRequestIdempotent,
        getSegmentRequestForTime,
        isLastSegmentRequested,
        repeatSegmentRequest,
        getCurrentIndex,
        getLastSegment,
        getRemainingInitCycles,
        restartInitCycles,
        isDefendedPlanFinished,
        isPastFinishedPlan,
        updateDefendedStreamInfo,
        getIsDefended,
        getIsTrailing,
        getSwitchFloor,
        hasUnrequestedCycles,
        getDefendedPlanDurationInSeconds,
    };
}

export default DodgeDashHandlerOverride;
