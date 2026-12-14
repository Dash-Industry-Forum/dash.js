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
 * Whether a buffer controller's level can be computed without reading a torn-down buffer.
 * `SourceBuffer.buffered` throws once the buffer is removed from its MediaSource. An ended MediaSource keeps its
 * buffers attached.
 * @param {Object} controller - A BufferController.
 * @returns {boolean}
 */
export function areBufferRangesReadable(controller) {
    const mediaSource = controller && controller.getMediaSource ? controller.getMediaSource() : null;
    const sink = controller && controller.getBuffer ? controller.getBuffer() : null;
    const sourceBuffer = sink && sink.getBuffer ? sink.getBuffer() : null;
    if (!mediaSource || !sourceBuffer || mediaSource.readyState === 'closed') {
        return false;
    }
    const attachedBuffers = mediaSource.sourceBuffers;
    for (let i = 0; i < attachedBuffers.length; i++) {
        if (attachedBuffers[i] === sourceBuffer) {
            return true;
        }
    }
    return false;
}

/**
 * The ranges a buffer controller's SourceBuffer holds.
 * @param {Object} controller - A BufferController.
 * @returns {TimeRanges|null} Null while the controller has no SourceBuffer.
 */
export function getBufferedRanges(controller) {
    const sink = controller.getBuffer();
    return sink ? sink.getAllBufferRanges() : null;
}

/**
 * The ranges as [start, end] pairs.
 * @param {TimeRanges|null} ranges
 * @returns {Array<Array<number>>}
 */
export function toRangePairs(ranges) {
    const pairs = [];
    for (let i = 0; ranges && i < ranges.length; i++) {
        pairs.push([ranges.start(i), ranges.end(i)]);
    }
    return pairs;
}

/**
 * The last range, joined to the ranges before it across holes up to `toleranceInSeconds`.
 * @param {TimeRanges|null} ranges
 * @param {number} toleranceInSeconds - The widest hole joined (NaN: none).
 * @returns {{start: number, end: number}|null} Null where there are no ranges.
 */
export function getLastRange(ranges, toleranceInSeconds) {
    if (!ranges || ranges.length === 0) {
        return null;
    }
    let startInSeconds = ranges.start(ranges.length - 1);
    for (let i = ranges.length - 2; i >= 0 && startInSeconds - ranges.end(i) <= toleranceInSeconds; i--) {
        startInSeconds = ranges.start(i);
    }
    return { start: startInSeconds, end: ranges.end(ranges.length - 1) };
}

/**
 * The range that holds `timeInSeconds`, joined to the ranges after it that start within it.
 * @param {TimeRanges|null} ranges
 * @param {number} timeInSeconds
 * @returns {{start: number, end: number}|null} Null where no range holds the time.
 */
export function getJoinedRangeAt(ranges, timeInSeconds) {
    for (let i = 0; ranges && i < ranges.length; i++) {
        if (timeInSeconds >= ranges.start(i) && timeInSeconds < ranges.end(i)) {
            let endInSeconds = ranges.end(i);
            for (let j = i + 1; j < ranges.length && ranges.start(j) <= endInSeconds; j++) {
                endInSeconds = Math.max(endInSeconds, ranges.end(j));
            }
            return { start: ranges.start(i), end: endInSeconds };
        }
    }
    return null;
}

/**
 * The largest end of a range that ends at or before `timeInSeconds`.
 * @param {TimeRanges|null} ranges
 * @param {number} timeInSeconds
 * @returns {number} NaN where no range ends by then.
 */
export function getRangeEndBefore(ranges, timeInSeconds) {
    let endInSeconds = -Infinity;
    for (let i = 0; ranges && i < ranges.length; i++) {
        if (ranges.end(i) <= timeInSeconds) {
            endInSeconds = Math.max(endInSeconds, ranges.end(i));
        }
    }
    return endInSeconds > -Infinity ? endInSeconds : NaN;
}

/**
 * Where the first range that starts after `timeInSeconds` starts.
 * @param {TimeRanges|null} ranges
 * @param {number} timeInSeconds
 * @returns {number} NaN where none does.
 */
export function getNextRangeStart(ranges, timeInSeconds) {
    for (let i = 0; ranges && i < ranges.length; i++) {
        if (ranges.start(i) > timeInSeconds) {
            return ranges.start(i);
        }
    }
    return NaN;
}

/**
 * The largest end of what a media source's SourceBuffers hold, as MediaSource.endOfStream() sets the duration.
 * @param {MediaSource} mediaSource
 * @returns {number} NaN where none holds anything.
 */
export function getLargestBufferedEnd(mediaSource) {
    let endInSeconds = NaN;
    const buffers = mediaSource.sourceBuffers;
    for (let i = 0; i < buffers.length; i++) {
        const ranges = buffers[i].buffered;
        if (ranges.length === 0) {
            continue;
        }
        const end = ranges.end(ranges.length - 1);
        endInSeconds = isNaN(endInSeconds) ? end : Math.max(endInSeconds, end);
    }
    return endInSeconds;
}
