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
 * A defended stream's plan as its data cycles describe it: where its buffer directives are, which segment or trailing
 * index each releases, where a resume for an index starts, what a range asks for, and how long a representation switch
 * leaves the stream without new content (getSwitchDryTimeInSeconds, at the end). The queries read the cycles alone, so
 * members of an anonymity set at the same position in plans of the same shape get the same answer; the switch's dry
 * time also reads the network and the cycles' byte counts.
 *
 * A stream here is one the registry holds: validated, its `init` and `data` arrays always present
 * (ExtendedManifestValidator).
 */

/**
 * Whether a cycle carries a buffer directive: `buffer: true`, or a selective buffer array that names a segment.
 * @param {Object} cycle - A data cycle.
 * @returns {boolean}
 */
export function isBufferDirective(cycle) {
    return cycle.buffer === true || (Array.isArray(cycle.buffer) && cycle.buffer.length > 0);
}

/**
 * Byte bounds of a cycle range, or null when the cycle has no range and so
 * fetches the whole segment. Ranges reaching this point are already known to be
 * well formed; an omitted end runs to the end of the resource.
 *
 * @param {string|undefined|null} range - The cycle's range.
 * @returns {{start: number, end: number}|null} Bounds, or null for "everything".
 */
export function getCycleRangeBounds(range) {
    if (range === undefined || range === null || range === '') {
        return null;
    }
    const tokens = String(range).split('-');
    const start = parseInt(tokens[0], 10);
    const end = parseInt(tokens[1], 10);

    return { start: isNaN(start) ? 0 : start, end: isNaN(end) ? Infinity : end };
}

/**
 * Return the index of the last non-padding cycle in an array, or -1.
 * @param {Array} data - The cycle array.
 * @returns {number}
 */
export function computeMaxNoPad(data) {
    let maxNoPad = -1;
    for (let i = 0; i < data.length; i++) {
        if (!data[i].padding) {
            maxNoPad = i;
        }
    }
    return maxNoPad;
}

/**
 * The buffer directives of a run of data cycles: the position of each in order,
 * for each segment index the ordinal of the buffer directive that releases it,
 * and for each buffer directive whether it releases a real segment.
 * @param {Array} data - Data cycles.
 * @returns {{buffDirectives: number[], releasedBy: Map<number, number>, isRealRelease: boolean[]}}
 */
export function releaseBursts(data) {
    const buffDirectives = [];
    const releasedBy = new Map();
    // Per burst, whether its buffer directive releases a real segment.
    const isRealRelease = [];
    const pending = new Set();
    for (let i = 0; i < data.length; i++) {
        const cycle = data[i];
        if (!cycle.padding) {
            pending.add(Number(cycle.index));
        }
        if (!isBufferDirective(cycle)) {
            continue;
        }
        const burst = buffDirectives.length;
        buffDirectives.push(i);
        const target = cycle.buffer === true ? Array.from(pending) : cycle.buffer.map(Number);
        isRealRelease.push(target.length > 0);
        for (let k = 0; k < target.length; k++) {
            if (!releasedBy.has(target[k])) {
                releasedBy.set(target[k], burst);
            }
            pending.delete(target[k]);
        }
    }
    return { buffDirectives, releasedBy, isRealRelease };
}

/**
 * One past the highest segment index a real cycle names: the first trailing index.
 * @param {Array} data - Data cycles.
 * @returns {number}
 */
function _computeFirstTrailingIndex(data) {
    let top = -1;
    for (let i = 0; i < data.length; i++) {
        if (!data[i].padding) {
            top = Math.max(top, Number(data[i].index));
        }
    }
    return top + 1;
}

/**
 * releaseBursts with a stream's trailing buffer directives counted in. Past the last
 * real cycle, a buffer directive that releases no real segment is a trailing buffer
 * directive: where a longer member of an anonymity set releases a segment, a shorter
 * member releases no real one. Each trailing buffer directive releases a trailing
 * index instead, counted on from one past the last real segment, so that the
 * functions below read a member in its trailing padding as they read a longer
 * member at the same cursor: what a switch resumes for, where it resumes, and
 * what the switch guard prices.
 *
 * A progressive stream has none until it is finalized, since its last real cycle
 * is not known before.
 *
 * @param {Object} stream - A defended stream with a `data` array.
 * @returns {{buffDirectives: number[], releasedBy: Map<number, number>, firstTrailingIndex: number,
 *            trailingIndexByPosition: Map<number, number>}} releasedBy maps trailing indices to their bursts
 *          as it maps segments; trailingIndexByPosition maps a trailing buffer directive's position to its
 *          index.
 */
function _computeReleasesWithTrailing(stream) {
    const data = stream['data'];
    const { buffDirectives, releasedBy, isRealRelease } = releaseBursts(data);
    const firstTrailingIndex = _computeFirstTrailingIndex(data);
    const trailingIndexByPosition = new Map();
    if (!stream['progressive']) {
        const maxNoPad = computeMaxNoPad(data);
        let next = firstTrailingIndex;
        for (let burst = 0; burst < buffDirectives.length; burst++) {
            if (buffDirectives[burst] > maxNoPad && !isRealRelease[burst]) {
                trailingIndexByPosition.set(buffDirectives[burst], next);
                releasedBy.set(next, burst);
                next++;
            }
        }
    }
    return { buffDirectives, releasedBy, firstTrailingIndex, trailingIndexByPosition };
}

/**
 * Return the index of the first non-padding data cycle for the given segment
 * index in the given stream entry, or -1 if no such cycle is found.
 * @param {Object} stream - The stream entry from an extended manifest.
 * @param {number} segmentIndex - The segment index to look up.
 * @returns {number}
 */
export function getCycleIndexBySegmentIndex(stream, segmentIndex) {
    const data = stream['data'];

    for (let i = 0; i < data.length; i++) {
        if (segmentIndex == data[i].index && !data[i].padding) {
            return i;
        }
    }

    return -1;
}

/**
 * Position a resume should start from to obtain `segmentIndex`: the start of
 * the burst (group of cycles that share a buffer directive) containing the
 * segment's first piece, or as specified by prefetchBursts. A trailing index
 * (_computeReleasesWithTrailing) has no piece, so without prefetchBursts it
 * resumes at the start of the burst that releases it.
 *
 * @param {Object} stream - A defended stream with a `data` array.
 * @param {number} segmentIndex
 * @returns {number}
 */
export function getResumeCycleIndex(stream, segmentIndex) {
    const data = stream['data'];
    const { buffDirectives, releasedBy, firstTrailingIndex } = _computeReleasesWithTrailing(stream);
    if (stream['prefetchBursts'] !== undefined || Number(segmentIndex) >= firstTrailingIndex) {
        const release = releasedBy.get(Number(segmentIndex));
        if (release === undefined) {
            return -1;
        }
        const burst = Math.max(0, release - (stream['prefetchBursts'] || 0));
        return burst === 0 ? 0 : buffDirectives[burst - 1] + 1;
    }
    let at = -1;
    for (let i = 0; i < data.length; i++) {
        if (!data[i].padding && Number(data[i].index) >= segmentIndex) {
            at = i;
            break;
        }
    }
    if (at < 0 || getCycleIndexBySegmentIndex(stream, segmentIndex) < 0) {
        return -1;
    }
    let i = at - 1;
    while (i >= 0 && !isBufferDirective(data[i])) {
        i--;
    }
    return i + 1;
}

/**
 * Position of the buffer directive that releases `segmentIndex`, a segment or a
 * trailing index (_computeReleasesWithTrailing), or -1 when no directive does. Read off
 * buffer directives only, so the same for every member of an anonymity set
 * (getResumeCycleIndex).
 *
 * @param {Object} stream - A defended stream with a `data` array.
 * @param {number} segmentIndex
 * @returns {number}
 */
export function getReleaseCycleIndex(stream, segmentIndex) {
    const { buffDirectives, releasedBy } = _computeReleasesWithTrailing(stream);
    const burst = releasedBy.get(Number(segmentIndex));

    return burst === undefined ? -1 : buffDirectives[burst];
}

/**
 * One past the last real segment: the index a stream's first trailing buffer directive
 * releases (_computeReleasesWithTrailing). An index at or past it is not a segment.
 *
 * @param {Object} stream - A defended stream with a `data` array.
 * @returns {number}
 */
export function getFirstTrailingIndex(stream) {
    return _computeFirstTrailingIndex(stream['data']);
}

/**
 * How many indices a plan releases: one past its last real segment, and a trailing index for each trailing
 * buffer directive (_computeReleasesWithTrailing). Trailing padding makes it the same in every member of an
 * anonymity set, whose segment counts differ. NaN for a stream generated during playback, finalized or not,
 * whose length was not known where playback started: what follows the length (the long-form buffer target)
 * does not change in the middle of a session.
 *
 * @param {Object} stream - A defended stream with a `data` array.
 * @returns {number}
 */
export function getPlanIndexCount(stream) {
    if (stream['progressiveAtLoad']) {
        return NaN;
    }
    return getFinalizedPlanIndexCount(stream);
}

/**
 * getPlanIndexCount for any finalized stream, one generated during playback included once finalizeStream has
 * settled its length; NaN until then.
 *
 * @param {Object} stream - A defended stream with a `data` array.
 * @returns {number}
 */
export function getFinalizedPlanIndexCount(stream) {
    if (stream['progressive']) {
        return NaN;
    }
    const { firstTrailingIndex, trailingIndexByPosition } = _computeReleasesWithTrailing(stream);

    return firstTrailingIndex + trailingIndexByPosition.size;
}

/**
 * The trailing index the buffer directive at `position` releases, or -1 when it
 * is not a trailing buffer directive (_computeReleasesWithTrailing).
 *
 * @param {Object} stream - A defended stream with a `data` array.
 * @param {number} position
 * @returns {number}
 */
export function getTrailingReleaseIndex(stream, position) {
    const index = _computeReleasesWithTrailing(stream).trailingIndexByPosition.get(position);

    return index === undefined ? -1 : index;
}

// How many bytes a cycle's range asks for; null where the range does not say (no range, which fetches the whole
// segment, or one without an end).
function _getCycleBytes(cycle) {
    const bounds = getCycleRangeBounds(cycle.range);

    return bounds && isFinite(bounds.end) ? bounds.end - bounds.start + 1 : null;
}

/**
 * The lowest segment or trailing index (_computeReleasesWithTrailing) whose buffer
 * directive has not gone out before `position`: what a representation switch
 * with the cursor at `position` resumes for. The cursor's own request may still
 * be in flight, so a buffer directive at `position` counts as not gone out. Read
 * off buffer directives only, so the same for every member of an anonymity set
 * at the same cursor (getResumeCycleIndex), in its trailing padding or not.
 * Past every buffer directive, one past the last trailing index.
 *
 * @param {Object} stream - A defended stream with a `data` array.
 * @param {number} position
 * @returns {number}
 */
export function getReleasedFloor(stream, position) {
    const data = stream['data'];
    const { buffDirectives, releasedBy, firstTrailingIndex, trailingIndexByPosition } =
        _computeReleasesWithTrailing(stream);
    let floor = Infinity;
    for (let i = 0; i < data.length; i++) {
        if (data[i].padding) {
            continue;
        }
        const idx = Number(data[i].index);
        const release = releasedBy.get(idx);
        if (release === undefined || buffDirectives[release] >= position) {
            floor = Math.min(floor, idx);
        }
    }
    trailingIndexByPosition.forEach((index, at) => {
        if (at >= position) {
            floor = Math.min(floor, index);
        }
    });
    return floor === Infinity ? firstTrailingIndex + trailingIndexByPosition.size : floor;
}

/**
 * How many bursts end before `position`. Read off buffer directives only, so
 * the same for every member of an anonymity set.
 * @param {Object} stream - A defended stream with a `data` array.
 * @param {number} position
 * @returns {number}
 */
export function getBurstOrdinal(stream, position) {
    const { buffDirectives } = releaseBursts(stream['data']);
    let n = 0;
    while (n < buffDirectives.length && buffDirectives[n] < position) {
        n++;
    }
    return n;
}

/**
 * Position of the first cycle of burst `burst`, or -1 past the last one.
 * @param {Object} stream - A defended stream with a `data` array.
 * @param {number} burst
 * @returns {number}
 */
export function getBurstStart(stream, burst) {
    const data = stream['data'];
    if (burst <= 0) {
        return data.length > 0 ? 0 : -1;
    }
    const { buffDirectives } = releaseBursts(data);
    if (burst > buffDirectives.length || buffDirectives[burst - 1] + 1 >= data.length) {
        return -1;
    }
    return buffDirectives[burst - 1] + 1;
}

/**
 * The lowest segment with a real cycle at or after `position`: a representation
 * switch made with the cursor at `position` resumes with padding cycles until
 * this floor. The first trailing index where no real cycle follows.
 *
 * @param {Object} stream - A defended stream with a `data` array.
 * @param {number} position
 * @returns {number}
 */
export function getIncompleteFloor(stream, position) {
    const data = stream['data'];
    let floor = Infinity;
    for (let i = 0; i < data.length; i++) {
        if (!data[i].padding && i >= position) {
            floor = Math.min(floor, Number(data[i].index));
        }
    }
    return floor === Infinity ? _computeFirstTrailingIndex(data) : floor;
}

// ************************************************************************
// WHAT A SWITCH COSTS
// ************************************************************************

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
 * It is read off the defended streams' positions and sizes, the cursor's buffer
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
    // No throughput estimate yet: the caller then does not hold the switch.
    if (!(throughputInKbit > 0)) {
        return null;
    }
    // The first segment not yet released at the cursor, where the new representation's plan resumes for it
    // (prefetchBursts bursts back), and the cycle that releases it there: nothing new plays before that one.
    const segmentIndex = getReleasedFloor(fromStream, position);
    const resumeCycleIndex = getResumeCycleIndex(toStream, segmentIndex);
    const releaseCycleIndex = getReleaseCycleIndex(toStream, segmentIndex);
    if (resumeCycleIndex < 0 || releaseCycleIndex < resumeCycleIndex) {
        return null;
    }

    const cycles = toStream['init'].concat(toStream['data'].slice(resumeCycleIndex, releaseCycleIndex + 1));
    let refetchBytes = 0;
    for (const cycle of cycles) {
        const cycleBytes = _getCycleBytes(cycle);
        if (cycleBytes === null) {
            return null;
        }
        refetchBytes += cycleBytes;
    }

    // One request at a time, each the runtime's mean wait and a round trip, and the bytes at ABR's safe throughput.
    const requestCount = cycles.length;
    return requestCount * ((waitInMs || 0) + (latencyInMs || 0)) / 1000 + refetchBytes * 8 / (throughputInKbit * 1000);
}
