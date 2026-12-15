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
 * Times in a defended stream's plan, at the segment duration the MPD declares. The members of an anonymity set share
 * these, while their segments' own durations, and where their media starts and ends, differ.
 */

/**
 * How far past a segment's nominal start, the start included, a seek's target can lie and the plan still resume for the
 * segment before. The media source's duration is held a quarter of a second past the media, so a seek lands up to that
 * far past a member's own content, and a media type's media can end a little past its nominal end (an audio frame where
 * the frames fall).
 */
const SEEK_BACK_WINDOW_IN_SECONDS = 0.5;

/**
 * A segment's duration as the MPD declares it: the representation's `fragmentDuration` where it has one, its
 * `segmentDuration` otherwise.
 * @param {Object|null} representation
 * @returns {number} NaN without a representation.
 */
export function getNominalDurationInSeconds(representation) {
    if (!representation) {
        return NaN;
    }
    return representation.fragmentDuration > 0 ? representation.fragmentDuration : representation.segmentDuration;
}

/**
 * The nominal index of the segment, or of the trailing index past a member's content, that holds `timeInSeconds`.
 * @param {number} timeInSeconds
 * @param {number} periodStartInSeconds
 * @param {number} durationInSeconds - The segment duration the MPD declares, above 0.
 * @returns {number}
 */
export function getNominalIndex(timeInSeconds, periodStartInSeconds, durationInSeconds) {
    return Math.floor((timeInSeconds - periodStartInSeconds) / durationInSeconds + 1e-9);
}

/**
 * The nominal index of the segment, or of the trailing index past a member's content, that a seek of the viewer's that
 * cleared the buffer resumes a defended stream's plan for: the target's, or, where the target lies at a segment's
 * nominal start or within SEEK_BACK_WINDOW_IN_SECONDS after it, the one before.
 *
 * The DashHandler resumes the plan there, and the buffer controller counts the level and the end the playhead clock is
 * told from that segment's nominal start, so both read it here.
 * @param {number} timeInSeconds - The seek's target.
 * @param {number} periodStartInSeconds
 * @param {number} durationInSeconds - The segment duration the MPD declares, above 0.
 * @returns {number}
 */
export function getSeekResumeIndex(timeInSeconds, periodStartInSeconds, durationInSeconds) {
    const index = getNominalIndex(timeInSeconds, periodStartInSeconds, durationInSeconds);
    const offsetInSeconds = timeInSeconds - periodStartInSeconds - index * durationInSeconds;
    return index >= 1 && offsetInSeconds <= SEEK_BACK_WINDOW_IN_SECONDS ? index - 1 : index;
}
