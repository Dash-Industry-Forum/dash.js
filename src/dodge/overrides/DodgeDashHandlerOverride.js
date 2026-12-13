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

import DefenseRegistry, {
    getResumeCycleIndex, getIncompleteFloor, getReleasedFloor, getBurstOrdinal, getBurstStart,
    getFirstTrailingIndex, getTrailingReleaseIndex, getPlanIndexCount, getFinalizedPlanIndexCount
} from '../DefenseRegistry.js';
import DashConstants from '../../dash/constants/DashConstants.js';
import DodgeConstants from '../constants/DodgeConstants.js';
import { createStrictModeReader } from '../utils/StrictMode.js';
import { getSeekResumeIndex } from '../utils/SeekResume.js';
import { processUriTemplate } from '../../dash/utils/SegmentsUtils.js';
import FragmentRequest from '../../streaming/vo/FragmentRequest.js';
import {HTTPRequest} from '../../streaming/vo/metrics/HTTPRequest.js';
import Events from '../../core/events/Events.js';
import MediaPlayerEvents from '../../streaming/MediaPlayerEvents.js';

/**
 * Dodge override, replaces DashHandler's request generation logic to use
 * cycles from an extended manifest.
 *
 * Registered via mediaPlayer.extend('DashHandler', DodgeDashHandlerOverride, true).
 */
function DodgeDashHandlerOverride(config) {
    config = config || {};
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
        getStrictMode;

    let defendedStreamInfo,
        lastInitIndex,
        lastCycleIndex,
        lastSegment,
        timelineSegments,
        mediaHasFinished,
        lastResolvedLabel,
        reportedLabels,
        // Resume state: segment index below which segments are already in the buffer; their cycles go out as padding
        // (demoted).
        resumeFloor,
        // For progressive defended streams only: segment to resume at once the batch holding its cycles arrives.
        pendingResume,
        // {from, need, burst} of the last resume, so a switch right after a resume cannot resume earlier.
        switchFloors,
        // The floors a seek of the viewer's that clears the buffer set aside (restartInitCycles), or that a switch first
        // seen while such a seek's resume is pending set aside: where the seek's resume lies past the plan while cycles
        // remain, the plan goes on from where it was, and so do they (getSegmentRequestForTime).
        floorsAtSeek,
        // The requests built since the last resume, the last init and data requests among them (the data request
        // until it is answered), and the init and data cycles to be requested again because the download of that
        // request failed or a seek past the plan aborted it; null when there is none. A resume forgets them.
        builtRequests,
        lastInitRequest,
        lastDataRequest,
        retryInitIndex,
        retryCycleIndex,
        // A switch that replaces the buffer is under way: the next request is at the playhead, not where the outgoing
        // representation's buffer directives had reached, and at the playhead clock's position, not the real
        // playhead's.
        isResumingAtClock,
        // The resume a switch that replaces the buffer would have had from the outgoing representation's cursor, as
        // any other switch has, in place of the playhead clock's, for the plan of the representation switched to last
        // (updateDefendedStreamInfo): a seek that takes the clock's resume over and lies past the plan goes on from
        // there (restartInitCycles).
        replacedSwitchResume,
        // A seek of the viewer's that the stream takes for unbuffered, which clears all of its buffer, is under
        // way: the next request is for where it resumes (its target, or the segment before it, getSeekResumeIndex), not
        // for dash.js's own seek to the end of the stream.
        isResumingAtSeekTarget,
        // After a switch that replaced the buffer, or a seek that cleared it, which take the trailing credit out of the
        // level, the trailing index the resume is for: no trailing index below it is credited again, as a longer member
        // releases no segment below the one it needs. -Infinity otherwise.
        creditFloor;

    function setup() {
        logger = debug.getLogger({ __dashjs_factory_name: 'DodgeDashHandlerOverride' });
        getStrictMode = createStrictModeReader(settings, logger, () => defenseRegistry.getStrictModeAtLoad());
        _resetState();
        // MediaPlayerEvents, not the core Events: dash.js adds the player's events to the core Events instance at
        // run time (MediaPlayer), and the Dodge bundle carries a copy of that module it never adds them to.
        eventBus.on(MediaPlayerEvents.FRAGMENT_LOADING_COMPLETED, _onFragmentLoadingCompleted);
        // Core events, which the core Events module defines itself.
        eventBus.on(Events.BUFFER_REPLACEMENT_STARTED, _onBufferReplacementStarted);
        eventBus.on(Events.SET_FRAGMENTED_TEXT_AFTER_DISABLED, _onFragmentedTextEnabled);
    }

    /**
     * A switch that replaces the buffer (a switch of the audio track, or a
     * quality switch the application forces to replace what is buffered):
     * dash.js clears the buffer and asks for media at the playhead, as after a
     * seek. Resumed where the outgoing representation's buffer directives had
     * reached, the new plan left the stretch from the playhead to there
     * unfetched, and playback stood there for good.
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
        if (dodgeHandler && dodgeHandler.dropQueued) {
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
        const playheadClock = dodgeHandler && dodgeHandler.getPlayheadClock ? dodgeHandler.getPlayheadClock() : null;
        return playheadClock ? playheadClock.getTime(Date.now() / 1000) : NaN;
    }

    // The index of the segment, or of the trailing index past the content, that holds `time`, at the duration the
    // MPD declares: the members of a set share it, while their segments' own durations and lengths differ.
    function _getNominalIndex(representation, time) {
        const duration = representation.fragmentDuration > 0 ? representation.fragmentDuration :
            representation.segmentDuration;
        return Math.floor((time - representation.adaptation.period.start) / duration + 1e-9);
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
        const duration = representation.fragmentDuration > 0 ? representation.fragmentDuration :
            representation.segmentDuration;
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
            if (dodgeHandler && dodgeHandler.recordStall) {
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

    // The data cycle the stream requests next: the one whose download failed, else the one after the last requested.
    function _getNextCycleIndex() {
        return retryCycleIndex !== null ? retryCycleIndex : lastCycleIndex + 1;
    }

    function _resetState() {
        defendedStreamInfo = null;
        lastInitIndex = -1;
        lastCycleIndex = -1;
        lastSegment = null;
        timelineSegments = new WeakMap();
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

    // Every mode other than NONE enforces per-representation defense
    // requirements. The reader guarantees one of the four accepted values, so
    // there is nothing else this can be.
    function _isRepresentationStrict() {
        return getStrictMode() !== DodgeConstants.STRICT_MODE.NONE;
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

    // ************************************************************************
    // REQUEST URL
    // ************************************************************************

    /**
     * Set the request URL, resolving it against the BaseURL the way vanilla
     * DashHandler does, and attach a cache-busting query value.
     *
     * Wire size is normalized later, by applyRequestPadding() in the loader
     * overrides, which extends this same query parameter until the whole
     * request reaches dodge.paddingLengthBase.
     */
    function _setRequestUrlWithCacheBuster(request, destination, representation) {
        const baseURL = baseURLController.resolve(representation.path);
        let url, serviceLocation, queryParams = {};

        if (!baseURL || (destination === baseURL.url) || (!urlUtils.isRelative(destination))) {
            url = destination;
        } else {
            url = baseURL.url;
            serviceLocation = baseURL.serviceLocation;
            // Clone: every request resolved against the same BaseURL would
            // otherwise share one queryParams object, leaving in-flight
            // requests pointing at the newest random value.
            queryParams = baseURL.queryParams ? Object.assign({}, baseURL.queryParams) : {};

            if (destination) {
                url = urlUtils.resolve(destination, url);
            }
        }

        if (urlUtils.isRelative(url)) {
            return false;
        }

        const queryParam = (settings.get().dodge || {}).queryParam || 'padding';
        queryParams[queryParam] = Math.random().toString(36).substring(2, 10);

        request.url = url;
        request.serviceLocation = serviceLocation;
        request.queryParams = queryParams;

        return true;
    }

    // ************************************************************************
    // INIT REQUEST GENERATION
    // ************************************************************************

    function getInitRequest(mediaInfo, representation) {
        if (!representation || !defendedStreamInfo) {
            if (_isRepresentationStrict() && defenseRegistry.hasContent()) {
                return null; // block undefended request
            }
            // No extended manifest loaded, fall back to vanilla DashHandler.
            return _parentGetInitRequest.call(parent, mediaInfo, representation);
        }

        const initIndex = retryInitIndex !== null ? retryInitIndex : lastInitIndex + 1;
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
        const effectiveRep = _resolveCycleRepresentation(representation, cycle);
        if (!effectiveRep) {
            return null;
        }

        const request = _generateInitRequest(mediaInfo, effectiveRep, representation.mediaInfo.type, cycle.range,
            cycle.padding);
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

    function _generateInitRequest(mediaInfo, representation, mediaType, range = null, padding = false) {
        const request = new FragmentRequest();
        const period = representation.adaptation.period;
        const presentationStartTime = period.start;
        const isDynamicManifest = parent.getStreamInfo().manifestInfo.isDynamic;

        // SegmentBase / byte-range: initialization URL is null and resolves
        // from BaseURL at load time.
        const initUrl = representation.initialization;

        request.mediaType = mediaType;
        request.type = HTTPRequest.INIT_SEGMENT_TYPE;
        request.originalRange = representation.range;
        if (range) {
            request.range = range;
            request.partial = true;
        } else {
            request.range = representation.range;
            request.partial = false;
        }
        if (padding) {
            request.padding = true;
        }
        request.availabilityStartTime = timelineConverter.calcAvailabilityStartTimeFromPresentationTime(
            presentationStartTime,
            representation,
            isDynamicManifest
        );
        request.availabilityEndTime = timelineConverter.calcAvailabilityEndTimeFromPresentationTime(
            presentationStartTime + period.duration,
            representation,
            isDynamicManifest
        );
        request.representation = representation;

        if (_setRequestUrlWithCacheBuster(request, initUrl, representation)) {
            if (initUrl) {
                // DashManifestModel substitutes $Bandwidth$ and $RepresentationID$
                // into representation.initialization at parse time, so this pass
                // normally only resolves the $$ escape. It mirrors vanilla
                // DashHandler rather than assuming that, so the two cannot drift.
                request.url = processUriTemplate(
                    request.url, representation.id, undefined, undefined, representation.bandwidth);
            }
            return request;
        }
    }

    // ************************************************************************
    // DATA REQUEST GENERATION
    // ************************************************************************

    /**
     * Resolve the effective representation for a data cycle. When cycle.quality
     * is present, it selects an alternate representation in the same adaptation
     * set to fetch this cycle from. Accepts a string matched against
     * representation.id, or a non-negative integer index into the array
     * returned by adapter.getVoRepresentations(mediaInfo).
     *
     * Returns the current representation when no override is present, the
     * resolved alternate representation when the override is valid, or null
     * when the override cannot be honored. Callers MUST treat null as a stall
     * condition and return null from their own request generation path; they
     * MUST NOT fall back to current representation, as that would silently
     * corrupt the defense shape (wrong wire size, wrong range semantics).
     */
    function _resolveCycleRepresentation(currentRep, cycle) {
        if (!cycle || cycle.quality === undefined || cycle.quality === null) {
            return currentRep;
        }
        const siblings = (adapter && currentRep && currentRep.mediaInfo)
            ? adapter.getVoRepresentations(currentRep.mediaInfo)
            : null;
        if (!siblings || siblings.length === 0) {
            logger.error('Cycle quality override: "' + cycle.quality + '" cannot be honored, no sibling representations available');
            return null;
        }
        let altRep = null;
        if (typeof cycle.quality === 'number') {
            if (cycle.quality >= 0 && cycle.quality < siblings.length) {
                altRep = siblings[cycle.quality];
            }
        } else if (typeof cycle.quality === 'string') {
            for (let i = 0; i < siblings.length; i++) {
                if (siblings[i] && siblings[i].id === cycle.quality) {
                    altRep = siblings[i];
                    break;
                }
            }
        }
        if (!altRep) {
            logger.error('Cycle quality override: "' + cycle.quality + '" did not resolve to a sibling representation');
            return null;
        }
        return altRep;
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
     * needs nothing but trailing indices (DefenseRegistry._computeReleasesWithTrailing):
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

    /** Every cycle of a finalized stream has been requested: the stream is done. */
    function _allCyclesRequested() {
        return !!defendedStreamInfo && !defendedStreamInfo['progressive'] &&
            _getNextCycleIndex() > defendedStreamInfo['data'].length - 1;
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
        if (dodgeHandler && dodgeHandler.recordStall) {
            dodgeHandler.recordStall(parent.getStreamId(), parent.getType(),
                'cycle ' + position + ' asks for segment index ' + index +
                ' of representation ' + (representation ? representation.id : '(unknown)') +
                ', which the presentation does not contain');
        }
    }

    /**
     * Resolve a segment by its index.
     *
     * SegmentsController routes SegmentTimeline to a getter that takes no index
     * at all: TimelineSegmentsGetter.getSegmentByIndex() reads the fourth
     * argument (`lastSegment`) and returns the segment after it, falling back to
     * the segment at time 0 when there is none. An index-based call therefore
     * yields segment 0 for every cycle. Cycles address arbitrary indices and
     * padding cycles repeat them, so a forward cursor is not a substitute.
     *
     * Step that cursor instead, which keeps the walk free of any assumption
     * about <S> parsing, and memoize what it returns. `<S>` entries carry
     * per-entry @d, so there is no arithmetic that converts an index to a;
     * time only the getter's own iteration knows the mapping.
     */
    function _getSegmentByIndex(representation, index) {
        if (!representation || representation.segmentInfoType !== DashConstants.SEGMENT_TIMELINE) {
            // NaN, not -1, is how vanilla DashHandler says "not a partial segment
            // request". TemplateSegmentsGetter keeps any subNumber below
            // SegmentTemplate@k as given, so -1 selects partial segment -1: a
            // negative presentation time and a literal -1 in $SubNumber$.
            return segmentsController.getSegmentByIndex(representation, index, NaN);
        }

        // Keyed on the representation object rather than its ID: a multi-period
        // MPD can reuse an ID across periods with different timelines. Extended
        // manifests reject dynamic MPDs, so a resolved timeline never changes
        // underneath the cache.
        let segments = timelineSegments.get(representation);
        if (!segments) {
            segments = [];
            timelineSegments.set(representation, segments);
        }

        while (!segments[index]) {
            // Arguments two and three are ignored for SegmentTimeline; the
            // getter reads only the cursor.
            const next = segmentsController.getSegmentByIndex(
                representation, NaN, NaN, segments[segments.length - 1] || null);
            if (!next) {
                return null; // past the end of the timeline
            }
            segments[next.index] = next;
        }

        // The getter writes representation.segmentDuration on every match, so
        // a cache hit would otherwise leave it reading whichever segment
        // was resolved last. DodgeBufferControllerOverride does mock buffer
        // arithmetic with that value and the trailing-seek guard compares
        // against it, and timeline segment durations are not uniform.
        representation.segmentDuration = segments[index].duration;

        return segments[index];
    }

    function _getRequestForSegment(mediaInfo, segment, range = null, padding = false, homeRepresentation = null) {
        if (segment === null || segment === undefined) {
            return null;
        }

        const request = new FragmentRequest();
        const representation = segment.representation;
        const bandwidth = representation.bandwidth;
        // SegmentBase / byte-range leaves segment.media null, because all
        // segments share a single file URL resolved from BaseURL.
        // The time-based getters already expanded the template, but this mirrors
        // the second pass vanilla DashHandler still makes, and it is what expands
        // a SegmentList @media: ListSegmentsGetter overwrites segment.media with
        // the raw SegmentURL@media after getIndexBasedSegment() has run.
        const url = processUriTemplate(
            segment.media,
            representation.id,
            segment.replacementNumber,
            segment.replacementSubNumber,
            bandwidth,
            segment.replacementTime
        );

        request.mediaType = parent.getType();
        request.bandwidth = representation.bandwidth;
        request.type = HTTPRequest.MEDIA_SEGMENT_TYPE;
        request.originalRange = segment.mediaRange;
        if (range) {
            request.range = range;
            request.partial = true;
        } else {
            request.range = segment.mediaRange;
            request.partial = false;
        }
        if (padding) {
            request.padding = true;
        }
        request.startTime = segment.presentationStartTime;
        request.mediaStartTime = segment.mediaStartTime;
        request.duration = segment.duration;
        request.timescale = representation.timescale;
        request.availabilityStartTime = segment.availabilityStartTime;
        request.availabilityEndTime = segment.availabilityEndTime;
        request.availabilityTimeComplete = representation.availabilityTimeComplete;
        request.wallStartTime = segment.wallStartTime;
        request.index = segment.index;
        request.adaptationIndex = representation.adaptation.index;
        request.representation = representation;
        if (homeRepresentation) {
            request.homeRepresentationId = homeRepresentation.id;
            request.homeRepresentation = homeRepresentation;
        }

        if (_setRequestUrlWithCacheBuster(request, url, representation)) {
            return request;
        }
    }

    function getSegmentRequestForTime(mediaInfo, representation, time) {
        if (!representation || !representation.segmentInfoType || !defendedStreamInfo) {
            if (_isRepresentationStrict() && defenseRegistry.hasContent()) {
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
            // A switch that replaces the buffer resumes at the clock, a seek of the viewer's before it included. No seek
            // takes this resume over from here, whether it finds a cycle or not (a clock outside the plan), so the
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
            // passed, is requested again first, as a failed one is: without it its segment went in short of that
            // piece, or its buffer directive never came.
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
        // set's, declared at the set's length, a timeline of the memer's own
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
    // trailing index (DefenseRegistry), which the resume reads as a segment.
    function _resumeFor(index, mediaInfo, representation) {
        let floor = index;
        let need = floor;
        if (switchFloors && floor < switchFloors.from) {
            floor = switchFloors.from;
            need = Math.max(switchFloors.need, floor);
        }
        // Start of the burst group that resumes `floor` (prefetchBursts bursts
        // back for prefetch defended streams; see DefenseRegistry).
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
            if (_isRepresentationStrict() && defenseRegistry.hasContent()) {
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
        // a failure; _resolveCycleRepresentation just returns currentRep.
        const effectiveRep = _resolveCycleRepresentation(representation, cycle);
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
            : _getSegmentByIndex(effectiveRep, cycle.index);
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

        const request = _getRequestForSegment(mediaInfo, segment, cycle.range, cycle.padding || isDemoted, homeRep);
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
        // What a trailing buffer directive releases, which the buffer controller credits once
        // (END-7): a switch can request it again.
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
            if (_isRepresentationStrict() && defenseRegistry.hasContent()) {
                return null;
            }
            // Fall back to vanilla DashHandler.
            return _parentGetNextSegmentRequestIdempotent.call(parent, mediaInfo, representation);
        }

        return null;
    }

    function isLastSegmentRequested(representation, bufferingTime) {
        if (!defendedStreamInfo) {
            if (_isRepresentationStrict() && defenseRegistry.hasContent()) {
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
            if (_isRepresentationStrict() && defenseRegistry.hasContent()) {
                return null; // block undefended request
            }
            return _parentRepeatSegmentRequest.call(parent, mediaInfo, representation);
        }
        if (!lastSegment) {
            return null;
        }
        return getSegmentRequestForTime(mediaInfo, representation, lastSegment.presentationStartTime);
    }

    // ************************************************************************
    // GETTERS AND SETTERS
    // ************************************************************************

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
     * caller names. ScheduleController uses this to choose the init path over
     * the media path, and it asks before StreamProcessor has called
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

        return defendedStreamInfo['init'].length - (retryInitIndex !== null ? retryInitIndex : lastInitIndex + 1);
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
     *          was taken for dash.js's seek to the end of the stream.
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
        // - The floors of the last resume are set aside, as the seek resumes with none (_resumeFor). They come back
        //   only past the plan while cycles remain, where the plan goes on from where it was (getSegmentRequestForTime).
        // - A switch that replaced the buffer and has not resumed yet gives its resume up to the seek. The buffer
        //   controller counts the level from where a seek resumes (getSeekResumeIndex): resumed at the clock's segment
        //   instead, the clock waited for the end of an append each member times. The switch's cursor is applied
        //   first, since the switch had set the cursor back to the start of the plan: past the plan while cycles
        //   remain the seek has no resume of its own, and the plan would go out again from its first cycle.
        if (isClearingSeek) {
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
            _dropQueuedBeforeResume(representation, seekTimeInSeconds);
        }

        lastInitIndex = -1;
        lastInitRequest = null;
        retryInitIndex = null;
        return defendedStreamInfo['init'].length;
    }

    /**
     * At a seek that clears the buffer, what the media type had assembled and not yet released, or collected in pieces,
     * covers media the clear takes out: released at the next buffer directive, it went in after the clear, and
     * InsufficientBufferRule's warm-up after the seek counted it, in a member that had a segment waiting at the moment
     * of the seek, which that moment decides. The plan fetches again what it needs from where the seek resumes, so
     * DodgeHandler drops it.
     * @param {Object} representation
     * @param {number} seekTimeInSeconds
     * @private
     */
    function _dropQueuedBeforeResume(representation, seekTimeInSeconds) {
        const dodgeHandler = context._dodgeHandler;
        if (!dodgeHandler || !dodgeHandler.dropQueued ||
                (representation && _isPastPlan(representation, _getSeekResumeTime(representation, seekTimeInSeconds)))) {
            return;
        }
        dodgeHandler.dropQueued(parent.getStreamId(), parent.getType());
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
                // Where to resume is read off the buffer directives (getReleasedFloor).
                // Quality switch path: compute where the NEW representation's plan resumes
                let floor = previousSegment ? previousSegment.index : Infinity; // no request to bound it
                let resumeFrom = previousSegment ? floor : -Infinity;
                let resumeIndex;
                if (previousStream && previousCycle >= 0) {
                    const dodgeHandler = context._dodgeHandler;
                    const lastCompletedCycle = dodgeHandler && dodgeHandler.getLastCompletedCycle ?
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
                const queueHandler = context._dodgeHandler;
                const lowestQueued = queueHandler && queueHandler.getLowestQueuedIndex ?
                    queueHandler.getLowestQueuedIndex(parent.getStreamId(), parent.getType()) : Infinity;
                floor = Math.max(resumeFrom, Math.min(floor, lowestQueued));
                let burst;
                // In the trailing padding a switch resumes for a trailing index as
                // a longer member's resumes for a segment (getReleasedFloor). Past
                // the last buffer directive nothing is left to resume for: resume
                // by burst count instead.
                if (previousStream && getResumeCycleIndex(previousStream, resumeFrom) < 0) {
                    // Every segment and trailing index was released. Resume by burst count.
                    burst = getBurstOrdinal(previousStream, previousCycle) - (defendedStreamInfo['prefetchBursts'] || 0);
                    if (floorsBefore && floorsBefore.burst !== undefined) {
                        burst = Math.max(burst, floorsBefore.burst);
                    }
                    resumeIndex = getBurstStart(defendedStreamInfo, burst);
                } else {
                    resumeIndex = getResumeCycleIndex(defendedStreamInfo, resumeFrom);
                    burst = resumeIndex >= 0 ? getBurstOrdinal(defendedStreamInfo, resumeIndex) : undefined;
                }
                const resume = { resumeIndex, resumeFrom, floor, label, floors: { from: resumeFrom, need: floor, burst } };
                logger.debug('Switch resumes for segment ' + resumeFrom + ' (needs from ' + floor + ') at cycle ' + resumeIndex +
                    ', cursor ' + previousCycle + (isResumingAtClock ? ', unless at the playhead clock' : ''));
                if (isResumingAtClock && !isResumingAtSeekTarget) {
                    // A switch that replaces the buffer resumes at the playhead (_onBufferReplacementStarted), at the
                    // playhead clock's position (getSegmentRequestForTime), and so does a second switch before that
                    // resume, which keeps the first one's resume for its own plan.
                    replacedSwitchResume = resume;
                } else if (isResumingAtSeekTarget) {
                    // A seek that cleared the buffer and has yet to resume (restartInitCycles) resumes from its target,
                    // not from where this cursor, from before the seek, stood: as floors, the cursor's held the seek's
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
            
            // What the outgoing representation queued covers media that a seek of the viewer's clearing the buffer,
            // made before this switch was seen, took out: DodgeHandler drops it rather than release it (SW-13).
            eventBus.trigger(events.REPRESENTATION_SWITCHED,
                { previousRepresentationId: previousLabel, isAfterClearingSeek: isResumingAtSeekTarget },
                { streamId: parent.getStreamId(), mediaType: parent.getType() }
            );
        }

        if (defendedStreamInfo) {
            logger.debug('Defended stream info set for label ' + label + ', period ' + period + ', adaptation ' + adaptation + ', quality ' + quality);
        } else if (!reportedLabels.has(label)) {
            reportedLabels.add(label);
            if (_isRepresentationStrict() && defenseRegistry.hasContent()) {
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
     * follows it rather than the declared duration, which the members of an anonymity set do not share
     * (POL-8). NaN for a stream no defense covers and for one generated during playback.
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
        return !!defendedStreamInfo && !defendedStreamInfo['progressive'] &&
            _getNextCycleIndex() <= defendedStreamInfo['data'].length - 1;
    }

    // Reads one cycle earlier than _isTrailingCycle: the phase begins as soon
    // as the last content cycle has been requested, because what follows it is
    // padding. The progressive guard is the same. A switch in the phase does
    // not end it, even where its refetch reaches back to content cycles
    // (_isTrailingResume).
    function getIsTrailing() {
        return !!(defendedStreamInfo && !defendedStreamInfo['progressive'] &&
            (lastCycleIndex >= defendedStreamInfo['maxNoPad'] || _isTrailingResume()) &&
            _getNextCycleIndex() <= defendedStreamInfo['data'].length - 1);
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
