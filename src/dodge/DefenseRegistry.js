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

import { getDodgeDebug } from './utils/PlayerServices.js';
import FactoryMaker from '../core/FactoryMaker.js';
import { computeMaxNoPad } from './plan/CyclePlan.js';
import {
    checkAlternateInits,
    checkDataCycleFields,
    checkPrefetchBursts,
    checkRangeContiguity,
    computeDataCycleFull,
    isValidExtendedManifest
} from './manifest/ExtendedManifestValidator.js';

/**
 * Singleton that stores and provides access to extended manifests for the
 * lifetime of a media session. Validation is ExtendedManifestValidator's; what
 * a stream's plan implies is CyclePlan's.
 */
function DefenseRegistry() {

    const context = this.context;

    let instance,
        logger,
        manifestData,
        // dodge.strictMode as it was when the extended manifest was accepted.
        strictModeAtLoad;

    function setup() {
        logger = getDodgeDebug(context).getLogger(instance);
        manifestData = [];
    }

    // Discard all manifest data currently stored.
    function reset() {
        manifestData = [];
        strictModeAtLoad = undefined;
    }

    /**
     * Record the strict mode the defense set was accepted under; reset() drops it with the set.
     * @param {false|string} mode - An accepted dodge.strictMode value.
     */
    function setStrictModeAtLoad(mode) {
        strictModeAtLoad = mode;
    }

    /**
     * @returns {false|string|undefined} The strict mode the defense set was accepted under, undefined before one is.
     */
    function getStrictModeAtLoad() {
        return strictModeAtLoad;
    }

    /**
     * Return true if at least one extended manifest has been stored.
     * @returns {boolean}
     */
    function hasContent() {
        return manifestData.length > 0;
    }

    /**
     * Validate and store an extended manifest.
     * @param {Object} content - The parsed extended manifest JSON object.
     * @returns {boolean} True if the extended manifest was accepted.
     */
    function addExtendedManifest(content) {
        if (!isValidExtendedManifest(content, logger)) {
            return false;
        }

        logger.info('Extended manifest accepted');
        manifestData.push(content);

        return true;
    }

    /**
     * Find the first stream entry whose `label` matches the given label across
     * all registered extended manifests. If `periodIndex` is provided, streams
     * with a `period` field only match when `period === periodIndex`; streams
     * without a `period` field match any period.
     * @param {string} label - The representation ID to search for.
     * @param {number|null} [periodIndex] - Optional period index for multi-period MPDs.
     * @returns {Object|null} The matching stream entry, or null if not found.
     */
    function getDefendedStreamInfo(label, periodIndex = null) {
        for (let i = 0; i < manifestData.length; i++) {
            const manifest = manifestData[i];

            for (let j = 0; j < manifest['streams'].length; j++) {
                const stream = manifest['streams'][j];

                if (label !== stream['label']) {
                    continue;
                }

                // When the stream has a `period` field and a periodIndex was
                // supplied, they must match. A stream without one matches any
                // period, as a single-period source needs; where the MPD has
                // several, the manifest gates refuse it (rejectIfManifestMismatch).
                if (periodIndex !== null && stream['period'] !== undefined && stream['period'] !== null) {
                    if (stream['period'] !== periodIndex) {
                        continue;
                    }
                }

                return stream;
            }
        }

        return null;
    }

    /**
     * Every stored stream entry, across all registered extended manifests, in
     * registration order. Used by the load-time cross-check against the MPD,
     * which has to walk the entries rather than look them up by label.
     *
     * @returns {Array<Object>} The stream entries, by reference.
     */
    function getAllStreams() {
        const streams = [];
        for (let i = 0; i < manifestData.length; i++) {
            for (let j = 0; j < manifestData[i]['streams'].length; j++) {
                streams.push(manifestData[i]['streams'][j]);
            }
        }
        return streams;
    }

    /**
     * Clones of `cycles`, each checked as a data cycle of `stream`, and then by `check` where one is given; null at
     * the first that fails. The checks run on the clones, so a batch refused part way leaves the stream as it was.
     * @param {Object} stream - The stream the cycles are for.
     * @param {Array} cycles - The data cycles.
     * @param {function(Object, number): boolean} [check] - A further check of a clone and its position.
     * @returns {Array|null}
     */
    function _cloneCheckedCycles(stream, cycles, check) {
        const batch = [];
        for (let i = 0; i < cycles.length; i++) {
            const clone = Object.assign({}, cycles[i]);
            if (Array.isArray(clone.buffer)) {
                clone.buffer = clone.buffer.slice();
            }
            if (!checkDataCycleFields(stream['label'], clone, i, logger) || (check && !check(clone, i))) {
                return null;
            }
            batch.push(clone);
        }
        return batch;
    }

    /**
     * Append data cycles to a progressive stream at runtime. The append is
     * atomic and self-contained:
     *
     *  - The stream must exist and have `progressive: true` (a finalized or
     *    non-progressive stream cannot be appended to).
     *  - Every cycle is structurally validated; on any failure, the stream is
     *    left untouched and false is returned.
     *  - `full` flags are computed over the batch alone, starting from an empty
     *    pending set, and any selective buffer array may only reference indices
     *    the batch names, so a segment's last cycle must be in the batch that
     *    releases it. An index the batch leaves unflushed is carried
     *    (`stream.pendingIndices`, which validation sets on every progressive
     *    stream) for a later batch to flush.
     *
     * On success, the cycles are appended (with correct `full` flags), maxNoPad
     * is recomputed, and true is returned. Because getDefendedStreamInfo returns
     * the stored stream by reference and DodgeDashHandlerOverride re-reads it on
     * every request, the appended cycles are visible to the next
     * getNextSegmentRequest with no further modifications.
     *
     * @param {string} label - The stream label (representation ID).
     * @param {number|null} periodIndex - Optional period index for multi-period MPDs.
     * @param {Array} cycles - The data cycles to append.
     * @returns {boolean} True if the batch was accepted and appended.
     */
    function appendDataCycles(label, periodIndex, cycles) {
        if (!Array.isArray(cycles) || cycles.length === 0) {
            return false;
        }

        const stream = getDefendedStreamInfo(label, periodIndex === undefined ? null : periodIndex);
        if (!stream) {
            logger.error('appendDataCycles: no stream found for label ' + label + ', period ' + periodIndex);
            return false;
        }
        if (!stream['progressive']) {
            logger.error('appendDataCycles: stream ' + label + ' is not progressive (already finalized or never progressive)');
            return false;
        }

        const batch = _cloneCheckedCycles(stream, cycles);
        if (!batch || !checkAlternateInits(stream, batch, logger)) {
            return false;
        }

        // full is computed over the batch alone. An index may be left for a
        // later batch to flush, but its last cycle must be in the batch that
        // flushes it.
        const carry = { pending: new Set(), flushed: new Set() };
        if (!computeDataCycleFull(batch, true, stream['label'], logger, carry)) {
            return false;
        }

        if (!checkRangeContiguity(batch, stream['label'], false, logger)) {
            return false;
        }

        // A buffer directive in this batch can release a segment an earlier batch
        // started, so the distance is checked over the stream as it is extended.
        if (stream['prefetchBursts'] !== undefined &&
                !checkPrefetchBursts(stream['data'].concat(batch), stream['prefetchBursts'], stream['label'], logger)) {
            return false;
        }

        // Commit. Already-consumed cycles are never touched.
        for (let i = 0; i < batch.length; i++) {
            stream['data'].push(batch[i]);
        }
        stream.maxNoPad = computeMaxNoPad(stream['data']);
        const pending = new Set(stream.pendingIndices);
        carry.flushed.forEach((idx) => pending.delete(idx));
        carry.pending.forEach((idx) => pending.add(idx));
        stream.pendingIndices = pending;
        return true;
    }

    /**
     * Finalize a progressive stream: append optional trailing padding cycles,
     * clear the `progressive` flag, and recompute maxNoPad. After this, the
     * override finishes (rather than stalls) when it runs off the end of the
     * data. Trailing cycles MUST be padding cycles: they are never assembled
     * (`full` is always false) and never introduce flushable indices, so
     * appending them cannot disturb any earlier cycle's `full` flag. To
     * append a final batch of real content, call appendDataCycles first,
     * then finalizeStream with only the trailing padding.
     *
     * @param {string} label - The stream label (representation ID).
     * @param {number|null} periodIndex - Optional period index for multi-period MPDs.
     * @param {Array} [paddingCycles] - Trailing padding cycles to append.
     * @returns {boolean} True if the stream was finalized.
     */
    function finalizeStream(label, periodIndex, paddingCycles = []) {
        if (!Array.isArray(paddingCycles)) {
            return false;
        }

        const stream = getDefendedStreamInfo(label, periodIndex === undefined ? null : periodIndex);
        if (!stream) {
            logger.error('finalizeStream: no stream found for label ' + label + ', period ' + periodIndex);
            return false;
        }
        if (!stream['progressive']) {
            logger.error('finalizeStream: stream ' + label + ' is not progressive (already finalized or never progressive)');
            return false;
        }

        if (stream.pendingIndices.size > 0) {
            logger.error('finalizeStream: stream ' + label + ' leaves segment index(es) ' +
                Array.from(stream.pendingIndices).join(', ') + ' unbuffered; every segment index must be flushed');
            return false;
        }

        const batch = _cloneCheckedCycles(stream, paddingCycles, (clone, i) => {
            if (clone.padding !== true) {
                logger.error('finalizeStream: trailing cycle at index ' + i + ' must be a padding cycle');
                return false;
            }
            return true;
        });
        if (!batch) {
            return false;
        }
        batch.forEach((clone) => {
            clone.full = false;
        });

        for (let i = 0; i < batch.length; i++) {
            stream['data'].push(batch[i]);
        }
        stream['progressive'] = false;
        stream.maxNoPad = computeMaxNoPad(stream['data']);
        return true;
    }

    instance = {
        addExtendedManifest,
        appendDataCycles,
        finalizeStream,
        getAllStreams,
        getDefendedStreamInfo,
        getStrictModeAtLoad,
        hasContent,
        reset,
        setStrictModeAtLoad
    };

    setup();

    return instance;
}

DefenseRegistry.__dashjs_factory_name = 'DefenseRegistry';
export default FactoryMaker.getSingletonFactory(DefenseRegistry);

// The defense generator's tests check that its validator and the runtime's accept the same extended manifests, and
// import the runtime's from here.
export { isValidExtendedManifest } from './manifest/ExtendedManifestValidator.js';
