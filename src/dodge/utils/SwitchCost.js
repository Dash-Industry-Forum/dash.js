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

import { getCycleBytes, getReleaseCycleIndex, getReleasedFloor, getResumeCycleIndex } from '../DefenseRegistry.js';

/**
 * How long a representation switch leaves a defended stream without new content.
 *
 * A switch restarts the new representation's init sequence and resumes its data at
 * a burst boundary every member of an anonymity set shares (getResumeCycleIndex):
 * for a stream that declares prefetchBursts, that many bursts before the burst that
 * releases the first segment or trailing index not yet released (getReleasedFloor).
 * Until that burst's buffer directive has gone out, nothing new reaches the buffer:
 * every init cycle, then every data cycle from the resume point to it, is fetched
 * first, one request at a time, each after the runtime's wait. The time that
 * takes is the switch's dry time, during which the buffer only drains.
 *
 * It is read off the defended streams's positions and sizes, the cursor's buffer
 * directives and the network, so it is the same for every member of a set, up to
 * the few bytes by which members' content lengths differ under one wire size
 * (header accounting), which is below the noise of a throughput estimate.
 * 
 * Used only by DodgeHandler.shouldHoldSwitch: a switch up is held while the
 * buffer level < this + a segment.
 *
 * @param {Object} fromStream - The defended stream switched away from.
 * @param {Object} toStream - The defended stream switched to.
 * @param {number} position - The cursor on `fromStream`: the first cycle whose response has not come in.
 * @param {Object} abrInputs
 * @param {number} abrInputs.throughputInKbit - The throughput ABR reads, in kbit/s.
 * @param {number} [abrInputs.latencyInMs] - A request's latency.
 * @param {number} [abrInputs.waitInMs] - The runtime's mean wait before a request.
 * @returns {number|null} Seconds, or null when the defended stream or the network does not say:
 *          nothing left to release (the cursor past the last buffer directive), a range without
 *          an end or no range, no throughput.
 */
export function getSwitchDryTimeInSeconds(fromStream, toStream, position, { throughputInKbit, latencyInMs, waitInMs }) {
    // No throughput estimate yet (or NaN): cannot price, the caller then does not hold.
    if (!(throughputInKbit > 0)) {
        return null;
    }
    // The first segment the current defended stream has not yet handed to the buffer, at the cursor position.
    const segmentIndex = getReleasedFloor(fromStream, position);
    // Where the new representation's defended stream would restart for that segment (prefetchBursts bursts back).
    const resumeCycleIndex = getResumeCycleIndex(toStream, segmentIndex);
    // The cycle whose buffer directive releases that segment in the new defended stream: nothing new plays before it.
    const releaseCycleIndex = getReleaseCycleIndex(toStream, segmentIndex);
    // -1 means no such cycle (past the last buffer directive): nothing to price.
    if (resumeCycleIndex < 0 || releaseCycleIndex < resumeCycleIndex) {
        return null;
    }

    // Every init cycle, then every data cycle from the restart point to the releasing one, inclusive.
    const cycles = (toStream['init'] || []).concat(toStream['data'].slice(resumeCycleIndex, releaseCycleIndex + 1));
    let refetchBytes = 0;
    for (const cycle of cycles) {
        const cycleBytes = getCycleBytes(cycle);
        // A range without an end (or no range: the whole file) has unknown size: do not guess.
        if (cycleBytes === null) {
            return null;
        }
        refetchBytes += cycleBytes;
    }

    // Requests go out one at a time, each costing the runtime's mean wait plus a round trip, plus the transfer
    // time of all those bytes at ABR's safe throughput (kbit/s * 1000 = bit/s).
    const requestCount = cycles.length;
    return requestCount * ((waitInMs || 0) + (latencyInMs || 0)) / 1000 + refetchBytes * 8 / (throughputInKbit * 1000);
}
