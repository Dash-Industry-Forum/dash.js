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
import FragmentRequest from '../streaming/vo/FragmentRequest.js';
import {HTTPRequest} from '../streaming/vo/metrics/HTTPRequest.js';
import FactoryMaker from '../core/FactoryMaker.js';
import MediaPlayerEvents from '../streaming/MediaPlayerEvents.js';
import DashConstants from './constants/DashConstants.js';
import {processUriTemplate} from './utils/SegmentsUtils.js';


const DEFAULT_ADJUST_SEEK_TIME_THRESHOLD = 0.5;
const SEGMENT_START_TIME_DELTA = 0.001;

function DashHandler(config) {

    config = config || {};

    const eventBus = config.eventBus;
    const debug = config.debug;
    const urlUtils = config.urlUtils;
    const type = config.type;
    const streamInfo = config.streamInfo;
    const segmentsController = config.segmentsController;
    const timelineConverter = config.timelineConverter;
    const baseURLController = config.baseURLController;

    let instance,
        logger,
        lastSegment,
        isDynamicManifest,
        mediaHasFinished;

    function setup() {
        logger = debug.getLogger(instance);
        resetInitialSettings();

        eventBus.on(MediaPlayerEvents.DYNAMIC_TO_STATIC, _onDynamicToStatic, instance);
    }

    function initialize(isDynamic) {
        isDynamicManifest = isDynamic;
        mediaHasFinished = false;
        segmentsController.initialize(isDynamic);
    }

    function getStreamId() {
        return streamInfo.id;
    }

    function getType() {
        return type;
    }

    function getStreamInfo() {
        return streamInfo;
    }

    function resetInitialSettings() {
        lastSegment = null;
    }

    function reset() {
        resetInitialSettings();
        eventBus.off(MediaPlayerEvents.DYNAMIC_TO_STATIC, _onDynamicToStatic, instance);
    }

    function _setRequestUrl(request, destination, representation) {
        const baseURL = baseURLController.resolve(representation.path);
        let url,
            serviceLocation,
            queryParams = {};

        if (!baseURL || (destination === baseURL.url) || (!urlUtils.isRelative(destination))) {
            url = destination;
        } else {
            url = baseURL.url;
            serviceLocation = baseURL.serviceLocation;
            queryParams = baseURL.queryParams;

            if (destination) {
                url = urlUtils.resolve(destination, url);
            }
        }

        if (urlUtils.isRelative(url)) {
            return false;
        }

        request.url = url;
        request.serviceLocation = serviceLocation;
        request.queryParams = queryParams;

        return true;
    }

    function getInitRequest(mediaInfo, representation) {
        if (!representation) {
            return null;
        }
        return _generateInitRequest(mediaInfo, representation, getType());
    }

    function _generateInitRequest(mediaInfo, representation, mediaType) {
        const request = new FragmentRequest();
        const period = representation.adaptation.period;
        const presentationStartTime = period.start;

        request.mediaType = mediaType;
        request.type = HTTPRequest.INIT_SEGMENT_TYPE;
        request.range = representation.range;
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

        if (_setRequestUrl(request, representation.initialization, representation)) {
            request.url = processUriTemplate(
                request.url,
                representation.id,
                undefined,
                undefined,
                representation.bandwidth
            );
            return request;
        }
    }

    function isLastSegmentRequested(representation, bufferingTime) {
        if (!representation || !lastSegment) {
            return false;
        }

        // SegmentBase and BaseURL: without a segment list (not loaded yet or failed) the last segment can not have
        // been requested
        if (!representation.hasSegments() && !representation.segments) {
            return false;
        }

        // Either transition from dynamic to static was done or no next static segment found
        if (mediaHasFinished) {
            return true;
        }

        // Period is endless
        if (!isFinite(representation.adaptation.period.duration)) {
            return false;
        }

        // we are replacing existing stuff in the buffer for instance after a track switch
        if (lastSegment.presentationStartTime + lastSegment.duration > bufferingTime) {
            return false;
        }

        // Additional segment references may be added to the last period.
        // Additional periods may be added to the end of the MPD.
        // Segment references SHALL NOT be added to any period other than the last period.
        // An MPD update MAY combine adding segment references to the last period with adding of new periods.
        // An MPD update that adds content MAY be combined with an MPD update that removes content.
        // The index of the last requested segment is higher than the number of available segments.
        // For SegmentTimeline and SegmentTemplate the index does not include the startNumber.
        // For SegmentList the index includes the startnumber which is why the numberOfSegments includes this as well
        if (representation.mediaFinishedInformation &&
            !isNaN(representation.mediaFinishedInformation.numberOfSegments) &&
            !isNaN(lastSegment.index) &&
            lastSegment.index >= (representation.mediaFinishedInformation.numberOfSegments - 1)) {
            // For static manifests and Template addressing we can compare the index against the number of available
            // segments
            if (!isDynamicManifest || representation.segmentInfoType === DashConstants.SEGMENT_TEMPLATE) {
                return true;
            }
            // For SegmentList we need to check if the next period is signaled
            else if (isDynamicManifest &&
                representation.segmentInfoType === DashConstants.SEGMENT_LIST &&
                representation.adaptation.period.nextPeriodId) {
                return true
            }
        }

        // For dynamic SegmentTimeline manifests we need to check if the next period is already signaled and the
        // segment we fetched before is the last one that is signaled.
        // We can not simply use the index, as numberOfSegments might have decreased after an MPD update
        return !!(isDynamicManifest &&
            representation.adaptation.period.nextPeriodId &&
            representation.segmentInfoType === DashConstants.SEGMENT_TIMELINE &&
            representation.mediaFinishedInformation &&
            !isNaN(representation.mediaFinishedInformation.mediaTimeOfLastSignaledSegment) &&
            lastSegment &&
            !isNaN(lastSegment.mediaStartTime) &&
            !isNaN(lastSegment.duration) &&
            lastSegment.mediaStartTime + lastSegment.duration >=
            (representation.mediaFinishedInformation.mediaTimeOfLastSignaledSegment - 0.05));
    }


    function getSegmentRequestForTime(mediaInfo, representation, time) {
        let request = null;

        if (!representation || !representation.segmentInfoType) {
            return request;
        }

        const segment = segmentsController.getSegmentByTime(representation, time);
        if (segment) {
            lastSegment = segment;
            logger.debug('Index for time ' + time + ' is ' + segment.index);
            request = _getRequestForSegment(mediaInfo, segment);
        }

        return request;
    }

    function _getRequestForSegment(mediaInfo, segment) {
        if (segment === null || segment === undefined) {
            return null;
        }

        const request = new FragmentRequest();
        const representation = segment.representation;
        const bandwidth = representation.bandwidth;
        const url = processUriTemplate(
            segment.media,
            representation.id,
            segment.replacementNumber,
            segment.replacementSubNumber,
            bandwidth,
            segment.replacementTime
        );

        request.adaptationIndex = representation.adaptation.index;
        request.availabilityEndTime = segment.availabilityEndTime;
        request.availabilityStartTime = segment.availabilityStartTime;
        request.availabilityTimeComplete = representation.availabilityTimeComplete;
        request.bandwidth = representation.bandwidth;
        request.duration = segment.duration;
        request.index = segment.index;
        request.isPartialSegmentRequest = segment.isPartialSegment;
        request.mediaStartTime = segment.mediaStartTime;
        request.mediaType = getType();
        request.presentationStartTime = segment.presentationStartTime;
        request.range = segment.mediaRange;
        request.representation = representation;
        request.startTime = segment.presentationStartTime;
        request.timescale = representation.timescale;
        request.type = HTTPRequest.MEDIA_SEGMENT_TYPE;
        request.wallStartTime = segment.wallStartTime;

        if (_setRequestUrl(request, url, representation)) {
            return request;
        }
    }

    /**
     * This function returns the next segment request without modifying any internal variables. Any class
     * (e.g CMCD Model) that needs information about the upcoming request should use this method.
     * @param {object} mediaInfo
     * @param {object} representation
     * @return {FragmentRequest|null}
     */
    function getNextSegmentRequestIdempotent(mediaInfo, representation) {
        let request = null;
        let { indexToRequest, subNumberOfPartialSegmentToRequest } = _getIndicesToRequest(lastSegment);
        const segment = segmentsController.getSegmentByIndex(
            representation,
            indexToRequest,
            subNumberOfPartialSegmentToRequest,
            lastSegment
        );
        if (!segment) {
            return null;
        }
        request = _getRequestForSegment(mediaInfo, segment);

        return request;
    }

    /**
     * Main function to get the next segment request.
     * @param {object} mediaInfo
     * @param {object} representation
     * @return {FragmentRequest|null}
     */
    function getNextSegmentRequest(mediaInfo, representation) {
        if (!representation || !representation.segmentInfoType) {
            return null;
        }

        if (_hasMediaFinished(representation)) {
            mediaHasFinished = true;
            return null;
        }

        let { indexToRequest, subNumberOfPartialSegmentToRequest } = _getIndicesToRequest(lastSegment);
        return _getRequest(mediaInfo, representation, indexToRequest, subNumberOfPartialSegmentToRequest);
    }

    function _hasMediaFinished(representation) {
        return representation && lastSegment && representation.endNumber && lastSegment.replacementNumber &&
            lastSegment.replacementNumber >= representation.endNumber
    }

    function _getIndicesToRequest(lastSegment) {
        // Default values if no last segment
        if (!lastSegment) {
            return { indexToRequest: 0, subNumberOfPartialSegmentToRequest: NaN };
        }

        // Handle partial segments
        const isPartial = lastSegment.isPartialSegment;
        const hasValidSubNumber = !isNaN(lastSegment.replacementSubNumber);
        const hasValidPartialCount = !isNaN(lastSegment.totalNumberOfPartialSegments);

        if (isPartial && hasValidSubNumber && hasValidPartialCount) {
            const nextSubNumber = lastSegment.replacementSubNumber + 1;
            if (nextSubNumber < lastSegment.totalNumberOfPartialSegments) {
                return {
                    indexToRequest: lastSegment.index,
                    subNumberOfPartialSegmentToRequest: nextSubNumber
                };
            } else {
                return {
                    indexToRequest: lastSegment.index + 1,
                    subNumberOfPartialSegmentToRequest: 0
                };
            }
        }

        // Default: next segment index
        return {
            indexToRequest: lastSegment.index + 1,
            subNumberOfPartialSegmentToRequest: NaN
        };
    }

    /**
     * Returns the time for which getSegmentRequestForTime() finds the segment of the given request again.
     * @param {FragmentRequest} request
     * @return {number}
     */
    function getTimeToRepeatRequest(request) {
        // The lookup for SegmentBase tolerates half a segment in both directions. The start would return the previous
        // segment.
        if (request.representation.segments) {
            return request.startTime + request.duration / 2;
        }

        // Use the start, as the new Representation can have shorter segments. The delta gets around rounding issues.
        return request.startTime + SEGMENT_START_TIME_DELTA;
    }

    /**
     * Requests the last segment again, for instance in a different quality after its download was abandoned.
     * @param {object} mediaInfo
     * @param {object} representation
     * @return {FragmentRequest|null}
     */
    function repeatSegmentRequest(mediaInfo, representation) {
        if (!representation || !representation.segmentInfoType) {
            return null;
        }

        // For SegmentTimeline the lookup by index returns the segment that follows the last one. Use the time instead,
        // otherwise we skip a segment and leave a gap in the buffer. Look up the start of the last segment, as the new
        // Representation can have shorter segments. The delta gets around rounding issues.
        if (lastSegment && representation.segmentInfoType === DashConstants.SEGMENT_TIMELINE) {
            const request = getSegmentRequestForTime(
                mediaInfo, representation, lastSegment.presentationStartTime + SEGMENT_START_TIME_DELTA
            );
            if (request) {
                return request;
            }
        }

        const indexToRequest = lastSegment ? lastSegment.index : 0;
        const subNumberOfPartialSegmentToRequest = (lastSegment && lastSegment.isPartialSegment &&
            !isNaN(lastSegment.replacementSubNumber))
            ? lastSegment.replacementSubNumber
            : NaN;

        return _getRequest(mediaInfo, representation, indexToRequest, subNumberOfPartialSegmentToRequest);
    }

    function _getRequest(mediaInfo, representation, indexToRequest, subNumberOfPartialSegmentToRequest) {
        let request = null;
        const segment = segmentsController.getSegmentByIndex(
            representation,
            indexToRequest,
            subNumberOfPartialSegmentToRequest,
            lastSegment
        );

        // No segment found
        if (!segment) {
            // Dynamic manifest there might be something available in the next iteration
            if (isDynamicManifest && !mediaHasFinished) {
                logger.debug(getType() + ' No segment found at index: ' + indexToRequest + '. Wait for next loop');
                return null;
            } else {
                mediaHasFinished = true;
            }
        } else {
            request = _getRequestForSegment(mediaInfo, segment);
            lastSegment = segment;
        }

        return request;
    }

    /**
     * This function returns a time larger than the current time for which we can generate a request.<br>
     * This is useful in scenarios in which the user seeks into a gap in a dynamic Timeline manifest. We will not find
     * a valid request then and need to adjust the seektime.
     * @param {number} time
     * @param {object} mediaInfo
     * @param {object} representation
     * @param {number} targetThreshold
     * @return {number}
     */
    function getValidTimeAheadOfTargetTime(time, mediaInfo, representation, targetThreshold) {
        try {

            if (isNaN(time) || !mediaInfo || !representation) {
                return NaN;
            }

            if (time < 0) {
                time = 0;
            }

            if (isNaN(targetThreshold)) {
                targetThreshold = DEFAULT_ADJUST_SEEK_TIME_THRESHOLD;
            }

            if (getSegmentRequestForTime(mediaInfo, representation, time)) {
                return time;
            }

            if (representation.adaptation.period.start + representation.adaptation.period.duration < time) {
                return NaN;
            }

            // If we have a duration look until the end of the duration, otherwise maximum 30 seconds
            const end = isFinite(representation.adaptation.period.duration)
                ? representation.adaptation.period.start + representation.adaptation.period.duration
                : time + 30;
            let currentUpperTime = Math.min(time + targetThreshold, end);
            let adjustedTime = NaN;
            let targetRequest = null;

            while (currentUpperTime <= end) {
                let upperRequest = null;

                if (currentUpperTime <= end) {
                    upperRequest = getSegmentRequestForTime(mediaInfo, representation, currentUpperTime);
                }

                if (upperRequest) {
                    adjustedTime = currentUpperTime;
                    targetRequest = upperRequest;
                    break;
                }

                currentUpperTime += targetThreshold;
            }

            if (targetRequest) {
                const requestEndTime = targetRequest.startTime + targetRequest.duration;

                // Keep the original start time in case it is covered by a segment
                if (time > targetRequest.startTime && requestEndTime - time > targetThreshold) {
                    return time;
                }

                if (!isNaN(targetRequest.startTime) && time < targetRequest.startTime &&
                    adjustedTime > targetRequest.startTime) {
                    // Apply delta to segment start time to get around rounding issues
                    return targetRequest.startTime + SEGMENT_START_TIME_DELTA;
                }

                return Math.min(requestEndTime - targetThreshold, adjustedTime);
            }

            return adjustedTime;


        } catch (e) {
            return NaN;
        }
    }

    function getCurrentIndex() {
        return lastSegment ? lastSegment.index : -1;
    }

    function getLastSegment() {
        return lastSegment;
    }

    function _onDynamicToStatic() {
        logger.debug('Dynamic stream complete');
        mediaHasFinished = true;
    }

    instance = {
        getCurrentIndex,
        getInitRequest,
        getLastSegment,
        getNextSegmentRequest,
        getNextSegmentRequestIdempotent,
        getSegmentRequestForTime,
        getStreamId,
        getStreamInfo,
        getTimeToRepeatRequest,
        getType,
        getValidTimeAheadOfTargetTime,
        initialize,
        isLastSegmentRequested,
        repeatSegmentRequest,
        reset,
    };

    setup();

    return instance;
}

DashHandler.__dashjs_factory_name = 'DashHandler';
export default FactoryMaker.getClassFactory(DashHandler);
