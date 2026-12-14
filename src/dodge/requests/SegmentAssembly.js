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

import DataChunk from '../../streaming/vo/DataChunk.js';

// Helpers for assembling a defended stream's responses into segments and releasing them, for DodgeHandler.

/**
 * Whether a cycle's buffer directive releases anything: true, or a non-empty array of segment indices.
 * @param {boolean|Array<number>} buffer
 * @returns {boolean}
 */
function isBufferActive(buffer) {
    if (Array.isArray(buffer)) {
        return buffer.length > 0;
    }
    return !!buffer;
}

// Orders a flush set for release. Init events carry index NaN and always
// lead, since the SourceBuffer needs the init segment before any media that
// depends on it. Array.prototype.sort is stable, so entries that tie keep
// completion order.
function releaseOrder(a, b) {
    const aInit = isNaN(a.index);
    const bInit = isNaN(b.index);
    if (aInit !== bInit) {
        return aInit ? -1 : 1;
    }
    return aInit ? 0 : a.index - b.index;
}

/**
 * Byte range a request asked for, using the same precedence the assembler
 * uses: `originalRange` from the MPD first, then the cycle's `range`,
 * which overrides it. An omitted end bound means "not pinned" ("44-" runs to
 * the end, as manifest/ExtendedManifestValidator.js reads a cycle's range).
 *
 * @param {Object} request - The FragmentRequest to read.
 * @returns {{start: number, end: number}} Bounds, with `end` of -1 when
 *          the request did not pin one.
 */
function parseRequestRange(request) {
    let start = 0;
    let end = -1;

    const sources = [request.originalRange, request.range];
    for (let i = 0; i < sources.length; i++) {
        if (!sources[i]) {
            continue;
        }
        const tokens = String(sources[i]).split('-');
        const s = parseInt(tokens[0], 10);
        const e = parseInt(tokens[1], 10);
        if (!isNaN(s)) { start = s; }
        if (!isNaN(e)) { end = e; }
    }

    return { start, end };
}

/**
 * Combine the pieces of one segment (index, media type and representation) into its bytes, and take them out of
 * `partialSegments`.
 *
 * @param {Array<{request: Object, response: Uint8Array}>} partialSegments - The pieces collected so far.
 * @param {number} index - The segment's index, NaN for an init segment.
 * @param {string} representationId
 * @param {string} mediaType
 * @param {Object} logger
 * @returns {ArrayBuffer}
 */
function concatPartialSegments(partialSegments, index, representationId, mediaType, logger) {
    logger.debug('Concat partial responses for segment with index ' + index + ', representation id ' + representationId);

    let pieces = [];
    let minRangeStart = Number.MAX_SAFE_INTEGER;
    let maxRangeEnd = 0;

    for (let i = partialSegments.length - 1; i >= 0; i--) {
        const piece = partialSegments[i];

        if ((index == piece.request.index || (isNaN(index) && isNaN(piece.request.index))) &&
            mediaType == piece.request.mediaType &&
            representationId == piece.request.representation.id) {

            const parsedRange = parseRequestRange(piece.request);
            const rangeStart = parsedRange.start;
            let rangeEnd = parsedRange.end;

            if (rangeEnd < 0) {
                rangeEnd = rangeStart + piece.response.byteLength - 1;
            }

            minRangeStart = Math.min(minRangeStart, rangeStart);
            maxRangeEnd = Math.max(maxRangeEnd, rangeEnd);
            pieces.push({ piece, rangeStart });

            partialSegments.splice(i, 1);
        }
    }

    const totalSize = maxRangeEnd - minRangeStart + 1;
    logger.debug('Found ' + pieces.length + ' partial responses (' + totalSize + ' bytes) for segment with index ' + index);

    const result = new Uint8Array(totalSize);
    for (let i = 0; i < pieces.length; i++) {
        const { piece, rangeStart } = pieces[i];
        result.set(piece.response, rangeStart - minRangeStart);
    }

    // Hand back the buffer, not the view. FragmentController sets chunk.bytes
    // to the loader's response, which is an ArrayBuffer, and TextSourceBuffer
    // and the ISOBoxer paths in StreamProcessor accept nothing else.
    return result.buffer;
}

/**
 * A whole segment's chunk, as FragmentController builds one for a response.
 *
 * @param {ArrayBuffer} bytes
 * @param {Object} request - The request that completed the segment.
 * @param {string} streamId
 * @returns {DataChunk}
 */
function createDataChunk(bytes, request, streamId) {
    const chunk = new DataChunk();
    chunk.streamId = streamId;
    chunk.segmentType = request.type;
    chunk.start = request.startTime;
    chunk.duration = request.duration;
    chunk.end = chunk.start + chunk.duration;
    chunk.bytes = bytes;
    chunk.index = request.index;
    chunk.quality = request.quality;
    chunk.representation = request.representation;
    chunk.homeRepresentationId = request.homeRepresentationId || null;
    chunk.endFragment = true;
    return chunk;
}

export { concatPartialSegments, createDataChunk, isBufferActive, parseRequestRange, releaseOrder };
