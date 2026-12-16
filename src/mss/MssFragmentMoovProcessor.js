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
import MssErrors from './errors/MssErrors.js';
import FactoryMaker from '../core/FactoryMaker.js';
import {
    readIsoBoxes,
    TKHD_TRACK_ENABLED,
    TKHD_TRACK_IN_MOVIE,
    TKHD_TRACK_IN_PREVIEW,
    writeAvc1,
    writeDref,
    writeEnca,
    writeEncv,
    writeFrma,
    writeFtyp,
    writeHdlr,
    writeIsoBoxes,
    writeMdhd,
    writeMp4a,
    writeMvhd,
    writeSchm,
    writeSmhd,
    writeStco,
    writeStsc,
    writeStsd,
    writeStsz,
    writeStts,
    writeTenc,
    writeTkhd,
    writeTrex,
    writeUrl,
    writeVmhd
} from '@svta/cml-iso-bmff';

// Writers of the boxes of the generated initialization segment. Container boxes (moov, trak, ...) need no writer.
const WRITE_CONFIG = {
    writers: {
        avc1: writeAvc1,
        dref: writeDref,
        enca: writeEnca,
        encv: writeEncv,
        frma: writeFrma,
        ftyp: writeFtyp,
        hdlr: writeHdlr,
        mdhd: writeMdhd,
        mp4a: writeMp4a,
        mvhd: writeMvhd,
        schm: writeSchm,
        smhd: writeSmhd,
        stco: writeStco,
        stsc: writeStsc,
        stsd: writeStsd,
        stsz: writeStsz,
        stts: writeStts,
        tenc: writeTenc,
        tkhd: writeTkhd,
        trex: writeTrex,
        url: writeUrl,
        vmhd: writeVmhd
    }
};

// Provides a transformation matrix for the video; (u,v,w) are restricted here to (0,0,1)
const UNITY_MATRIX = [
    1, 0, 0,
    0, 1, 0,
    0, 0, 1
];

/**
 * @module MssFragmentMoovProcessor
 * @ignore
 * @param {Object} config object
 */
function MssFragmentMoovProcessor(config) {
    config = config || {};
    const NALUTYPE_SPS = 7;
    const NALUTYPE_PPS = 8;
    const constants = config.constants;

    let protectionController = config.protectionController;
    let instance,
        period,
        adaptationSet,
        representation,
        contentProtection,
        timescale,
        trackId;

    function createFtypBox() {
        return {
            type: 'ftyp',
            majorBrand: 'iso6',
            minorVersion: 1, // is an informative integer for the minor version of the major brand
            compatibleBrands: ['isom', 'iso6', 'msdh'] //is a list, to the end of the box, of brands isom, iso6 and msdh
        };
    }

    function createMoovBox() {
        // moov/trak/mdia/minf
        const minf = { type: 'minf', boxes: [] };

        switch (adaptationSet.type) {
            case constants.VIDEO:
                // moov/trak/mdia/minf/vmhd
                minf.boxes.push(createVmhdBox());
                break;
            case constants.AUDIO:
                // moov/trak/mdia/minf/smhd
                minf.boxes.push(createSmhdBox());
                break;
            default:
                break;
        }

        // moov/trak/mdia/minf/dinf
        minf.boxes.push({ type: 'dinf', boxes: [createDrefBox()] });

        // moov/trak/mdia/minf/stbl
        minf.boxes.push({
            type: 'stbl',
            boxes: [
                // Create empty stts, stsc, stco and stsz boxes
                { type: 'stts', version: 0, flags: 0, entries: [] },
                { type: 'stsc', version: 0, flags: 0, entries: [] },
                { type: 'stco', version: 0, flags: 0, chunkOffset: [] },
                { type: 'stsz', version: 0, flags: 0, sampleSize: 0, entrySize: [] },
                createStsdBox()
            ]
        });

        const moov = {
            type: 'moov',
            boxes: [
                createMvhdBox(),
                {
                    type: 'trak',
                    boxes: [
                        createTkhdBox(),
                        { type: 'mdia', boxes: [createMdhdBox(), createHdlrBox(), minf] }
                    ]
                },
                { type: 'mvex', boxes: [createTrexBox()] }
            ]
        };

        if (contentProtection && protectionController) {
            let supportedKS = protectionController.getSupportedKeySystemMetadataFromContentProtection(
                contentProtection
            );
            appendProtectionSystemSpecificHeaderBoxes(moov, supportedKS);
        }

        return moov;
    }

    function getDuration() {
        // The length of the presentation (in the indicated timescale) => take duration of period.
        // A duration that cannot be determined (live) is set to 0.
        return period.duration === Infinity ? 0 : toUint(Math.round(period.duration * timescale));
    }

    function createMvhdBox() {
        return {
            type: 'mvhd',
            version: 1, // version = 1  in order to have 64bits duration value
            flags: 0,
            creationTime: 0, // the creation time of the presentation => ignore (set to 0)
            modificationTime: 0, // the most recent time the presentation was modified => ignore (set to 0)
            timescale: toUint(timescale), // the time-scale for the entire presentation => 10000000 for MSS
            duration: getDuration(),
            rate: 1.0, // 16.16 number, '1.0' = normal playback
            volume: 1.0, // 8.8 number, '1.0' = full volume
            matrix: UNITY_MATRIX,
            // indicates a value to use for the track ID of the next track to be added to this presentation
            nextTrackId: trackId + 1
        };
    }

    function createTkhdBox() {
        return {
            type: 'tkhd',
            version: 1, // version = 1  in order to have 64bits duration value
            flags: TKHD_TRACK_ENABLED | TKHD_TRACK_IN_MOVIE | TKHD_TRACK_IN_PREVIEW,
            creationTime: 0, // the creation time of the presentation => ignore (set to 0)
            modificationTime: 0, // the most recent time the presentation was modified => ignore (set to 0)
            trackId: trackId, // uniquely identifies this track over the entire life-time of this presentation
            // the duration of this track (in the timescale indicated in the Movie Header Box) => take duration of
            // period
            duration: getDuration(),
            // specifies the front-to-back ordering of video tracks; tracks with lower numbers are closer to the viewer
            // => 0 since only one video track
            layer: 0,
            alternateGroup: 0, // specifies a group or collection of tracks => ignore
            volume: 1.0, // '1.0' = full volume
            matrix: UNITY_MATRIX,
            width: toUint(representation.width), // visual presentation width
            height: toUint(representation.height) // visual presentation height
        };
    }

    function createMdhdBox() {
        return {
            type: 'mdhd',
            version: 1, // version = 1  in order to have 64bits duration value
            flags: 0,
            creationTime: 0, // the creation time of the presentation => ignore (set to 0)
            modificationTime: 0, // the most recent time the presentation was modified => ignore (set to 0)
            timescale: toUint(timescale), // the time-scale for the entire presentation
            duration: getDuration(), // the duration of this media (in the scale of the timescale)
            language: getLanguage() // declares the language code for this media
        };
    }

    function getLanguage() {
        // The mdhd box stores an ISO-639-2/T language code: three lowercase letters
        const lang = adaptationSet.lang;

        return typeof lang === 'string' && /^[a-z]{3}$/.test(lang) ? lang : 'und';
    }

    function createHdlrBox() {
        let handlerType;

        switch (adaptationSet.type) {
            case constants.VIDEO:
                handlerType = 'vide';
                break;
            case constants.AUDIO:
                handlerType = 'soun';
                break;
            default:
                handlerType = 'meta';
                break;
        }

        return {
            type: 'hdlr',
            version: 0,
            flags: 0,
            handlerType: handlerType,
            name: String(representation.id)
        };
    }

    function createVmhdBox() {
        return {
            type: 'vmhd',
            version: 0,
            flags: 1,
            // specifies a composition mode for this video track, from the following enumerated set, which may be
            // extended by derived specifications: copy = 0 copy over the existing image
            graphicsMode: 0,
            opColor: [0, 0, 0] // is a set of 3 colour values (red, green, blue) available for use by graphics modes
        };
    }

    function createSmhdBox() {
        return {
            type: 'smhd',
            version: 0,
            flags: 1,
            // is a fixed-point 8.8 number that places mono audio tracks in a stereo space; 0 is centre (the normal
            // value); full left is -1.0 and full right is 1.0.
            balance: 0
        };
    }

    function createDrefBox() {
        return {
            type: 'dref',
            version: 0,
            flags: 0,
            boxes: [
                { type: 'url ', version: 0, flags: 1 } // flags = 1 => the media data is in the same file, no location
            ]
        };
    }

    function createStsdBox() {
        const stsd = {
            type: 'stsd',
            version: 0,
            flags: 0,
            boxes: []
        };

        switch (adaptationSet.type) {
            case constants.VIDEO:
            case constants.AUDIO:
                stsd.boxes.push(createSampleEntry());
                break;
            default:
                break;
        }

        return stsd;
    }

    function createSampleEntry() {
        let codec = representation.codecs.substring(0, representation.codecs.indexOf('.'));

        switch (codec) {
            case 'avc1':
                return createAVCVisualSampleEntry(codec);
            case 'mp4a':
                return createMP4AudioSampleEntry(codec);
            default:
                throw {
                    code: MssErrors.MSS_UNSUPPORTED_CODEC_CODE,
                    message: MssErrors.MSS_UNSUPPORTED_CODEC_MESSAGE,
                    data: {
                        codec: codec
                    }
                };
        }
    }

    function createAVCVisualSampleEntry(codec) {
        const avc1 = {
            type: contentProtection ? 'encv' : 'avc1',

            // SampleEntry fields
            dataReferenceIndex: 1,

            // VisualSampleEntry fields
            width: toUint(representation.width),
            height: toUint(representation.height),
            horizResolution: 72, // 72 dpi
            vertResolution: 72, // 72 dpi
            frameCount: 1, // 1 compressed video frame per sample
            compressorName: 'AVC Coding',
            depth: 0x0018, // 0x0018 – images are in colour with no alpha.
            boxes: [createAVC1ConfigurationRecord()]
        };

        if (contentProtection) {
            // Create and add Protection Scheme Info Box
            avc1.boxes.push(createProtectionSchemeInfoBox(codec));
        }

        return avc1;
    }

    function createAVC1ConfigurationRecord() {

        let avcC = null;
        let avcCLength = 15; // length = 15 by default (0 SPS and 0 PPS)

        // First get all SPS and PPS from codecPrivateData
        let sps = [];
        let pps = [];
        let AVCProfileIndication = 0;
        let AVCLevelIndication = 0;
        let profile_compatibility = 0;

        let nalus = representation.codecPrivateData.split('00000001').slice(1);
        let naluBytes, naluType;

        for (let i = 0; i < nalus.length; i++) {
            naluBytes = hexStringtoBuffer(nalus[i]);

            naluType = naluBytes[0] & 0x1F;

            switch (naluType) {
                case NALUTYPE_SPS:
                    sps.push(naluBytes);
                    avcCLength += naluBytes.length + 2; // 2 = sequenceParameterSetLength field length
                    break;
                case NALUTYPE_PPS:
                    pps.push(naluBytes);
                    avcCLength += naluBytes.length + 2; // 2 = pictureParameterSetLength field length
                    break;
                default:
                    break;
            }
        }

        // Get profile and level from SPS
        if (sps.length > 0) {
            AVCProfileIndication = sps[0][1];
            profile_compatibility = sps[0][2];
            AVCLevelIndication = sps[0][3];
        }

        // Generate avcC buffer
        avcC = new Uint8Array(avcCLength);

        let i = 0;
        // length
        avcC[i++] = (avcCLength & 0xFF000000) >> 24;
        avcC[i++] = (avcCLength & 0x00FF0000) >> 16;
        avcC[i++] = (avcCLength & 0x0000FF00) >> 8;
        avcC[i++] = (avcCLength & 0x000000FF);
        avcC.set([0x61, 0x76, 0x63, 0x43], i); // type = 'avcC'
        i += 4;
        avcC[i++] = 1; // configurationVersion = 1
        avcC[i++] = AVCProfileIndication;
        avcC[i++] = profile_compatibility;
        avcC[i++] = AVCLevelIndication;
        avcC[i++] = 0xFF; // '11111' + lengthSizeMinusOne = 3
        avcC[i++] = 0xE0 | sps.length; // '111' + numOfSequenceParameterSets
        for (let n = 0; n < sps.length; n++) {
            avcC[i++] = (sps[n].length & 0xFF00) >> 8;
            avcC[i++] = (sps[n].length & 0x00FF);
            avcC.set(sps[n], i);
            i += sps[n].length;
        }
        avcC[i++] = pps.length; // numOfPictureParameterSets
        for (let n = 0; n < pps.length; n++) {
            avcC[i++] = (pps[n].length & 0xFF00) >> 8;
            avcC[i++] = (pps[n].length & 0x00FF);
            avcC.set(pps[n], i);
            i += pps[n].length;
        }

        return avcC;
    }

    function createMP4AudioSampleEntry(codec) {
        const mp4a = {
            type: contentProtection ? 'enca' : 'mp4a',

            // SampleEntry fields
            dataReferenceIndex: 1,

            // AudioSampleEntry fields
            channelCount: toUint(representation.audioChannels),
            sampleSize: 16,
            sampleRate: getSampleRate(),
            boxes: [createMPEG4AACESDescriptor()]
        };

        if (contentProtection) {
            // Create and add Protection Scheme Info Box
            mp4a.boxes.push(createProtectionSchemeInfoBox(codec));
        }

        return mp4a;
    }

    function getSampleRate() {
        // The samplerate field is a 16.16 number, so a sampling rate of 65536 Hz or more does not fit the field and
        // is set to 0. The decoder then uses the sampling rate of the AudioSpecificConfig in the esds box.
        const sampleRate = toUint(representation.audioSamplingRate);

        return sampleRate < 0x10000 ? sampleRate : 0;
    }

    function createMPEG4AACESDescriptor() {

        // AudioSpecificConfig (see ISO/IEC 14496-3, subpart 1) => corresponds to hex bytes contained in
        // 'codecPrivateData' field
        let audioSpecificConfig = hexStringtoBuffer(representation.codecPrivateData);

        // ESDS length = esds box header length (= 12) +
        //               ES_Descriptor header length (= 5) +
        //               DecoderConfigDescriptor header length (= 15) +
        //               decoderSpecificInfo header length (= 2) +
        //               AudioSpecificConfig length (= codecPrivateData length)
        let esdsLength = 34 + audioSpecificConfig.length;
        let esds = new Uint8Array(esdsLength);

        let i = 0;
        // esds box
        esds[i++] = (esdsLength & 0xFF000000) >> 24; // esds box length
        esds[i++] = (esdsLength & 0x00FF0000) >> 16; // ''
        esds[i++] = (esdsLength & 0x0000FF00) >> 8; // ''
        esds[i++] = (esdsLength & 0x000000FF); // ''
        esds.set([0x65, 0x73, 0x64, 0x73], i); // type = 'esds'
        i += 4;
        esds.set([0, 0, 0, 0], i); // version = 0, flags = 0
        i += 4;
        // ES_Descriptor (see ISO/IEC 14496-1 (Systems))
        esds[i++] = 0x03; // tag = 0x03 (ES_DescrTag)
        esds[i++] = 20 + audioSpecificConfig.length; // size
        esds[i++] = (trackId & 0xFF00) >> 8; // ES_ID = track_id
        esds[i++] = (trackId & 0x00FF); // ''
        esds[i++] = 0; // flags and streamPriority

        // DecoderConfigDescriptor (see ISO/IEC 14496-1 (Systems))
        esds[i++] = 0x04; // tag = 0x04 (DecoderConfigDescrTag)
        esds[i++] = 15 + audioSpecificConfig.length; // size
        esds[i++] = 0x40; // objectTypeIndication = 0x40 (MPEG-4 AAC)
        esds[i] = 0x05 << 2; // streamType = 0x05 (Audiostream)
        esds[i] |= 0 << 1; // upStream = 0
        esds[i++] |= 1; // reserved = 1
        esds[i++] = 0xFF; // buffersizeDB = undefined
        esds[i++] = 0xFF; // ''
        esds[i++] = 0xFF; // ''
        esds[i++] = (representation.bandwidth & 0xFF000000) >> 24; // maxBitrate
        esds[i++] = (representation.bandwidth & 0x00FF0000) >> 16; // ''
        esds[i++] = (representation.bandwidth & 0x0000FF00) >> 8; // ''
        esds[i++] = (representation.bandwidth & 0x000000FF); // ''
        esds[i++] = (representation.bandwidth & 0xFF000000) >> 24; // avgbitrate
        esds[i++] = (representation.bandwidth & 0x00FF0000) >> 16; // ''
        esds[i++] = (representation.bandwidth & 0x0000FF00) >> 8; // ''
        esds[i++] = (representation.bandwidth & 0x000000FF); // ''

        // DecoderSpecificInfo (see ISO/IEC 14496-1 (Systems))
        esds[i++] = 0x05; // tag = 0x05 (DecSpecificInfoTag)
        esds[i++] = audioSpecificConfig.length; // size
        esds.set(audioSpecificConfig, i); // AudioSpecificConfig bytes

        return esds;
    }

    function createProtectionSchemeInfoBox(codec) {
        return {
            type: 'sinf',
            boxes: [
                // Original Format Box => indicate codec type of the encrypted content
                { type: 'frma', dataFormat: codec },
                // Scheme Type box
                {
                    type: 'schm',
                    version: 0,
                    flags: 0,
                    schemeType: 'cenc', // 'cenc' => common encryption
                    schemeVersion: 0x00010000 // version set to 0x00010000 (Major version 1, Minor version 0)
                },
                // Scheme Information Box
                { type: 'schi', boxes: [createTrackEncryptionBox()] }
            ]
        };
    }

    function appendProtectionSystemSpecificHeaderBoxes(moov, keySystems) {
        let pssh_bytes,
            pssh,
            i;

        for (i = 0; i < keySystems.length; i += 1) {
            pssh_bytes = keySystems[i].initData;
            if (pssh_bytes) {
                // No reader is set, so the pssh box is a raw box and its bytes are copied as they are
                pssh = readIsoBoxes(pssh_bytes).find((box) => box.type === 'pssh');
                if (pssh) {
                    moov.boxes.push(pssh);
                }
            }
        }
    }

    function createTrackEncryptionBox() {
        return {
            type: 'tenc',
            version: 0,
            flags: 0,
            defaultIsProtected: 0x1,
            defaultPerSampleIvSize: 8,
            defaultKid: (contentProtection && (contentProtection.length) > 0 && contentProtection[0]['cenc:default_KID']) ?
                contentProtection[0]['cenc:default_KID'] : [0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0]
        };
    }

    function createTrexBox() {
        return {
            type: 'trex',
            version: 0,
            flags: 0,
            trackId: trackId,
            defaultSampleDescriptionIndex: 1,
            defaultSampleDuration: 0,
            defaultSampleSize: 0,
            defaultSampleFlags: 0
        };
    }

    function hexStringtoBuffer(str) {
        let buf = new Uint8Array(str.length / 2);
        let i;

        for (i = 0; i < str.length / 2; i += 1) {
            buf[i] = parseInt('' + str[i * 2] + str[i * 2 + 1], 16);
        }
        return buf;
    }

    // Returns the value as an unsigned integer, or 0 for a value that is missing or not a number
    function toUint(value) {
        return value > 0 && isFinite(value) ? Math.floor(value) : 0;
    }

    function generateMoov(rep) {
        if (!rep || !rep.adaptation) {
            return;
        }

        representation = rep;
        adaptationSet = representation.adaptation;

        period = adaptationSet.period;
        trackId = adaptationSet.index + 1;
        contentProtection = period.mpd.manifest.Period[period.index].AdaptationSet[adaptationSet.index]
            .ContentProtection;

        timescale = period.mpd.manifest.Period[period.index].AdaptationSet[adaptationSet.index].SegmentTemplate
            .timescale;

        return writeIsoBoxes([createFtypBox(), createMoovBox()], WRITE_CONFIG).buffer;
    }

    instance = {
        generateMoov: generateMoov
    };

    return instance;
}

MssFragmentMoovProcessor.__dashjs_factory_name = 'MssFragmentMoovProcessor';
export default FactoryMaker.getClassFactory(MssFragmentMoovProcessor);
