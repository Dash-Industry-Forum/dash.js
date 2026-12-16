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
import DashJSError from '../streaming/vo/DashJSError.js';
import MssErrors from './errors/MssErrors.js';

import Events from '../streaming/MediaPlayerEvents.js';
import FactoryMaker from '../core/FactoryMaker.js';
import {
    beginIsoBox,
    beginIsoFullBox,
    createUuidReader,
    endIsoBox,
    findIsoBox,
    readIsoBoxes,
    readTfdt,
    readTfhd,
    readTrun,
    readUint16,
    readUint24,
    readUint32,
    readUint8,
    readWideUint,
    seekIsoBox,
    TFHD_BASE_DATA_OFFSET_PRESENT,
    TFHD_DEFAULT_BASE_IS_MOOF,
    TRUN_DATA_OFFSET_PRESENT,
    writeBytes,
    writeIsoBox,
    writeIsoBoxes,
    writeTfdt,
    writeTfhd,
    writeTrun,
    writeUint32,
    writeUint8,
    writeWideUint
} from '@svta/cml-iso-bmff';

// User types of the Smooth Streaming specific boxes, which are uuid boxes
const TFXD_USER_TYPE = '6d1d9b05-42d5-44e6-80e2-141daff757b2';
const TFRF_USER_TYPE = 'd4807ef2-ca39-4695-8e54-26cb9e46a79f';
const SEPIFF_USER_TYPE = 'a2394f52-5a9b-4f14-a244-6c427c648df4';

// The tfxd box is only removed from the fragment, so its fields are not read
function readTfxd(cursor, userType) {
    return { type: 'uuid', userType };
}

function readTfrf(cursor, userType) {
    const version = readUint8(cursor);
    const flags = readUint24(cursor);
    const size = version === 1 ? 8 : 4;
    const fragmentCount = readUint8(cursor);
    const entries = [];

    for (let i = 0; i < fragmentCount; i++) {
        entries.push({
            fragmentAbsoluteTime: readWideUint(cursor, size),
            fragmentDuration: readWideUint(cursor, size)
        });
    }

    return { type: 'uuid', userType, version, flags, entries };
}

// Sample Encryption PIFF box. The box has the fields of a senc box, they are kept as bytes in the data field.
function readSepiff(cursor, userType) {
    const { view, pos, end } = cursor;
    const flags = readUint32(cursor) & 0xFFFFFF;
    const sampleCount = readUint32(cursor);
    let subsampleCounts = null;

    if (flags & 1) {
        cursor.pos += 1; // IV_size
    }
    if (flags & 2) {
        // Sub-sample encryption => get the number of sub-samples of each sample
        subsampleCounts = [];
        for (let i = 0; i < sampleCount; i++) {
            cursor.pos += 8; // InitializationVector
            const subsampleCount = readUint16(cursor);
            // 6 = 2 (BytesOfClearData field size) + 4 (BytesOfEncryptedData field size)
            cursor.pos += 6 * subsampleCount;
            subsampleCounts.push(subsampleCount);
        }
    }

    return {
        type: 'uuid',
        userType,
        flags,
        sampleCount,
        subsampleCounts,
        data: new Uint8Array(view.buffer, view.byteOffset + pos, end - pos)
    };
}

function readSaio(cursor) {
    const version = readUint8(cursor);
    const flags = readUint24(cursor);
    const size = version === 1 ? 8 : 4;
    let auxInfoType,
        auxInfoTypeParameter;

    if (flags & 1) {
        auxInfoType = readUint32(cursor);
        auxInfoTypeParameter = readUint32(cursor);
    }

    const entryCount = readUint32(cursor);
    const offsets = [];

    for (let i = 0; i < entryCount; i++) {
        offsets.push(readWideUint(cursor, size));
    }

    return { type: 'saio', version, flags, auxInfoType, auxInfoTypeParameter, offsets };
}

function writeSaio(cursor, box) {
    const size = box.version === 1 ? 8 : 4;
    const start = beginIsoFullBox(cursor, 'saio', box.version, box.flags);

    if (box.flags & 1) {
        writeUint32(cursor, box.auxInfoType);
        writeUint32(cursor, box.auxInfoTypeParameter);
    }
    writeUint32(cursor, box.offsets.length);
    for (let i = 0; i < box.offsets.length; i++) {
        writeWideUint(cursor, box.offsets[i], size);
    }
    endIsoBox(cursor, start);
}

// Writes a saiz box with no aux_info_type, as created by createSaizBox()
function writeSaiz(cursor, box) {
    const start = beginIsoFullBox(cursor, 'saiz', box.version, box.flags);

    writeUint8(cursor, box.defaultSampleInfoSize);
    writeUint32(cursor, box.sampleCount);
    if (box.defaultSampleInfoSize === 0) {
        writeBytes(cursor, box.sampleInfoSizes);
    }
    endIsoBox(cursor, start);
}

// Writes a senc box from the fields of a sepiff box
function writeSenc(cursor, box) {
    const start = beginIsoBox(cursor, 'senc');

    writeBytes(cursor, box.data);
    endIsoBox(cursor, start);
}

// Boxes with no reader are kept as they are (raw boxes), boxes with no writer are copied as they are
const READ_CONFIG = {
    readers: {
        saio: readSaio,
        tfdt: readTfdt,
        tfhd: readTfhd,
        trun: readTrun,
        uuid: createUuidReader({
            [TFXD_USER_TYPE]: readTfxd,
            [TFRF_USER_TYPE]: readTfrf,
            [SEPIFF_USER_TYPE]: readSepiff
        })
    }
};

const WRITE_CONFIG = {
    writers: {
        saio: writeSaio,
        saiz: writeSaiz,
        senc: writeSenc,
        tfdt: writeTfdt,
        tfhd: writeTfhd,
        trun: writeTrun
    }
};

/**
 * @module MssFragmentMoofProcessor
 * @ignore
 * @param {Object} config object
 */
function MssFragmentMoofProcessor(config) {

    config = config || {};
    let instance,
        type,
        logger;
    const dashMetrics = config.dashMetrics;
    const playbackController = config.playbackController;
    const errorHandler = config.errHandler;
    const eventBus = config.eventBus;
    const debug = config.debug;

    function setup() {
        logger = debug.getLogger(instance);
        type = '';
    }

    function processTfrf(request, tfrf, tfdt, streamProcessor) {
        const representationController = streamProcessor.getRepresentationController();
        const representation = representationController.getCurrentRepresentation();

        const manifest = representation.adaptation.period.mpd.manifest;
        const adaptation = manifest.Period[representation.adaptation.period.index]
            .AdaptationSet[representation.adaptation.index];
        const timescale = adaptation.SegmentTemplate.timescale;

        type = streamProcessor.getType();

        // Process tfrf only for live streams or start-over static streams (timeShiftBufferDepth > 0)
        if (manifest.type !== 'dynamic' && !manifest.timeShiftBufferDepth) {
            return;
        }

        if (!tfrf) {
            errorHandler.error(new DashJSError(MssErrors.MSS_NO_TFRF_CODE, MssErrors.MSS_NO_TFRF_MESSAGE));
            return;
        }

        // Get adaptation's segment timeline (always a SegmentTimeline in Smooth Streaming use case)
        const segments = adaptation.SegmentTemplate.SegmentTimeline.S;
        const entries = tfrf.entries;
        let entry,
            segmentTime,
            range;
        let segment = null;
        let t = 0;
        let endTime;
        let availabilityStartTime = null;

        if (entries.length === 0) {
            return;
        }

        // Consider only first tfrf entry (to avoid pre-condition failure on fragment info requests)
        entry = entries[0];

        // In case of start-over streams, check if we have reached end of original manifest duration
        // (set in timeShiftBufferDepth)
        // => then do not update anymore timeline
        if (manifest.type === 'static') {
            // Get first segment time
            segmentTime = segments[0].tManifest ? parseFloat(segments[0].tManifest) : segments[0].t;
            if (entry.fragmentAbsoluteTime > (segmentTime + (manifest.timeShiftBufferDepth * timescale))) {
                return;
            }
        }

        // logger.debug('entry - t = ', (entry.fragmentAbsoluteTime / timescale));

        // Get last segment time
        segmentTime = segments[segments.length - 1].tManifest
            ? parseFloat(segments[segments.length - 1].tManifest)
            : segments[segments.length - 1].t;
        // logger.debug('Last segment - t = ', (segmentTime / timescale));

        // Check if we have to append new segment to timeline
        if (entry.fragmentAbsoluteTime <= segmentTime) {
            // Update DVR window range => set range end to end time of current segment
            range = {
                start: segments[0].t / timescale,
                end: (tfdt.baseMediaDecodeTime / timescale) + request.duration
            };

            updateDVR(request.mediaType, range, streamProcessor.getStreamInfo().manifestInfo);
            return;
        }

        // logger.debug('Add new segment - t = ', (entry.fragmentAbsoluteTime / timescale));
        segment = {};
        segment.t = entry.fragmentAbsoluteTime;
        segment.d = entry.fragmentDuration;
        // If timestamps starts at 0 relative to 1st segment (dynamic to static) then update segment time
        if (segments[0].tManifest) {
            segment.t -= parseFloat(segments[0].tManifest) - segments[0].t;
            segment.tManifest = entry.fragmentAbsoluteTime;
        }

        // Patch previous segment duration
        let lastSegment = segments[segments.length - 1];
        if (lastSegment.t + lastSegment.d !== segment.t) {
            logger.debug('Patch segment duration - t = ', lastSegment.t + ', d = ' + lastSegment.d + ' => ' + (segment.t - lastSegment.t));
            lastSegment.d = segment.t - lastSegment.t;
        }

        segments.push(segment);

        // In case of static start-over streams, update content duration
        if (manifest.type === 'static') {
            if (type === 'video') {
                segment = segments[segments.length - 1];
                endTime = (segment.t + segment.d) / timescale;
                if (endTime > representation.adaptation.period.duration) {
                    eventBus.trigger(Events.MANIFEST_VALIDITY_CHANGED, { sender: this, newDuration: endTime });
                }
            }
            return;
        } else {
            // In case of live streams, update segment timeline according to DVR window
            if (manifest.timeShiftBufferDepth && manifest.timeShiftBufferDepth > 0) {
                // Get timestamp of the last segment
                segment = segments[segments.length - 1];
                t = segment.t;

                // Determine the segments' availability start time
                availabilityStartTime = (t - (manifest.timeShiftBufferDepth * timescale)) / timescale;

                // Remove segments prior to availability start time
                segment = segments[0];
                endTime = (segment.t + segment.d) / timescale;
                while (segments.length > 0 && endTime < availabilityStartTime) {
                    // Check if not currently playing the segment to be removed
                    if (!playbackController.isPaused() && playbackController.getTime() < endTime) {
                        break;
                    }
                    // logger.debug('Remove segment  - t = ' + (segment.t / timescale));
                    segments.splice(0, 1);
                    if (segments.length === 0) {
                        break;
                    }
                    segment = segments[0];
                    endTime = (segment.t + segment.d) / timescale;
                }
            }

            // Update DVR window range => set range end to end time of current segment
            if (segments.length > 0) {
                range = {
                    start: segments[0].t / timescale,
                    end: (tfdt.baseMediaDecodeTime / timescale) + request.duration
                };

                updateDVR(type, range, streamProcessor.getStreamInfo().manifestInfo);
            }
        }

    }

    function updateDVR(type, range, manifestInfo) {
        if (type !== 'video' && type !== 'audio') {
            return;
        }
        const dvrInfos = dashMetrics.getCurrentDVRInfo(type);
        if (!dvrInfos || (range.end > dvrInfos.range.end)) {
            logger.debug('Update DVR range: [' + range.start + ' - ' + range.end + ']');
            dashMetrics.addDVRInfo(type, playbackController.getTime(), manifestInfo, range);
            playbackController.updateCurrentTime(type);
        }
    }

    function getChildBox(parent, type) {
        return parent.boxes.find((box) => box.type === type);
    }

    function getUuidBox(parent, userType) {
        return parent.boxes.find((box) => box.type === 'uuid' && box.userType === userType);
    }

    function createTfdtBox(request) {
        return {
            type: 'tfdt',
            version: 1,
            flags: 0,
            baseMediaDecodeTime: Math.floor(request.startTime * request.timescale) || 0
        };
    }

    // Create Sample Auxiliary Information Offsets Box box (saio)
    function createSaioBox() {
        return {
            type: 'saio',
            version: 0,
            flags: 0,
            offsets: [0]
        };
    }

    // Create Sample Auxiliary Information Sizes Box box (saiz)
    function createSaizBox(sepiff) {
        const saiz = {
            type: 'saiz',
            version: 0,
            flags: 0,
            sampleCount: sepiff.sampleCount,
            defaultSampleInfoSize: 0,
            sampleInfoSizes: []
        };

        if (sepiff.subsampleCounts) {
            // Sub-sample encryption => set sample_info_size for each sample
            for (let i = 0; i < sepiff.sampleCount; i += 1) {
                // 10 = 8 (InitializationVector field size) + 2 (subsample_count field size)
                // 6 = 2 (BytesOfClearData field size) + 4 (BytesOfEncryptedData field size)
                saiz.sampleInfoSizes[i] = 10 + (6 * sepiff.subsampleCounts[i]);
            }
        } else {
            // No sub-sample encryption => set default sample_info_size = InitializationVector field size (8)
            saiz.defaultSampleInfoSize = 8;
        }

        return saiz;
    }

    function convertFragment(e, streamProcessor) {
        // e.request contains request description object
        // e.response contains fragment bytes
        const boxes = readIsoBoxes(e.response, READ_CONFIG);
        const moof = findIsoBox(boxes, (box) => box.type === 'moof');
        const traf = getChildBox(moof, 'traf');

        // Update track_Id in tfhd box
        const tfhd = getChildBox(traf, 'tfhd');
        tfhd.trackId = e.request.representation.mediaInfo.index + 1;

        // Add tfdt box
        let tfdt = getChildBox(traf, 'tfdt');
        if (!tfdt) {
            tfdt = createTfdtBox(e.request);
            traf.boxes.splice(traf.boxes.indexOf(tfhd) + 1, 0, tfdt);
        }

        const trun = getChildBox(traf, 'trun');

        // Process tfrf box, then remove tfxd and tfrf boxes
        // The tfxd box provides absolute timestamp but we take the segment start time for tfdt
        processTfrf(e.request, getUuidBox(traf, TFRF_USER_TYPE), tfdt, streamProcessor);
        traf.boxes = traf.boxes.filter((box) => {
            return !(box.type === 'uuid' && (box.userType === TFXD_USER_TYPE || box.userType === TFRF_USER_TYPE));
        });

        // If protected content in PIFF1.1 format (sepiff box = Sample Encryption PIFF)
        // => convert sepiff box it into a senc box
        // => create saio and saiz boxes (if not already present)
        const sepiff = getUuidBox(traf, SEPIFF_USER_TYPE);
        if (sepiff) {
            traf.boxes[traf.boxes.indexOf(sepiff)] = { type: 'senc', data: sepiff.data };

            if (!getChildBox(traf, 'saio')) {
                traf.boxes.push(createSaioBox(), createSaizBox(sepiff));
            }
        }

        tfhd.flags &= ~TFHD_BASE_DATA_OFFSET_PRESENT; // set tfhd.base-data-offset-present to false
        tfhd.flags |= TFHD_DEFAULT_BASE_IS_MOOF; // set tfhd.default-base-is-moof to true
        trun.flags |= TRUN_DATA_OFFSET_PRESENT; // set trun.data-offset-present to true

        // Update trun.data_offset field that corresponds to first data byte (inside mdat box)
        // The size of the moof box does not depend on the value of the field, so the moof box is written once to get
        // its size
        trun.dataOffset = 0;
        const moofBytes = writeIsoBox(moof, WRITE_CONFIG);
        trun.dataOffset = moofBytes.length + 8;

        // Update saio box offset field according to new senc box offset
        const saio = getChildBox(traf, 'saio');
        const senc = saio && saio.offsets.length > 0 ? seekIsoBox(moofBytes, ['moof', 'traf', 'senc']) : null;
        if (senc) {
            // Set offset from begin fragment to the first IV field in senc box
            saio.offsets[0] = senc.start + 16; // 16 = box header (12) + sample_count field size (4)
        }

        // Write transformed/processed fragment into request reponse data
        e.response = writeIsoBoxes(boxes, WRITE_CONFIG).buffer;
    }

    function updateSegmentList(e, streamProcessor) {
        // e.request contains request description object
        // e.response contains fragment bytes
        if (!e.response) {
            throw new Error('e.response parameter is missing');
        }

        const boxes = readIsoBoxes(e.response, READ_CONFIG);
        const traf = findIsoBox(boxes, (box) => box.type === 'traf');
        const tfdt = getChildBox(traf, 'tfdt') || createTfdtBox(e.request);

        processTfrf(e.request, getUuidBox(traf, TFRF_USER_TYPE), tfdt, streamProcessor);
    }

    function getType() {
        return type;
    }

    instance = {
        convertFragment,
        updateSegmentList,
        getType
    };

    setup();
    return instance;
}

MssFragmentMoofProcessor.__dashjs_factory_name = 'MssFragmentMoofProcessor';
export default FactoryMaker.getClassFactory(MssFragmentMoofProcessor);
