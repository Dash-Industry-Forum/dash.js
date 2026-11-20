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
 * ISO BMFF builders for the Dodge hole closer's tests (PLAY-2): enough of moof/traf/tfhd/tfdt/trun/mdat,
 * and of moov/mdhd/trex, to build the segments ffmpeg's and GPAC's DASH muxers write. They are written
 * by hand from ISO/IEC 14496-12, not with codem-isoboxer, so the tests do not check the library the
 * hole closer rewrites with against itself.
 */
import BoxParser from '../../../src/streaming/utils/BoxParser.js';

// Flags, as ISO/IEC 14496-12 names them.
const TFHD_BASE_DATA_OFFSET_PRESENT = 0x000001; // 8.8.7
const TFHD_DEFAULT_SAMPLE_DURATION_PRESENT = 0x000008;
const TFHD_DEFAULT_BASE_IS_MOOF = 0x020000;
const TRUN_DATA_OFFSET_PRESENT = 0x000001; // 8.8.8
const TRUN_SAMPLE_DURATION_PRESENT = 0x000100;
const TRUN_SAMPLE_SIZE_PRESENT = 0x000200;
const TRUN_SAMPLE_COMPOSITION_TIME_OFFSETS_PRESENT = 0x000800;

const boxParser = BoxParser({}).getInstance();

// Byte helpers: concat joins Uint8Arrays; u32/i32/u64/u16 write big-endian integers (MP4 is big-endian).
export function concat(parts) {
    const n = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) {
        out.set(p, o);
        o += p.length;
    }
    return out;
}

export function u32(v) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0);
    return b;
}

function i32(v) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, v);
    return b;
}

function u64(v) {
    const b = new Uint8Array(8);
    const view = new DataView(b.buffer);
    view.setUint32(0, Math.floor(v / 4294967296));
    view.setUint32(4, v % 4294967296);
    return b;
}

function u16(v) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v);
    return b;
}

// A plain box: 4-byte size (header included) + 4-byte type + payload.
function box(type, ...payload) {
    const body = concat(payload);
    return concat([u32(8 + body.length), new TextEncoder().encode(type), body]);
}

// A full box: a plain box whose payload starts with 1 byte version and 3 bytes flags.
export function fullBox(type, version, flags, ...payload) {
    return box(type, new Uint8Array([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...payload);
}

/**
 * One track's media segment: styp, moof(mfhd, traf(tfhd, tfdt, trun)), mdat.
 * Sample i's payload is `sizes[i]` bytes of value i + 1, so the data can be
 * checked after a rewrite. `claimTfhdFlags` sets tfhd flags without writing the
 * fields they announce, for a box that promises more than it holds; `largeMdat`
 * gives the mdat a 64-bit size.
 */
export function segment({ tfdt, tfdtVersion = 1, durations = null, defaultDuration = null, cts = null, ctsVersion = 0,
    baseDataOffset = false, dataOffset = true, extraTraf = false, extraTrafBox = null, sizes = null,
    claimTfhdFlags = 0, largeMdat = false }) {
    // Frame count from whichever per-frame array is given (3 frames by default), 3 bytes per frame by default.
    const n = (durations || cts || sizes || [1, 1, 1]).length;
    sizes = sizes || new Array(n).fill(3);
    // tfhd: track 1; optional base data offset and default duration, each announced by a flag bit.
    let tfhdFlags = TFHD_DEFAULT_BASE_IS_MOOF | claimTfhdFlags;
    const tfhdFields = [u32(1)];
    if (baseDataOffset) {
        tfhdFlags |= TFHD_BASE_DATA_OFFSET_PRESENT;
        tfhdFields.push(u64(0));
    }
    if (defaultDuration !== null) {
        tfhdFlags |= TFHD_DEFAULT_SAMPLE_DURATION_PRESENT;
        tfhdFields.push(u32(defaultDuration));
    }
    // trun entries per frame, in spec order: [duration] size [composition offset].
    let trunFlags = TRUN_SAMPLE_SIZE_PRESENT | (dataOffset ? TRUN_DATA_OFFSET_PRESENT : 0);
    if (durations) {
        trunFlags |= TRUN_SAMPLE_DURATION_PRESENT;
    }
    if (cts) {
        trunFlags |= TRUN_SAMPLE_COMPOSITION_TIME_OFFSETS_PRESENT;
    }
    const entries = [];
    for (let i = 0; i < n; i++) {
        if (durations) {
            entries.push(u32(durations[i]));
        }
        entries.push(u32(sizes[i]));
        if (cts) {
            entries.push(ctsVersion ? i32(cts[i]) : u32(cts[i]));
        }
    }
    // The moof is built twice: once to learn its size, then with data_offset = moof size + mdat header (8 or 16 bytes),
    // i.e., pointing at the first frame's bytes inside the mdat.
    const build = (offset) => {
        const trun = fullBox('trun', ctsVersion, trunFlags, u32(n), ...(dataOffset ? [i32(offset)] : []), ...entries);
        const traf = box('traf', fullBox('tfhd', 0, tfhdFlags, ...tfhdFields),
            fullBox('tfdt', tfdtVersion, 0, tfdtVersion ? u64(tfdt) : u32(tfdt)), trun, ...(extraTrafBox ? [extraTrafBox] : []));
        return box('moof', fullBox('mfhd', 0, 0, u32(7)), traf, ...(extraTraf ? [traf] : []));
    };
    const moofSize = build(0).length;
    const moof = build(moofSize + (largeMdat ? 16 : 8));
    // Frame i's bytes are all (i + 1), so tests can check the data offset still points at the right bytes.
    const payload = concat(sizes.map((s, i) => new Uint8Array(s).fill(i + 1)));
    const mdat = largeMdat ? concat([u32(1), new TextEncoder().encode('mdat'), u64(16 + payload.length), payload]) :
        box('mdat', payload);
    return concat([box('styp', new TextEncoder().encode('msdh'), u32(0)), moof, mdat]);
}

/**
 * An init segment: ftyp, moov(trak([edts(elst)], mdia(mdhd)), mvex(trex)). `edits` are the edit list's entries,
 * `{ segmentDuration, mediaTime }` each, mediaTime -1 for an empty edit.
 */
export function init({ timescale = 15360, mdhdVersion = 0, trexDuration = 0, edits = null } = {}) {
    const mdhd = mdhdVersion ?
        fullBox('mdhd', 1, 0, u64(0), u64(0), u32(timescale), u64(0), u16(0x55c4), u16(0)) :
        fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(0), u16(0x55c4), u16(0));
    const edts = edits ? [box('edts', fullBox('elst', 0, 0, u32(edits.length),
        ...edits.map((e) => concat([u32(e.segmentDuration || 0), i32(e.mediaTime), u16(1), u16(0)]))))] : [];
    return concat([box('ftyp', new TextEncoder().encode('iso6'), u32(0)),
        box('moov', box('trak', ...edts, box('mdia', mdhd)),
            box('mvex', fullBox('trex', 0, 0, u32(1), u32(1), u32(trexDuration), u32(0), u32(0))))]);
}

/**
 * A media segment as dash.js's own parser reads it: the decode time, each sample's decode time,
 * presentation time and duration, the moof's size, and each sample's payload where the run's data
 * offset puts it.
 *
 * @param {Uint8Array} bytes
 */
export function read(bytes) {
    const buffer = bytes.slice().buffer;
    const isoFile = boxParser.parse(buffer);
    const samples = boxParser.getSamplesInfo(buffer).sampleList;
    return {
        tfdt: isoFile.getBox('tfdt').baseMediaDecodeTime,
        moofSize: isoFile.getBox('moof').size,
        dts: samples.map((s) => s.dts),
        pts: samples.map((s) => s.cts),
        durations: samples.map((s) => s.duration),
        payloads: samples.map((s) => Array.from(bytes.subarray(s.offset, s.offset + s.size)))
    };
}
