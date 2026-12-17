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
import FactoryMaker from '../../core/FactoryMaker.js';
import Debug from '../../core/Debug.js';
import { HTTPRequest } from '../vo/metrics/HTTPRequest.js';
import { DEFAULT_C2PA_MEDIA_TYPES, SEGMENT_KIND_INIT, SEGMENT_KIND_MEDIA } from './C2paOptions.js';

// The trackKey identifies the representation a segment belongs to. It is built from the
// period id, media type and representation id of the FragmentRequest, which DashHandler
// sets on both init and media requests. That works for any URL layout, including
// "$RepresentationID$/$Number$.m4s" where every init is named "init.mp4".
//
// When a request carries no representation, the trackKey falls back to the segment URL
// filename. The file extension, the trailing segment number and the leading role prefix
// (init-/chunk-) are stripped so an init segment and its media segments of the same
// representation map to the same trackKey across common packager namings:
//   "init-stream3.m4s"             -> trackKey "stream3",            segmentNumber NaN
//   "chunk-stream3-00289.m4s"      -> trackKey "stream3",            segmentNumber 289
//   "wdr-video=4045695.dash"       -> trackKey "wdr-video=4045695",  segmentNumber NaN
//   "wdr-video=4045695-31200.dash" -> trackKey "wdr-video=4045695",  segmentNumber 31200
// The URL-derived segment number is only per-representation metadata; the authoritative
// sequence number used for provenance checks comes from the validated C2PA segment.
const SEGMENT_EXTENSION_PATTERN = /\.(?:m4s|mp4|m4v|m4a|cmfv|cmfa|cmft|cmf|dash|fmp4|ts)$/i;
const TRAILING_SEGMENT_NUMBER_PATTERN = /-(\d+)$/;
const SEGMENT_ROLE_PREFIX_PATTERN = /^(?:init|chunk)-/;

/**
 * @typedef {Object} SegmentInput
 * @property {('init'|'media')} kind Whether the chunk is an initialization or a media segment.
 * @property {('video'|'audio')} mediaType Media type of the chunk.
 * @property {Uint8Array} bytes A private copy of the segment bytes, safe to read asynchronously.
 * @property {number} segmentNumber Globally-monotonic segment number from the URL, NaN when absent (init).
 * @property {string} trackKey Stable per-representation key (period, media type and representation id).
 */

/**
 * @module C2paScanner
 * @description Thin adapter over the dash.js 5.x public response pipeline. It registers a
 * response interceptor that observes fetched init and media segments, copies their bytes
 * (mandatory: dash.js transfers the original ArrayBuffer to MSE once the handler resolves),
 * normalizes each chunk into a {@link SegmentInput} and forwards it to the injected segment
 * handler. The response is always returned unmodified and the handler is never awaited, so
 * scanning can never alter or block the fetch to MSE path.
 * @param {Object} config
 * @param {Object} config.customParametersModel Exposes addResponseInterceptor / removeResponseInterceptor.
 * @param {function(SegmentInput):*} [config.segmentHandler] Consumer of the normalized chunk.
 * @param {Array.<string>} [config.mediaTypes] Media types to scan; defaults to video and audio.
 * @param {function(): Array.<string>} [config.getMediaTypes] Returns the media types to scan,
 * read on every response so a settings change applies right away. Takes precedence over
 * `config.mediaTypes`.
 * @param {function(string)} [config.onMediaTypeResumed] Called with a media type that is scanned
 * again after it was left out, before its first segment is handled. Its skipped segments were
 * never seen, so their absence must not read as a gap.
 */
function C2paScanner(config) {
    config = config || {};
    const context = this.context;
    const customParametersModel = config.customParametersModel;
    const segmentHandler = config.segmentHandler;
    const staticMediaTypes = Array.isArray(config.mediaTypes) ? config.mediaTypes : DEFAULT_C2PA_MEDIA_TYPES.slice();
    const getMediaTypes = typeof config.getMediaTypes === 'function' ? config.getMediaTypes : () => staticMediaTypes;
    const onMediaTypeResumed = config.onMediaTypeResumed;

    let instance,
        logger,
        interceptor,
        registered,
        leftOutMediaTypes;

    function setup() {
        logger = Debug(context).getInstance().getLogger(instance);
        registered = false;
        interceptor = _interceptResponse;
        leftOutMediaTypes = {};
    }

    /**
     * Registers the response interceptor through the dash.js 5.x public API.
     * Idempotent: a second call while already registered is a no-op.
     */
    function registerInterceptor() {
        if (registered || !customParametersModel) {
            return;
        }
        customParametersModel.addResponseInterceptor(interceptor);
        registered = true;
    }

    /**
     * Teardown: removes the response interceptor through the public API so no scanning
     * hook is left registered. Idempotent when not registered.
     */
    function detach() {
        if (!registered || !customParametersModel) {
            return;
        }
        customParametersModel.removeResponseInterceptor(interceptor);
        registered = false;
    }

    /**
     * @returns {boolean} Whether the interceptor is currently registered.
     */
    function isRegistered() {
        return registered;
    }

    function _interceptResponse(response) {
        try {
            const segmentInput = _toSegmentInput(response);
            if (segmentInput && segmentHandler) {
                _forwardWithoutBlocking(segmentInput);
            }
        } catch (e) {
            // Scanning must never interfere with playback; swallow and log instead.
            logger.warn('C2PA scanning failed for this response:', e);
        }
        return Promise.resolve(response);
    }

    function _forwardWithoutBlocking(segmentInput) {
        const result = segmentHandler(segmentInput);
        if (result && typeof result.then === 'function') {
            result.catch(function () {
                // Validation runs off the copied buffer and is never awaited here.
            });
        }
    }

    function _toSegmentInput(response) {
        const customData = response && response.request && response.request.customData;
        const request = customData && customData.request;
        if (!request || !_hasSegmentBytes(response.data)) {
            return null;
        }

        const kind = _resolveKind(request.type);
        if (!kind) {
            return null;
        }

        const mediaType = request.mediaType;
        if (getMediaTypes().indexOf(mediaType) === -1) {
            leftOutMediaTypes[mediaType] = true;
            return null;
        }
        if (leftOutMediaTypes[mediaType]) {
            delete leftOutMediaTypes[mediaType];
            if (onMediaTypeResumed) {
                onMediaTypeResumed(mediaType);
            }
        }

        const url = (response.request && response.request.url) || request.url || '';

        return {
            kind,
            mediaType,
            bytes: _copySegmentBytes(response.data),
            segmentNumber: _segmentNumberFromUrl(url),
            trackKey: _trackKeyFromRequest(request, mediaType) || _trackKeyFromUrl(url)
        };
    }

    function _resolveKind(type) {
        if (type === HTTPRequest.INIT_SEGMENT_TYPE) {
            return SEGMENT_KIND_INIT;
        }
        if (type === HTTPRequest.MEDIA_SEGMENT_TYPE) {
            return SEGMENT_KIND_MEDIA;
        }
        return null;
    }

    function _hasSegmentBytes(data) {
        return !!data && typeof data.byteLength === 'number' && data.byteLength > 0;
    }

    /**
     * Copies the segment bytes into a private buffer. This copy is mandatory: dash.js
     * transfers the original ArrayBuffer to MSE after the response handler resolves, which
     * detaches it, so any asynchronous validation must read from an independent copy.
     * @param {ArrayBuffer|ArrayBufferView} data
     * @returns {Uint8Array}
     */
    function _copySegmentBytes(data) {
        const view = ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : new Uint8Array(data);
        const copy = new Uint8Array(view.byteLength);
        copy.set(view);
        return copy;
    }

    function _fileNameFromUrl(url) {
        const withoutQuery = url.split('?')[0];
        return withoutQuery.split('/').pop() || '';
    }

    function _fileStem(url) {
        return _fileNameFromUrl(url).replace(SEGMENT_EXTENSION_PATTERN, '');
    }

    function _trackKeyFromRequest(request, mediaType) {
        const representation = request.representation;
        if (!representation || representation.id === null || representation.id === undefined) {
            return null;
        }
        const period = representation.adaptation && representation.adaptation.period;
        const periodId = period && period.id !== null && period.id !== undefined ? period.id : '';
        return periodId + '/' + mediaType + '/' + representation.id;
    }

    function _trackKeyFromUrl(url) {
        return _fileStem(url)
            .replace(TRAILING_SEGMENT_NUMBER_PATTERN, '')
            .replace(SEGMENT_ROLE_PREFIX_PATTERN, '');
    }

    function _segmentNumberFromUrl(url) {
        const match = _fileStem(url).match(TRAILING_SEGMENT_NUMBER_PATTERN);
        return match ? parseInt(match[1], 10) : NaN;
    }

    instance = {
        registerInterceptor,
        detach,
        isRegistered
    };

    setup();

    return instance;
}

C2paScanner.__dashjs_factory_name = 'C2paScanner';
export default FactoryMaker.getClassFactory(C2paScanner);
