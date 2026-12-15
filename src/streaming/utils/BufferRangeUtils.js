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
 * Returns the buffered time within the interval [start, end]. In contrast to getContinuousBufferTime this includes ranges behind a gap.
 */
function getBufferedTimeInInterval(ranges, start, end) {
    let bufferedTime = 0;

    if (!ranges) {
        return bufferedTime;
    }

    for (let i = 0; i < ranges.length; i++) {
        bufferedTime += Math.max(0, Math.min(ranges.end(i), end) - Math.max(ranges.start(i), start));
    }

    return bufferedTime;
}

/**
 * Returns the end of the buffered data in front of time, limited to time. Ranges starting at or after time are ignored.
 * Returns NaN if nothing is buffered in front of time.
 */
function getBufferedEndBefore(ranges, time) {
    let bufferedEnd = NaN;

    if (!ranges) {
        return bufferedEnd;
    }

    for (let i = 0; i < ranges.length; i++) {
        if (ranges.start(i) < time) {
            bufferedEnd = Math.min(ranges.end(i), time);
        }
    }

    return bufferedEnd;
}

export {
    getBufferedEndBefore,
    getBufferedTimeInInterval
};
