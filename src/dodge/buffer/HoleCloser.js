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

// Already a dash.js dependency (BoxParser, the MSS module); it parses MP4 boxes into
// objects with named fields and writes them back (isoFile.write()), recomputing sizes.
import ISOBoxer from 'codem-isoboxer';

/**
 * Closing a hole in the video buffer before the decoder reaches it.
 *
 * Encodes at different qualities do not share frame boundaries, so a segment
 * that follows one from another quality can start a few frames after the buffer
 * ends. Some browsers (e.g., Chrome) do not read across holes longer than a
 * couple of frames; instead, they wait for a seek, and the seek holds the
 * playhead for >100ms, including sound, while the pipeline restarts. A segment
 * that would start after the buffer's end therefore has its first frame moved
 * back to that end before it is appended: its decode time earlier and its duration
 * longer by the hole. Every other frame keeps its time, so sound and picture stay
 * in step, and the frame simply shows a little early, where the previous one
 * would otherwise have been held. The bytes on the wire are untouched.
 */

// ISO/IEC 14496-12 8.8.8: the run carries a duration for each sample.
// Bit 0x100 of trun.flags: each trun entry has its own sample_duration
// (else tfhd's or trex's default applies).
const TRUN_SAMPLE_DURATION_PRESENT = 0x000100;

// Parses bytes into codem-isoboxer's tree; null when the bytes are not a complete, readable MP4.
function _parse(data) {
    // The parser needs an ArrayBuffer of exactly the segment; a Uint8Array may be a view into a larger buffer.
    const buffer = data instanceof ArrayBuffer
        ? data
        : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    try {
        const isoFile = ISOBoxer.parseBuffer(buffer);
        // _incomplete: the last box's size runs past the end of the data (a truncated segment).
        return isoFile._incomplete ? null : isoFile;
    } catch (e) {
        // A box whose fields run past its end (appended as it came).
        return null;
    }
}

// Parses a media segment to be rewritten; null also where a box came with a 64-bit size (size 1, its real size
// following as largesize): codem-isoboxer writes every box size in 32 bits, so such a box would come out shorter and
// move the data after it.
function _parseForRewrite(data) {
    const isoFile = _parse(data);
    return isoFile && !isoFile.boxes.some((box) => box.size === 1) ? isoFile : null;
}

// A frame's duration where the trun carries none per frame: tfhd's default, else trex's (from the init).
function _getDefaultDurationInTicks(tfhd, opts) {
    return tfhd.default_sample_duration !== undefined ? tfhd.default_sample_duration :
        opts.defaultSampleDurationInTicks;
}

// Where the browser places a presentation time, in SourceBuffer seconds: the edit list's media time taken out, the
// SourceBuffer's timestampOffset added.
function _toBufferSeconds(presentationInTicks, opts) {
    return (presentationInTicks - (opts.presentationOffsetInTicks || 0)) / opts.timescale + opts.timestampOffset;
}

/**
 * The media timescale, trex's default sample duration, and the edit list's
 * media time (the offset taken out of every presentation time) of an init
 * segment's first track.
 *
 * Called once per representation's init segment (cached by the caller);
 * the result feeds both functions below.
 *
 * @param {ArrayBuffer|Uint8Array} data - An initialization segment.
 * @returns {{timescale: number, defaultSampleDurationInTicks: (number|null), presentationOffsetInTicks: number}|null}
 *          null also for an edit list that opens with an empty edit or has more than one entry.
 */
export function readTrackTiming(data) {
    const isoFile = _parse(data);
    // fetch() returns the first box of that type anywhere in the tree (DASH inits carry one track).
    const mdhd = isoFile && isoFile.fetch('mdhd');
    if (!mdhd) {
        return null;
    }
    const elst = isoFile.fetch('elst');
    const edits = elst ? elst.entries : [];
    // Only "no edit list" or "one edit with a media_time >= 0" are handled; media_time -1 is an empty edit
    // (a delay before the track starts), which browsers apply differently. null makes the caller skip closing.
    if (edits.length > 1 || (edits.length === 1 && edits[0].media_time < 0)) {
        return null;
    }
    const trex = isoFile.fetch('trex');
    return {
        timescale: mdhd.timescale,
        // 0 or missing becomes null, so callers fall back to tfhd's default or refuse.
        defaultSampleDurationInTicks: (trex && trex.default_sample_duration) || null,
        presentationOffsetInTicks: edits.length ? edits[0].media_time : 0
    };
}

/**
 * Move a media segment that would begin inside a buffered range later, every
 * frame by the same amount, so that it begins at that range's end: the
 * overlap a quality overwrite brings where the next quality's segments start
 * earlier. The frames keep their durations and their order; the segment shows up to
 * `maxShiftInSeconds` late, and the next one, which is not moved, begins that much
 * before its end. The data does not move, since no box changes size.
 *
 * The opposite case to closeHoleBefore: the new segment starts BEFORE the buffer's
 * end (overlap), so it is delayed as a whole by rewriting tfdt alone. Used only after
 * a quality overwrite, once playback has begun.
 *
 * @param {ArrayBuffer|Uint8Array} data - One media segment of one track.
 * @param {Object} opts
 * @param {number} opts.timescale - The track's media timescale (`readTrackTiming`).
 * @param {number} opts.timestampOffset - The SourceBuffer's timestampOffset, in seconds.
 * @param {Array<Array<number>>} opts.ranges - The SourceBuffer's buffered ranges, as [start, end] in seconds.
 * @param {number} opts.maxShiftInSeconds - The widest overlap to move away.
 * @param {number} [opts.defaultSampleDurationInTicks] - trex's default, used when neither the trun nor the tfhd
 *        carries one.
 * @param {number} [opts.presentationOffsetInTicks] - The edit list's media time (`readTrackTiming`).
 * @returns {{bytes: Uint8Array, startInSeconds: number, shiftInSeconds: number}|null} The rewritten segment, where its
 *          earliest frame was shown before and how far it moved; null when it does not begin inside a buffered range,
 *          by a tick to `maxShiftInSeconds` before its end, or is not in a shape this can rewrite.
 */
export function shiftToBufferEnd(data, opts) {
    const isoFile = _parseForRewrite(data);
    if (!isoFile) {
        return null;
    }
    const truns = isoFile.fetchAll('trun');
    const tfhd = isoFile.fetch('tfhd');
    const tfdt = isoFile.fetch('tfdt');
    // Only the plain DASH layout (one moof, one traf, one non-empty trun,
    // a tfhd and a tfdt) is rewritten.
    if (isoFile.fetchAll('moof').length !== 1 || isoFile.fetchAll('traf').length !== 1 || truns.length !== 1 || !tfhd ||
            !tfdt || truns[0].sample_count === 0) {
        return null;
    }
    const trun = truns[0];
    const hasDurations = (trun.flags & TRUN_SAMPLE_DURATION_PRESENT) !== 0;
    const fallbackDurationInTicks = _getDefaultDurationInTicks(tfhd, opts);
    // Walk the frames in decode order to find the earliest presentation time.
    let firstShownInTicks = Infinity;
    let decodeTimeInTicks = tfdt.baseMediaDecodeTime;
    for (const sample of trun.samples) {
        firstShownInTicks = Math.min(firstShownInTicks,
            decodeTimeInTicks + (sample.sample_composition_time_offset || 0));
        decodeTimeInTicks += (hasDurations ? sample.sample_duration : fallbackDurationInTicks) || 0;
    }
    // Where the browser would place the segment's first shown frame.
    const startInSeconds = _toBufferSeconds(firstShownInTicks, opts);
    // The buffered range the segment would start inside (strictly), if any.
    const range = opts.ranges.find(([s, e]) => startInSeconds > s && startInSeconds < e);
    // How far the segment must move to start exactly at that range's end.
    const shiftInTicks = range ? Math.round((range[1] - startInSeconds) * opts.timescale) : 0;
    // Refuse: no overlap (0 ticks), an overlap wider than maxShiftInSeconds, or a
    // 32-bit (version 0) tfdt that would overflow.
    if (shiftInTicks < 1 || range[1] - startInSeconds > opts.maxShiftInSeconds ||
            (tfdt.version === 0 && tfdt.baseMediaDecodeTime + shiftInTicks > 0xffffffff)) {
        return null;
    }
    // Every frame moves later by the shift because all decode times derive from tfdt;
    // no size changes.
    tfdt.baseMediaDecodeTime += shiftInTicks;
    return { bytes: new Uint8Array(isoFile.write()), startInSeconds, shiftInSeconds: shiftInTicks / opts.timescale };
}

/**
 * Move a media segment's first frame back to the end of the buffered range it
 * follows, when it would start after that end by no more than `maxGapInSeconds`.
 *
 * The hole case: the new segment starts AFTER the buffer's end. Fix: start its
 * first frame earlier by the hole (tfdt - hole) and make that frame longer by the
 * hole, so every later frame keeps its time.
 *
 * @param {ArrayBuffer|Uint8Array} data - One media segment of one track.
 * @param {Object} opts
 * @param {number} opts.timescale - The track's media timescale (`readTrackTiming`).
 * @param {number} opts.timestampOffset - The SourceBuffer's timestampOffset, in seconds.
 * @param {Array<Array<number>>} opts.ranges - The SourceBuffer's buffered ranges, as [start, end] in seconds.
 * @param {number} opts.maxGapInSeconds - The widest hole to close; a wider one is a gap in the content.
 * @param {number} [opts.defaultSampleDurationInTicks] - trex's default, used when neither the trun nor the tfhd
 *        carries one.
 * @param {number} [opts.presentationOffsetInTicks] - The edit list's media time (`readTrackTiming`).
 * @returns {{bytes: Uint8Array, gapInSeconds: number}|null} The rewritten segment and the hole it closed, or null
 *          when there is nothing to close or the segment is not in a shape this can rewrite.
 */
export function closeHoleBefore(data, opts) {
    const isoFile = _parseForRewrite(data);
    if (!isoFile) {
        return null;
    }
    const moofs = isoFile.fetchAll('moof');
    const trafs = isoFile.fetchAll('traf');
    const truns = isoFile.fetchAll('trun');
    const tfhd = isoFile.fetch('tfhd');
    const tfdt = isoFile.fetch('tfdt');
    // Plain DASH layout only. saio (auxiliary info offsets, used by encryption) would
    // point at moved bytes.
    if (moofs.length !== 1 || trafs.length !== 1 || truns.length !== 1 || !tfhd || !tfdt || isoFile.fetch('saio')) {
        return null;
    }
    const moof = moofs[0];
    const trun = truns[0];
    // The samples' data must be addressed from the moof's start, which a longer run moves.
    // The trun may grow below (a duration per frame added), shifting mdat; data_offset can be corrected, an
    // absolute base_data_offset in the tfhd could not without more rewriting, so such segments are refused.
    if (tfhd.base_data_offset !== undefined || trun.data_offset === undefined || trun.sample_count === 0) {
        return null;
    }
    const samples = trun.samples;
    const hasDurations = (trun.flags & TRUN_SAMPLE_DURATION_PRESENT) !== 0;
    const fallbackDurationInTicks = _getDefaultDurationInTicks(tfhd, opts);
    // Without any frame duration, the decode times cannot be computed: refuse.
    if (!hasDurations && !fallbackDurationInTicks) {
        return null;
    }
    // Each frame's duration, explicit or default.
    const durationsInTicks = samples.map((sample) => (hasDurations ? sample.sample_duration : fallbackDurationInTicks));

    // The first sample has to be the first shown, since it is the one moved back.
    // Lengthening frame 0 only fills the hole if frame 0 is also the first frame displayed; with B-frames, a
    // later frame could display earlier, and then the segment is refused (left to the gap controller's seek).
    let firstShownInTicks = Infinity;
    let decodeTimeInTicks = tfdt.baseMediaDecodeTime;
    for (let i = 0; i < samples.length; i++) {
        const shownInTicks = decodeTimeInTicks + (samples[i].sample_composition_time_offset || 0);
        if (i === 0) {
            firstShownInTicks = shownInTicks;
        } else if (shownInTicks < firstShownInTicks) {
            return null;
        }
        decodeTimeInTicks += durationsInTicks[i];
    }

    // Where the browser would place the segment.
    const startInSeconds = _toBufferSeconds(firstShownInTicks, opts);
    // Find the end of the buffered range just before the segment; if the segment starts inside a
    // range, there is no hole to close (an overlap is shiftToBufferEnd's case).
    let bufferEndInSeconds = -Infinity;
    for (const [s, e] of opts.ranges) {
        if (startInSeconds >= s && startInSeconds < e) {
            return null;
        }
        if (e <= startInSeconds && e > bufferEndInSeconds) {
            bufferEndInSeconds = e;
        }
    }
    const gapInTicks = Math.round((startInSeconds - bufferEndInSeconds) * opts.timescale);
    // Refuse: nothing buffered before it, no hole (under a tick), a hole wider than maxGapInSeconds
    // (a real gap in the content, not a representation change), a tfdt that would go negative, or a 32-bit
    // duration overflow.
    if (!isFinite(bufferEndInSeconds) || gapInTicks < 1 || startInSeconds - bufferEndInSeconds > opts.maxGapInSeconds ||
            gapInTicks > tfdt.baseMediaDecodeTime || durationsInTicks[0] + gapInTicks > 0xffffffff) {
        return null;
    }

    // The first sample starts earlier by the hole and lasts longer by it, so every later
    // sample keeps its decode and presentation time. Remember the moof's size before the
    // edit, to measure how much the trun grows.
    const moofSizeInBytes = moof.size;
    tfdt.baseMediaDecodeTime -= gapInTicks;
    if (!hasDurations) {
        // Give every sample a duration of its own, so that the first can differ.
        // Sets the flag and writes each frame's default duration explicitly (4
        // more bytes per frame in trun).
        trun.flags |= TRUN_SAMPLE_DURATION_PRESENT;
        samples.forEach((sample, i) => {
            sample.sample_duration = durationsInTicks[i];
        });
    }
    // Frame 0 lasts longer by the hole, so frame 1 starts exactly where it did before.
    samples[0].sample_duration = durationsInTicks[0] + gapInTicks;
    // The run grew by a duration per sample, and the data it points at moved as far.
    // getLength() recomputes the moof's size with the edits; data_offset is relative to the moof's start,
    // so it grows by the same number of bytes the moof grew (0 when the durations were already there).
    trun.data_offset += moof.getLength() - moofSizeInBytes;
    return { bytes: new Uint8Array(isoFile.write()), gapInSeconds: gapInTicks / opts.timescale };
}
