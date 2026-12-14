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

import DashConstants from '../../dash/constants/DashConstants.js';
import { processUriTemplate } from '../../dash/utils/SegmentsUtils.js';
import FragmentRequest from '../../streaming/vo/FragmentRequest.js';
import { HTTPRequest } from '../../streaming/vo/metrics/HTTPRequest.js';

/**
 * The FragmentRequests a defended stream's cycles go out as, for DodgeDashHandlerOverride: built as dash.js's
 * DashHandler builds its own (_setRequestUrl, _generateInitRequest, _getRequestForSegment), with a cycle's range in
 * place of the segment's, a cache-busting query value the request padding extends, and a cycle's `quality` resolved to
 * a sibling representation.
 *
 * @param {Object} deps
 * @param {Object} deps.parent - The DashHandler.
 * @param {Object} deps.settings
 * @param {Object} deps.adapter
 * @param {Object} deps.baseURLController
 * @param {Object} deps.urlUtils
 * @param {Object} deps.timelineConverter
 * @param {Object} deps.segmentsController
 * @param {Object} deps.logger
 * @returns {Object}
 */
export function createCycleRequestBuilder(deps) {
    const {
        parent,
        settings,
        adapter,
        baseURLController,
        urlUtils,
        timelineConverter,
        segmentsController,
        logger
    } = deps;

    // representation -> the timeline's segments resolved so far, by index (getSegmentByIndex).
    let timelineSegments = new WeakMap();

    function reset() {
        timelineSegments = new WeakMap();
    }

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

    function generateInitRequest(mediaInfo, representation, mediaType, range = null, padding = false) {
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
    function resolveCycleRepresentation(currentRep, cycle) {
        if (cycle.quality === undefined || cycle.quality === null) {
            return currentRep;
        }
        const siblings = adapter.getVoRepresentations(currentRep.mediaInfo);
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
     * per-entry @d, so there is no arithmetic that converts an index to a
     * time; only the getter's own iteration knows the mapping.
     */
    function getSegmentByIndex(representation, index) {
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

    function getRequestForSegment(mediaInfo, segment, range = null, padding = false, homeRepresentation = null) {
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

    return {
        generateInitRequest,
        getRequestForSegment,
        getSegmentByIndex,
        reset,
        resolveCycleRepresentation
    };
}
