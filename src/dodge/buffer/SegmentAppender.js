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

import { closeHoleBefore, readTrackTiming, shiftToBufferEnd } from './HoleCloser.js';
import { getBufferedRanges, toRangePairs } from './BufferRanges.js';
import Constants from '../../streaming/constants/Constants.js';
import { HTTPRequest } from '../../streaming/vo/metrics/HTTPRequest.js';

// How far short of a segment's start the playhead must be, once playback is
// under way, for a better copy of it to go in. Some browsers (e.g., Chrome)
// decode ahead of the playhead, and replacing frames they have already read
// pause the picture until a keyframe it can use arrives.
const UPGRADE_LEAD_IN_SECONDS = 0.5;

// How far ahead of the playhead an overlap a quality overwrite brings is moved
// away, at least. Some browsers' (e.g., Chrome's) video streams read ahead of the
// playhead, and while playback stalls they read the whole buffer, which then holds
// up to the stall threshold, so the lead is at least that (_getOverlapLeadInSeconds);
// further ahead, MSE takes out the overlapped frames before the stream has read
// them, and nothing is lost but those frames.
const OVERLAP_LEAD_IN_SECONDS = 2;

// The widest overlap moved away. Representations whose segments start at different
// frames overlap by a few frames on a quality override; a wider overlap is not one,
// and moving a segment that far would put its picture behind the sound.
const OVERLAP_SHIFT_MAX_IN_SECONDS = 0.25;

// The DOMException code of a QuotaExceededError, as BufferController reads it off a failed append.
const QUOTA_EXCEEDED_ERROR_CODE = 22;
// How long an append the SourceBuffer still has no room for waits, after the media behind the playhead was cleared
// for it, before it is tried again: the playhead has moved on and more is behind it.
const QUOTA_RETRY_IN_MS = 1000;
// What is kept behind the playhead when the SourceBuffer has no room, at least: the least dash.js keeps after a
// QuotaExceededError (BufferController._handleQuotaExceededError's bufferToKeep). The segment at the playhead is kept
// too (_getQuotaClearEndInSeconds).
const QUOTA_KEEP_BEHIND_IN_SECONDS = 1;

/**
 * How a defended stream's segments go into its SourceBuffer, for DodgeBufferControllerOverride.
 *
 * - Releases and init segments are appended one at a time, in the order they were released: the event bus does not
 *   await its handlers, so a flush that releases several segments starts every handler back to back. Each goes to
 *   the SourceBuffer only once it is idle (_handOverWhenIdle), and again where it has no room
 *   (_appendAgainWhileNoRoom).
 * - A quality override's media goes in between its own representation's init segment and the home representation's
 *   (_appendMediaFragment). Init segments are cached here for it, an alternate representation's without being
 *   appended. dash.js's own init cache, which a defended stream never appends from, is read only where this one
 *   lacks a segment (its `cacheInitSegments` setting on).
 * - A video segment that would start a few frames after the buffer's end, where a quality override or the encode
 *   leaves a hole, has its first frame moved back to that end before it is appended (buffer/HoleCloser.js), so the
 *   decoder plays across and no seek, with its pause, is needed; an overlap near the playhead is moved later.
 * - A better copy of a segment the runtime fetched again goes in place of the buffered one (appendUpgrade).
 *
 * A clear of the buffer starts a new generation (cut): what was chained before it is not appended after it.
 *
 * @param {Object} deps
 * @param {Object} deps.parent - The BufferController.
 * @param {function(Object): Promise} deps.parentAppendInit - dash.js's own init segment handler.
 * @param {Object} deps.capabilities
 * @param {Object} deps.settings
 * @param {Object} deps.playbackController
 * @param {string} deps.type - The media type.
 * @param {Object} deps.logger
 * @param {function(): boolean} deps.isDefended - Whether a defense covers the stream.
 * @param {function(): (Object|null)} deps.getPlayheadClock
 * @param {function(): number} deps.getNominalDurationInSeconds
 * @param {function(number): number} deps.getNominalStartInSeconds
 * @param {function(Object): void} deps.onReleaseAppendBegin - A release's append is about to begin.
 * @param {function(number): void} deps.onUpgradeAppended - What a better copy added to where the buffer at the
 *        playhead ends, once it is in.
 * @param {function(string): void} deps.setLastInitializedRepresentation
 * @returns {Object}
 */
export function createSegmentAppender(deps) {
    const {
        parent,
        parentAppendInit,
        capabilities,
        settings,
        playbackController,
        type,
        logger,
        isDefended,
        getPlayheadClock,
        getNominalDurationInSeconds,
        getNominalStartInSeconds,
        onReleaseAppendBegin,
        onUpgradeAppended,
        setLastInitializedRepresentation
    } = deps;

    // representation id -> its init segment, for quality overrides.
    const initSegments = new Map();
    // representation id -> {timescale, defaultSampleDurationInTicks, presentationOffsetInTicks} from its init.
    const trackTimings = new Map();
    // segment index -> the copy last appended: its bandwidth, where the representation changes between neighboring
    // segments (ABR or a quality override) and whether a refetched copy is better, and whether its first frame was
    // moved (a hole closed or an overlap moved away), which an upgrade must not overwrite.
    const appendedCopies = new Map();
    // segment index -> a better copy of the segment waiting until the next segment is upgraded too.
    const heldUpgrades = new Map();
    // the append generation each release was handed to the chain in, by the request that fetched it.
    const releaseGenerations = new WeakMap();
    // chunks the SourceBuffer had no room for, until they are appended again.
    const quotaRejected = new Set();
    // chunks the chain has handed to the SourceBuffer, each with the number of its appends not yet settled: only these
    // are appended again.
    const handedOver = new Map();
    // the chain that serializes every append (releases, inits, upgrades) in order.
    let appendChain = Promise.resolve();
    // counts the clears of the buffer (a seek to where nothing is buffered, a switch that replaces it).
    let appendGeneration = 0;
    // the better copy whose append is under way: the segment it replaces, and where the buffer at the playhead ended
    // when the append began; null when none is.
    let upgradeInFlight = null;

    /**
     * An init segment: cached for quality overrides, and appended through the chain unless it is an alternate
     * representation's (DodgeDashHandlerOverride sets `homeRepresentationId` where a cycle's `quality` resolves to
     * another representation than the home one).
     * @param {Object} e - INIT_FRAGMENT_LOADED's payload.
     * @returns {Promise|undefined} The chain, where the segment is appended.
     */
    function appendInitSegment(e) {
        const chunk = e.chunk;
        if (chunk && chunk.homeRepresentationId) {
            initSegments.set(chunk.representation.id, chunk);
            return;
        }
        if (chunk && chunk.representation) {
            initSegments.set(chunk.representation.id, chunk);
        }

        const generation = appendGeneration;
        const isCut = () => generation !== appendGeneration;
        appendChain = appendChain
            .then(() => {
                // SourceBufferSink drops a chunk's bytes when its append fails.
                const bytes = chunk ? chunk.bytes : null;
                return _handOverWhenIdle(() => (isCut() ? undefined : _handOver(chunk,
                    () => parentAppendInit(e))))
                    .then(() => _appendAgainWhileNoRoom(chunk, bytes, null, isCut));
            })
            .catch((err) => {
                // One failed release must not poison the chain for the rest.
                logger.warn('Init fragment append failed, defense may not progress: ' + (err && err.message ? err.message : err));
            });
        return appendChain;
    }

    /**
     * A released segment, appended through the chain. A clear of the buffer before its turn leaves it out.
     * @param {Object} e - MEDIA_FRAGMENT_LOADED's payload.
     * @param {function(): void} onSettled - Once its append has ended, failed or been left out.
     * @returns {Promise} The chain.
     */
    function appendRelease(e, onSettled) {
        const generation = appendGeneration;
        if (e.request) {
            releaseGenerations.set(e.request, generation);
        }
        appendChain = appendChain
            .then(() => (generation === appendGeneration ? _appendMediaFragment(e, generation) : undefined))
            .catch((err) => {
                // One failed release must not poison the chain for the rest.
                logger.warn('Media fragment append failed, defense may not progress: ' + (err && err.message ? err.message : err));
            })
            .then(onSettled);
        return appendChain;
    }

    /**
     * Whether a release's append was under way when the buffer was cleared: its media is what the clear takes out.
     * @param {Object} request
     * @returns {boolean}
     */
    function isCutRelease(request) {
        return releaseGenerations.has(request) && releaseGenerations.get(request) !== appendGeneration;
    }

    /**
     * Whether an append's error is this module's to answer: a QuotaExceededError of a chunk the chain handed over, in
     * a defended stream, which is appended again (_appendAgainWhileNoRoom) with the buffer targets left as they are.
     * Every other error is dash.js's, an append dash.js makes itself (an init segment from its cache) included.
     * @param {Object} e - BufferController's append result, with its error.
     * @returns {boolean}
     */
    function takesAppendedError(e) {
        if (e.error && e.error.code === QUOTA_EXCEEDED_ERROR_CODE && handedOver.has(e.chunk) && isDefended()) {
            logger.warn('The SourceBuffer has no room for ' + type + ' segment ' + (e.chunk ? e.chunk.index : '') +
                '; clearing the media behind the playhead and appending it again, the buffer targets kept');
            quotaRejected.add(e.chunk);
            return true;
        }
        return false;
    }

    // The buffer has been cleared: what was chained before is not appended, and what the SourceBuffer had no room for
    // is not tried again. SourceBufferSink.abort() drops the appends queued behind the one in progress without
    // settling them, so what is appended next does not wait for what was chained before.
    function cut() {
        appendGeneration += 1;
        appendChain = Promise.resolve();
        quotaRejected.clear();
    }

    function getGeneration() {
        return appendGeneration;
    }

    // Runs `fn` once every append chained so far has ended.
    function afterQueuedAppends(fn) {
        return appendChain.then(fn);
    }

    function hasUpgradeInFlight() {
        return upgradeInFlight !== null;
    }

    function reset() {
        initSegments.clear();
        trackTimings.clear();
        appendedCopies.clear();
        heldUpgrades.clear();
        upgradeInFlight = null;
        appendChain = Promise.resolve();
        appendGeneration += 1;
        quotaRejected.clear();
        handedOver.clear();
    }

    /**
     * A release's append. Where the chunk carries a homeRepresentationId (a quality
     * override), the media bytes come from an alternate representation and need
     * that representation's init segment.
     *
     * Sandwich the media append between changeType() + init segment switches:
     *   changeType(alt) -> append(altInit) -> append(media)
     *   -> changeType(home) -> append(homeInit)
     *
     * The changeType() calls reset the SourceBuffer's parser state to
     * WAITING_FOR_SEGMENT so each init is parsed as an initialization segment
     * rather than as a (malformed) media segment.
     *
     * Stalls if either init is missing. When changeType is available
     * (capability supported AND setting enabled), wraps the sandwich with
     * changeType calls; otherwise appends init/media/init without them.
     */
    async function _appendMediaFragment(e, generation) {
        const isCut = () => generation !== appendGeneration;
        const chunk = e.chunk;
        if (chunk && chunk.representation && chunk.segmentType === HTTPRequest.MEDIA_SEGMENT_TYPE) {
            // A fresh append of this index replaces whatever copy was there; _closeHole and _shiftOverlap below mark
            // it moved if they rewrite this copy.
            appendedCopies.set(chunk.index, { bandwidth: chunk.representation.bandwidth, isMovedBack: false });
        }

        if (chunk.homeRepresentationId) {
            const alternateRepId = chunk.representation.id;
            const homeRepId = chunk.homeRepresentationId;

            const alternateInit = initSegments.get(alternateRepId)
                || parent.getInitChunkFromCache(alternateRepId);
            const homeInit = initSegments.get(homeRepId)
                || parent.getInitChunkFromCache(homeRepId);

            if (!alternateInit || !homeInit) {
                logger.warn('Init segment not cached for quality override (alternate=' + alternateRepId + ', home=' + homeRepId + '), stalling to preserve defense');
                return;
            }

            const useChangeType = capabilities && capabilities.supportsChangeType()
                && settings.get().streaming.buffer.useChangeType;

            const alternateRep = alternateInit.representation;
            const homeRep = homeInit.representation;
            if (useChangeType && (!alternateRep || !homeRep)) {
                logger.warn('Init segment missing representation reference for quality override and useChangeType is enabled, stalling to preserve defense');
                return;
            }

            try {
                if (useChangeType) {
                    await parent.changeType(alternateRep);
                }
                await _appendWithRoom(() => alternateInit, null, isCut);
                if (isCut()) {
                    return;
                }

                // That append made StreamProcessor record the alternate
                // representation as the one the SourceBuffer is initialized for,
                // and start the schedule timer. Put the home representation back
                // before yielding again: a tick that ran now would see the home
                // representation as needing an init segment, find its init cycles
                // used up, and replay the whole sequence on the wire. This runs in
                // the microtask that follows the append, so it lands ahead of the
                // timer. The home init append below records the same thing again.
                setLastInitializedRepresentation(homeRepId);

                // Quality-override media (a segment fetched from a sibling representation)
                // gets hole closing too.
                await _appendWithRoom(() => {
                    const overrideChunk = _closeHole(chunk);
                    onReleaseAppendBegin(e.request);
                    return overrideChunk;
                }, e.request, isCut);
                if (isCut()) {
                    return;
                }
                if (useChangeType) {
                    await parent.changeType(homeRep);
                }
                await _appendWithRoom(() => homeInit, null, isCut);
            } catch (err) {
                logger.warn('Quality override failed; defense may not progress: ' + (err && err.message ? err.message : err));
            }
            return;
        }

        // The normal path: every media segment goes through _closeHole
        // (a no-op unless video, defended, and a hole or overlap).
        return _appendWithRoom(() => {
            const appendedChunk = _closeHole(chunk);
            onReleaseAppendBegin(e.request);
            return appendedChunk;
        }, e.request, isCut);
    }

    /**
     * Append a chunk of the chain once the SourceBuffer is idle, and again while it
     * has no room for it (_appendAgainWhileNoRoom). `prepare` gives the chunk, once.
     *
     * @param {function(): Object} prepare - Gives the chunk to append.
     * @param {Object|null} request - The request that fetched it.
     * @param {function(): boolean} isCut - Whether a clear of the buffer has come since it was chained.
     * @returns {Promise}
     */
    async function _appendWithRoom(prepare, request, isCut) {
        let chunk = null;
        let bytes = null;
        await _handOverWhenIdle(() => {
            if (isCut()) {
                return undefined;
            }
            chunk = prepare();
            // SourceBufferSink drops a chunk's bytes when its append fails.
            bytes = chunk.bytes;
            return _handOver(chunk, () => parent.appendToBuffer(chunk, request));
        });
        return _appendAgainWhileNoRoom(chunk, bytes, request, isCut);
    }

    /**
     * Hand a chunk of the chain to the SourceBuffer, marked as the chain's while
     * its append is under way, so that takesAppendedError takes over a
     * QuotaExceededError of the chain's chunks alone. An init segment's chunk is
     * appended again as the same object, so the marks are counted.
     *
     * @param {Object} chunk - The chunk.
     * @param {function(): Promise} append - Begins its append.
     * @returns {Promise}
     */
    function _handOver(chunk, append) {
        handedOver.set(chunk, (handedOver.get(chunk) || 0) + 1);
        const forget = () => {
            const left = handedOver.get(chunk) - 1;
            if (left > 0) {
                handedOver.set(chunk, left);
            } else {
                handedOver.delete(chunk);
            }
        };
        return Promise.resolve(append()).then(forget, (err) => {
            forget();
            throw err;
        });
    }

    /**
     * Where a clear for room ends: QUOTA_KEEP_BEHIND_IN_SECONDS behind the playhead, and before the segment the
     * playhead plays. MSE's removal runs on to the next keyframe after the end of the range it is given, so a clear
     * ending inside that segment would take its frames out to its end, and the picture would skip a segment. dash.js's
     * own clear keeps it (getClearRanges, from the start time of the request at the playhead). A segment's first frame
     * sits within half a segment of its nominal start, so the segment the playhead plays begins after the nominal start
     * of the segment that holds the time half a segment before the playhead, less half a segment: the clear ends there,
     * where the next keyframe is that segment's or an earlier one's.
     * @param {number} playheadInSeconds
     * @return {number}
     * @private
     */
    function _getQuotaClearEndInSeconds(playheadInSeconds) {
        const keptBehindEndInSeconds = playheadInSeconds - QUOTA_KEEP_BEHIND_IN_SECONDS;
        const durationInSeconds = getNominalDurationInSeconds();
        if (!(durationInSeconds > 0)) {
            return keptBehindEndInSeconds;
        }
        const halfInSeconds = durationInSeconds / 2;
        return Math.min(keptBehindEndInSeconds,
            getNominalStartInSeconds(playheadInSeconds - halfInSeconds) - halfInSeconds);
    }

    /**
     * Append again a chunk the SourceBuffer had no room for.
     *
     * dash.js answers a QuotaExceededError by lowering the buffer targets for good,
     * stopping the scheduler, and resuming at the segment that did not fit. When
     * the error comes depends on a member's own bytes, so the members of a set
     * would schedule apart from then on. For a defended stream, the media behind
     * the playhead is cleared but for the segment at the playhead and at least
     * QUOTA_KEEP_BEHIND_IN_SECONDS, which changes nothing a request waits on, and
     * the chunk is tried again, at once and then every QUOTA_RETRY_IN_MS while
     * there is still no room.
     *
     * Meanwhile the chain holds what comes after the chunk, and the plan keeps
     * its timing: the scheduler reads the mock buffer, which credits a segment
     * from its release (DodgeBufferControllerOverride). Only the real playhead
     * can run out.
     */
    async function _appendAgainWhileNoRoom(chunk, bytes, request, isCut) {
        let isNoRoomLogged = false;
        for (let tries = 0; chunk && quotaRejected.has(chunk); tries++) {
            quotaRejected.delete(chunk);
            // At once, so that a chunk kept to be appended again later, an init segment's, has its bytes whatever
            // ends the tries.
            chunk.bytes = bytes;
            if (isCut()) {
                return;
            }
            if (tries > 0) {
                await new Promise((resolve) => setTimeout(resolve, QUOTA_RETRY_IN_MS));
                if (isCut()) {
                    return;
                }
            }
            const playheadInSeconds = playbackController.getTime();
            const behindEndInSeconds = _getQuotaClearEndInSeconds(playheadInSeconds);
            const ranges = toRangePairs(getBufferedRanges(parent));
            const canClear = ranges.length > 0 && ranges[0][0] < behindEndInSeconds;
            if (!canClear && !ranges.some(range => range[1] > playheadInSeconds) && !isNoRoomLogged) {
                // Nothing behind the playhead to clear and nothing ahead of it to play: the stream's own media will
                // make no room. dash.js's answer would lower its buffer targets for good at this member's own moment,
                // so the chain holds the segment and tries again while the plan goes on, until a seek or a switch.
                isNoRoomLogged = true;
                logger.error('The SourceBuffer has no room for ' + type + ' segment ' + chunk.index + ' with nothing ' +
                    'buffered around the playhead; holding it and trying again every ' + QUOTA_RETRY_IN_MS + ' ms');
            }
            if (canClear) {
                await parent.clearBuffers([{ start: 0, end: behindEndInSeconds }]);
            }
            await _handOverWhenIdle(() => {
                if (isCut()) {
                    return undefined;
                }
                return _handOver(chunk, () => parent.appendToBuffer(chunk, request));
            });
        }
    }

    // SourceBufferSink.abort(), which every quality switch calls, empties the sink's queue of appends without settling
    // them, and the chain waits for each append it hands over. An append handed over while the SourceBuffer is busy
    // (dash.js's pruning removes media every bufferPruningInterval) waits in that queue and could be dropped there, the
    // chain then waiting for good; handed over once the SourceBuffer is idle it begins at once, and an abort waits for
    // it to end. The check and the hand-over run in one task, so no remove begins between them. updateend ends every
    // operation of a SourceBuffer, and the sink's own appends wait for it too.
    function _handOverWhenIdle(handOver) {
        const sink = parent.getBuffer();
        const sourceBuffer = sink ? sink.getBuffer() : null;
        if (!sourceBuffer || !sourceBuffer.updating) {
            return handOver();
        }
        return new Promise((resolve) => {
            const onUpdateEnd = () => {
                if (!sourceBuffer.updating) {
                    sourceBuffer.removeEventListener('updateend', onUpdateEnd);
                    resolve();
                }
            };
            sourceBuffer.addEventListener('updateend', onUpdateEnd);
        }).then(() => _handOverWhenIdle(handOver));
    }

    /**
     * A segment the runtime fetched again after a resume, already in the buffer
     * at another representation (DodgeHandler._collectUpgrade). Appended in
     * place of the buffered copy when it is a better one, a higher bandwidth,
     * and the decoder cannot have read it yet: the bytes were downloaded either
     * way. It goes straight into the SourceBuffer, behind the releases already
     * queued, so no append event fires and the scheduler does not hear of it;
     * what it changes in the buffered time is taken back out of the mock
     * buffer once it is in, so the plan's timing stays as it was.
     *
     * The copy must also end where the next buffered segment begins.
     * Representations that do not share frame boundaries end a higher
     * representation's segment after a lower representation's next one begins,
     * and overwriting that segment's first frame takes it out of the buffer; so
     * does overwriting a first frame the hole closer moved back. While the next
     * segment is buffered that way the copy is held, and it goes in behind that
     * segment's own better copy, from the same representation.
     *
     * Caller: DodgeHandler._collectUpgrade, with a segment re-downloaded after a
     * quality switch (a "demoted" refetch whose bytes would otherwise be discarded
     * as padding). Returns whether it went into the SourceBuffer now.
     *
     * @param {Object} chunk - The whole segment.
     * @returns {Promise<boolean>} Whether it was appended now.
     */
    function appendUpgrade(chunk) {
        // sink: dash.js's SourceBufferSink (wraps the MSE SourceBuffer);
        // bufferedBandwidth: that of the copy now buffered for this index.
        const sink = parent.getBuffer();
        const bufferedCopy = chunk && chunk.representation ? appendedCopies.get(chunk.index) : undefined;
        const bufferedBandwidth = bufferedCopy ? bufferedCopy.bandwidth : undefined;
        // Drop held copies the playhead has come too close to: they can no
        // longer go in safely.
        heldUpgrades.forEach((held, index) => {
            if (!_isAheadOfDecoder(held)) {
                heldUpgrades.delete(index);
            }
        });
        // Refuse: no sink, a quality-override chunk, never appended before,
        // or not better.
        if (!sink || chunk.homeRepresentationId || bufferedBandwidth === undefined ||
                !(chunk.representation.bandwidth > bufferedBandwidth)) {
            return Promise.resolve(false);
        }
        // Refuse when the decoder may already have read this segment
        // (see _isAheadOfDecoder).
        if (!_isAheadOfDecoder(chunk)) {
            logger.debug('Kept the buffered copy of ' + type + ' segment ' + chunk.index + ': the playhead is at ' +
                playbackController.getTime().toFixed(3));
            return Promise.resolve(false);
        }
        // Hold when the next segment is from another representation or was
        // rewritten: this copy could end past that segment's start and overwrite
        // its first frame. It goes in later, right after that segment's own
        // upgrade (end of this function).
        const nextIndex = chunk.index + 1;
        const nextCopy = appendedCopies.get(nextIndex);
        if (nextCopy && (nextCopy.bandwidth !== chunk.representation.bandwidth || nextCopy.isMovedBack)) {
            const priorHeld = heldUpgrades.get(chunk.index);
            if (!priorHeld || chunk.representation.bandwidth > priorHeld.representation.bandwidth) {
                heldUpgrades.set(chunk.index, chunk);
            }
            logger.debug('Holding the better copy of ' + type + ' segment ' + chunk.index + ' until segment ' + nextIndex +
                ' is from ' + chunk.representation.id);
            return Promise.resolve(false);
        }
        // Accepted: this copy becomes the buffered one for its index.
        heldUpgrades.delete(chunk.index);
        appendedCopies.set(chunk.index, { bandwidth: chunk.representation.bandwidth, isMovedBack: false });
        const generation = appendGeneration;
        const isCut = {};
        const appended = appendChain
            // Appended straight into the sink (not via appendToBuffer),
            // so no BYTES_APPENDED event: the scheduler does not see it.
            .then(() => _handOverWhenIdle(() => {
                if (generation !== appendGeneration) {
                    return isCut;
                }
                upgradeInFlight = {
                    startInSeconds: chunk.start,
                    endInSeconds: chunk.end,
                    bufferedEndInSeconds: _getBufferedEndAtPlayhead()
                };
                return sink.append(chunk);
            }))
            .then((result) => {
                if (result === isCut) {
                    return false;
                }
                const endBeforeInSeconds = upgradeInFlight ? upgradeInFlight.bufferedEndInSeconds : NaN;
                upgradeInFlight = null;
                // Compensate: subtract what the copy added to where the buffer the level reads ends, so the level (and
                // request timing) is unchanged. Not what it added to the buffered time: a copy that starts earlier than
                // the one it replaces fills time before the playhead, which no level reads.
                const endAfterInSeconds = _getBufferedEndAtPlayhead();
                const addedInSeconds = isFinite(endBeforeInSeconds) && isFinite(endAfterInSeconds) ?
                    endAfterInSeconds - endBeforeInSeconds : 0;
                if (addedInSeconds) {
                    onUpgradeAppended(addedInSeconds);
                }
                // At warn, as dash.js logs a gap it jumps, so the default log level
                // keeps it; the playhead says how much of the segment the better copy
                // showed.
                logger.warn('Upgraded ' + type + ' segment ' + chunk.index + ' to ' + chunk.representation.id +
                    ' at playhead ' + (playbackController ? playbackController.getTime().toFixed(3) : 'NaN'));
                return true;
            })
            .catch((err) => {
                upgradeInFlight = null;
                logger.warn('Upgrade of ' + type + ' segment ' + chunk.index + ' failed: ' + (err && err.message ? err.message : err));
                return false;
            });
        appendChain = appended;
        // Now that this segment is upgraded, release the previous segment's held copy
        // if it is from the same representation (recursion: a refetch of several segments is
        // applied from the last one back).
        const heldBefore = heldUpgrades.get(chunk.index - 1);
        if (heldBefore && heldBefore.representation.bandwidth === chunk.representation.bandwidth) {
            heldUpgrades.delete(chunk.index - 1);
            appendUpgrade(heldBefore);
        }
        return appended;
    }

    /**
     * Where the buffer that runs on from the playhead ends now, bridging holes up to smallGapLimit as the gap
     * controller would; -Infinity where nothing is buffered there.
     */
    function _getBufferedEndAtPlayhead() {
        if (!playbackController) {
            return -Infinity;
        }
        const gaps = settings.get().streaming.gaps;
        const range = parent.getRangeAt(playbackController.getTime(), gaps.jumpGaps ? gaps.smallGapLimit : NaN);
        return range ? range.end : -Infinity;
    }

    /**
     * Where the buffer read as ending at `endInSeconds` ends once the hole a better copy's append leaves is bridged.
     * As the copy's first frame goes in, MSE takes the buffered copy's frames out up to the next keyframe, and the
     * copy's own frames come in one by one, so read while the append is under way, the buffer ends inside the segment
     * it replaces. A defended stream's level, which the scheduler, dash.js's dynamic ABR strategy, and the playhead
     * clock read, would fall by up to a segment for as long as the append takes, which each member's own bytes set.
     * The bridge goes to the end of what is buffered from the segment's end on, or to where the buffer ended when
     * the append began; a buffer that ends short of the segment is left as it is.
     *
     * @param {number} endInSeconds - Where the buffer at the playhead ends, holes up to `tolerance` bridged.
     * @param {number} tolerance - The largest hole bridged (NaN: none).
     * @returns {number}
     */
    function _bridgeUpgrade(endInSeconds, tolerance) {
        const slackInSeconds = isNaN(tolerance) ? 0 : tolerance;
        if (!upgradeInFlight || endInSeconds < upgradeInFlight.startInSeconds - slackInSeconds ||
                endInSeconds >= upgradeInFlight.endInSeconds) {
            return endInSeconds;
        }
        const after = parent.getRangeAt(upgradeInFlight.endInSeconds, tolerance);
        return Math.max(endInSeconds, upgradeInFlight.bufferedEndInSeconds, after ? after.end : -Infinity);
    }

    /**
     * Whether a better copy of `chunk` can go in without replacing frames the
     * decoder may have read: anywhere short of the segment's end before playback
     * begins, or resumes after a seek of the viewer's, and during playback only
     * while the playhead is UPGRADE_LEAD_IN_SECONDS or more short of the start.
     */
    function _isAheadOfDecoder(chunk) {
        if (!playbackController) {
            return true;
        }
        const playheadInSeconds = playbackController.getTime();
        if (!(playheadInSeconds < chunk.end)) {
            return false;
        }
        const playheadClock = getPlayheadClock();
        const isUnderWay = !playheadClock || playheadClock.isUnderWay();
        return !isUnderWay || playheadInSeconds <= chunk.start - UPGRADE_LEAD_IN_SECONDS;
    }

    /**
     * The media timescale of a representation's track, from its init segment,
     * once that has been seen.
     *
     * Cached per representation: parse its init segment once (from the init
     * segments cached here, or dash.js's init cache where its setting keeps one).
     */
    function _getTrackTiming(representationId) {
        if (!trackTimings.has(representationId)) {
            const init = initSegments.get(representationId) ||
                parent.getInitChunkFromCache(representationId);
            const timing = init && init.bytes ? readTrackTiming(init.bytes) : null;
            if (!timing) {
                return null;
            }
            trackTimings.set(representationId, timing);
        }
        return trackTimings.get(representationId);
    }

    /**
     * The chunk to append for a media segment: for a defended video stream
     * whose segment would start after the buffer's end by no more than the gap
     * controller's `smallGapLimit`, a copy with its first frame moved back to
     * that end; otherwise the chunk itself. The buffer level does not change
     * with it: such a hole counts as buffered already.
     *
     * Returns the chunk to append (rewritten copy or the original). Only for
     * defended video media segments with bytes.
     */
    function _closeHole(chunk) {
        if (type !== Constants.VIDEO || !isDefended() ||
                !chunk || chunk.segmentType !== HTTPRequest.MEDIA_SEGMENT_TYPE || !chunk.bytes ||
                !chunk.representation) {
            return chunk;
        }
        // sourceBuffer: the MSE SourceBuffer itself (needed for timestampOffset);
        // timing: the representation's init data.
        const sink = parent.getBuffer();
        const sourceBuffer = sink ? sink.getBuffer() : null;
        const timing = _getTrackTiming(chunk.representation.id);
        if (!sourceBuffer || !timing) {
            return chunk;
        }
        const ranges = toRangePairs(sink.getAllBufferRanges());
        // Try to close a hole first (the segment starts after the buffer's end
        // by <= smallGapLimit, default 1.5 s in dash.js).
        const closed = closeHoleBefore(chunk.bytes, {
            timescale: timing.timescale,
            defaultSampleDurationInTicks: timing.defaultSampleDurationInTicks,
            presentationOffsetInTicks: timing.presentationOffsetInTicks,
            timestampOffset: sourceBuffer.timestampOffset || 0,
            ranges,
            maxGapInSeconds: settings.get().streaming.gaps.smallGapLimit
        });
        // No hole closed: maybe the opposite case, an overlap.
        if (!closed) {
            return _shiftOverlap(chunk, timing, sourceBuffer.timestampOffset || 0, ranges);
        }
        // At warn, as dash.js logs a gap it jumps.
        logger.warn('Closed a hole of ' + closed.gapInSeconds.toFixed(6) + ' s before ' + type + ' segment ' + chunk.index +
            ' of ' + chunk.representation.id);
        // Mark the index as rewritten; append a shallow copy of the chunk with
        // the rewritten bytes (the original stays intact).
        // _appendMediaFragment recorded this index's copy before it prepared the chunk.
        appendedCopies.get(chunk.index).isMovedBack = true;
        const copy = Object.assign(Object.create(Object.getPrototypeOf(chunk)), chunk);
        copy.bytes = closed.bytes.buffer;
        return copy;
    }

    /**
     * A defended video segment from another representation than the
     * segment before it, which would begin inside the buffered range, up to
     * OVERLAP_SHIFT_MAX_IN_SECONDS before its end, with the playhead at most
     * _getOverlapLeadInSeconds() short of it and playback under way: appended
     * moved later by the overlap, to begin at the buffer's end.
     *
     * @param {Object} chunk - The media segment about to be appended.
     * @param {Object} timing - Its track's timing (`readTrackTiming`).
     * @param {number} timestampOffset - The SourceBuffer's timestampOffset.
     * @param {Array<Array<number>>} ranges - The buffered ranges.
     * @returns {Object} The chunk to append.
     */
    function _shiftOverlap(chunk, timing, timestampOffset, ranges) {
        const previousCopy = appendedCopies.get(chunk.index - 1);
        const previousBandwidth = previousCopy ? previousCopy.bandwidth : undefined;
        const playheadClock = getPlayheadClock();
        if (previousBandwidth === undefined || previousBandwidth === chunk.representation.bandwidth ||
                !playbackController || !playheadClock || !playheadClock.isUnderWay()) {
            return chunk;
        }
        const shifted = shiftToBufferEnd(chunk.bytes, {
            timescale: timing.timescale,
            defaultSampleDurationInTicks: timing.defaultSampleDurationInTicks,
            presentationOffsetInTicks: timing.presentationOffsetInTicks,
            timestampOffset,
            ranges,
            maxShiftInSeconds: OVERLAP_SHIFT_MAX_IN_SECONDS
        });
        if (!shifted || playbackController.getTime() < shifted.startInSeconds - _getOverlapLeadInSeconds()) {
            return chunk;
        }
        logger.warn('Moved ' + type + ' segment ' + chunk.index + ' of ' + chunk.representation.id + ' later by ' +
            shifted.shiftInSeconds.toFixed(6) + ' s, to begin at the buffer\'s end');
        // Recorded as in _closeHole.
        appendedCopies.get(chunk.index).isMovedBack = true;
        const copy = Object.assign(Object.create(Object.getPrototypeOf(chunk)), chunk);
        copy.bytes = shifted.bytes.buffer;
        return copy;
    }

    // How far ahead of the playhead an overlap is moved away: OVERLAP_LEAD_IN_SECONDS, or the stall threshold
    // BufferController stalls playback at where a page sets it higher.
    function _getOverlapLeadInSeconds() {
        const bufferSettings = settings.get().streaming.buffer;
        const isLowLatency = playbackController.getLowLatencyModeEnabled();
        const stallThreshold = isLowLatency ? bufferSettings.lowLatencyStallThreshold : bufferSettings.stallThreshold;
        return Math.max(OVERLAP_LEAD_IN_SECONDS, stallThreshold);
    }

    return {
        afterQueuedAppends,
        appendInitSegment,
        appendRelease,
        appendUpgrade,
        bridgeUpgrade: _bridgeUpgrade,
        cut,
        getGeneration,
        hasUpgradeInFlight,
        isCutRelease,
        reset,
        takesAppendedError
    };
}
