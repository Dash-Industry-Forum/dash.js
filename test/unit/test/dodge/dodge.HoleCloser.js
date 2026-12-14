import { closeHoleBefore, readTrackTiming, shiftToBufferEnd } from '../../../../src/dodge/buffer/HoleCloser.js';
import { fullBox, init, read, segment, u32 } from '../../helpers/Fmp4.js';

import { expect } from 'chai';

// ************************************************************************
// TESTS
// ************************************************************************

// A segment that would start after the buffer's end has its first frame moved
// back to that end, so the buffer is continuous and the decoder plays across
// without a seek. The other samples keep their times. What the closer
// wrote is read back with dash.js's own parser.
describe('Dodge hole closer', function () {
    const ts = 15360;
    const opts = (bufferedEnd, extra = {}) => Object.assign({ timescale: ts, timestampOffset: 0, maxGapInSeconds: 1.5,
        ranges: [[0, bufferedEnd]] }, extra);

    describe('closeHoleBefore', function () {

        it('moves the first frame back to the buffer\'s end, the rest unmoved', function () {
            const bytes = segment({ tfdt: 30750, durations: [512, 512, 512] });
            const closed = closeHoleBefore(bytes, opts(1.8));
            const delta = Math.round((30750 / ts - 1.8) * ts);
            expect(closed.gapInSeconds).to.be.closeTo(delta / ts, 1e-9);
            const p = read(closed.bytes);
            expect(p.tfdt).to.equal(30750 - delta);
            expect(p.durations).to.deep.equal([512 + delta, 512, 512]);
            expect(p.pts.slice(1)).to.deep.equal(read(bytes).pts.slice(1));
            expect(p.payloads).to.deep.equal(read(bytes).payloads);
        });

        it('adds per-sample durations when the run takes the fragment\'s default, and keeps the data where the offset says', function () {
            const bytes = segment({ tfdt: 30750, defaultDuration: 512, sizes: [5, 2, 7] });
            const closed = closeHoleBefore(bytes, opts(1.8));
            const delta = Math.round((30750 / ts - 1.8) * ts);
            const p = read(closed.bytes);
            expect(p.durations).to.deep.equal([512 + delta, 512, 512]);
            expect(p.moofSize).to.equal(read(bytes).moofSize + 12);
            expect(p.payloads).to.deep.equal([[1, 1, 1, 1, 1], [2, 2], [3, 3, 3, 3, 3, 3, 3]]);
            expect(closed.bytes.length).to.equal(bytes.length + 12);
        });

        it('takes the default duration from the track\'s trex when the fragment carries none', function () {
            const bytes = segment({ tfdt: 30750 });
            expect(closeHoleBefore(bytes, opts(1.8))).to.be.null; // jshint ignore:line
            const closed = closeHoleBefore(bytes, opts(1.8, { defaultSampleDurationInTicks: 512 }));
            expect(read(closed.bytes).durations[1]).to.equal(512);
        });

        it('closes the hole before a segment of frames reordered for B-frames when its first sample is shown first', function () {
            // Decode order I P B B: the I frame shows at its decode time plus one
            // frame, the B frames before the P frame.
            const bytes = segment({ tfdt: 30750, durations: [512, 512, 512, 512], cts: [512, 1536, 0, 0] });
            const closed = closeHoleBefore(bytes, opts(1.8));
            const p = read(closed.bytes);
            expect(p.pts[0] / ts).to.be.closeTo(1.8, 1 / ts);
            // Every later sample is shown when it was before.
            expect(p.pts.slice(1)).to.deep.equal(read(bytes).pts.slice(1));
        });

        it('leaves alone a segment whose first sample is not the first shown', function () {
            const bytes = segment({ tfdt: 30750, durations: [512, 512, 512], cts: [1024, 0, 0], ctsVersion: 1 });
            expect(closeHoleBefore(bytes, opts(1.8))).to.be.null; // jshint ignore:line
        });

        it('reads a 32-bit decode time', function () {
            const bytes = segment({ tfdt: 30750, tfdtVersion: 0, durations: [512, 512] });
            const delta = Math.round((30750 / ts - 1.8) * ts);
            expect(read(closeHoleBefore(bytes, opts(1.8)).bytes).tfdt).to.equal(30750 - delta);
        });

        it('closes a hole as wide as the decode time, moving the first frame to decode time 0', function () {
            // A later period's first segment: its decode time starts near 0 and the timestamp offset places it.
            const bytes = segment({ tfdt: 512, durations: [512, 512] });
            const closed = closeHoleBefore(bytes, opts(10, { timestampOffset: 10 }));
            const p = read(closed.bytes);
            expect(p.tfdt).to.equal(0);
            expect(p.durations).to.deep.equal([1024, 512]);
        });

        it('counts the SourceBuffer\'s timestamp offset', function () {
            const bytes = segment({ tfdt: 30750, durations: [512, 512] });
            const closed = closeHoleBefore(bytes, opts(11.8, { timestampOffset: 10 }));
            const delta = Math.round((30750 / ts + 10 - 11.8) * ts);
            expect(read(closed.bytes).tfdt).to.equal(30750 - delta);
        });

        it('leaves alone a segment that meets or overlaps the buffer', function () {
            const bytes = segment({ tfdt: 30750, durations: [512, 512] });
            expect(closeHoleBefore(bytes, opts(30750 / ts))).to.be.null; // jshint ignore:line
            expect(closeHoleBefore(bytes, opts(2.2))).to.be.null; // jshint ignore:line
        });

        it('leaves alone a hole wider than the limit, a gap in the content', function () {
            const bytes = segment({ tfdt: 30750, durations: [512, 512] });
            expect(closeHoleBefore(bytes, opts(0.3))).to.be.null; // jshint ignore:line
        });

        it('closes against the range that ends before the segment, whatever lies elsewhere', function () {
            const bytes = segment({ tfdt: 30750, durations: [512, 512] });
            const closed = closeHoleBefore(bytes, opts(0, { ranges: [[0, 1.8], [10, 20]] }));
            expect(closed.gapInSeconds).to.be.closeTo(Math.round((30750 / ts - 1.8) * ts) / ts, 1e-9);
            expect(closeHoleBefore(bytes, opts(0, { ranges: [[10, 20]] }))).to.be.null; // jshint ignore:line
        });

        it('refuses what it cannot rewrite safely', function () {
            expect(closeHoleBefore(segment({ tfdt: 30750, durations: [512, 512], baseDataOffset: true }), opts(1.8)))
                .to.be.null;
            expect(closeHoleBefore(segment({ tfdt: 30750, durations: [512, 512], extraTraf: true }), opts(1.8)))
                .to.be.null;
            // One traf with a second run (one 3-byte sample, sizes present): the rewrite would leave the second run's
            // data offset behind.
            expect(closeHoleBefore(segment({ tfdt: 30750, durations: [512, 512],
                extraTrafBox: fullBox('trun', 0, 0x000200, u32(1), u32(3)) }), opts(1.8))).to.be.null;
            expect(closeHoleBefore(segment({ tfdt: 30750, defaultDuration: 512, dataOffset: false }), opts(1.8)))
                .to.be.null;
            expect(closeHoleBefore(segment({ tfdt: 30750, defaultDuration: 512, extraTrafBox: fullBox('saio', 0, 0, u32(1), u32(0)) }), opts(1.8))).to.be.null; // jshint ignore:line
            expect(closeHoleBefore(new Uint8Array([0, 0, 0, 8, 109, 100, 97, 116]), opts(1.8))).to.be.null;
            const whole = segment({ tfdt: 30750, durations: [512, 512] });
            expect(closeHoleBefore(whole.slice(0, whole.length - 2), opts(1.8))).to.be.null; // jshint ignore:line
        });

        it('appends as it came a segment whose boxes promise fields they do not hold', function () {
            // A tfhd that announces a default sample duration and ends before it.
            const bytes = segment({ tfdt: 30750, sizes: [3, 3], claimTfhdFlags: 0x000008 });
            expect(closeHoleBefore(bytes, opts(1.8, { defaultSampleDurationInTicks: 512 }))).to.be.null;
        });

        it('appends as it came a segment with a 64-bit box size, which would be written back in 32 bits', function () {
            const bytes = segment({ tfdt: 30750, defaultDuration: 512, largeMdat: true });
            expect(read(bytes).payloads).to.deep.equal([[1, 1, 1], [2, 2, 2], [3, 3, 3]]);
            expect(closeHoleBefore(bytes, opts(1.8))).to.be.null; // jshint ignore:line
        });

        it('reads a segment passed as a view into a larger buffer', function () {
            const bytes = segment({ tfdt: 30750, durations: [512, 512] });
            const larger = new Uint8Array(bytes.length + 16);
            larger.set(bytes, 8);
            const closed = closeHoleBefore(larger.subarray(8, 8 + bytes.length), opts(1.8));
            expect(read(closed.bytes).tfdt).to.equal(30750 - Math.round((30750 / ts - 1.8) * ts));
        });

        it('leaves alone a segment that meets the buffer once the edit list\'s offset is taken out', function () {
            // GPAC's B-frame layout: the first frame shows two frames after its decode time, and the init's edit list
            // takes those two frames out of every presentation time, as Chrome applies it.
            const bytes = segment({ tfdt: 30720, durations: [512, 512, 512], cts: [1024, 1536, 512] });
            expect(closeHoleBefore(bytes, opts(2.0, { presentationOffsetInTicks: 1024 }))).to.be.null;
        });

        it('closes a hole by its size once the edit list\'s offset is taken out', function () {
            const bytes = segment({ tfdt: 30720, durations: [512, 512, 512], cts: [1024, 1536, 512] });
            const closed = closeHoleBefore(bytes, opts(1.9, { presentationOffsetInTicks: 1024 }));
            const delta = Math.round((2.0 - 1.9) * ts);
            expect(closed.gapInSeconds).to.be.closeTo(delta / ts, 1e-9);
            const p = read(closed.bytes);
            expect((p.pts[0] - 1024) / ts).to.be.closeTo(1.9, 1 / ts);
            expect(p.pts.slice(1)).to.deep.equal(read(bytes).pts.slice(1));
        });

        it('accepts an ArrayBuffer and leaves the one it was given untouched', function () {
            const bytes = segment({ tfdt: 30750, durations: [512, 512] });
            const copy = bytes.slice();
            const closed = closeHoleBefore(bytes.buffer, opts(1.8));
            expect(closed).to.not.be.null; // jshint ignore:line
            expect(Array.from(bytes)).to.deep.equal(Array.from(copy));
        });
    });

    describe('shiftToBufferEnd', function () {
        // One frame of 512 ticks past the start the buffer ends: 2.0 s, and the
        // range ends at 2.0 s plus a frame.
        const shiftOpts = (extra = {}) => Object.assign({ timescale: ts, timestampOffset: 0, maxShiftInSeconds: 0.25,
            ranges: [[0, (30720 + 512) / ts]] }, extra);

        it('moves a segment that would begin inside the buffered range later, every frame by the overlap, to begin at its end', function () {
            const bytes = segment({ tfdt: 30720, durations: [512, 512, 512], sizes: [5, 2, 7] });
            const shifted = shiftToBufferEnd(bytes, shiftOpts());
            expect(shifted.startInSeconds).to.be.closeTo(2.0, 1e-9);
            expect(shifted.shiftInSeconds).to.be.closeTo(512 / ts, 1e-9);
            const p = read(shifted.bytes);
            const q = read(bytes);
            expect(p.tfdt).to.equal(30720 + 512);
            expect(p.pts).to.deep.equal(q.pts.map((t) => t + 512));
            expect(p.durations).to.deep.equal(q.durations);
            expect(p.payloads).to.deep.equal(q.payloads);
            expect(shifted.bytes.length).to.equal(bytes.length);
        });

        it('reads where a segment of frames reordered for B-frames begins from its earliest frame, the edit list\'s offset taken out', function () {
            // GPAC's layout: the first frame shows two frames after its decode time.
            const bytes = segment({ tfdt: 30720, durations: [512, 512, 512], cts: [1024, 1536, 512] });
            const shifted = shiftToBufferEnd(bytes, shiftOpts({ presentationOffsetInTicks: 1024 }));
            expect(shifted.startInSeconds).to.be.closeTo(2.0, 1e-9);
            expect(read(shifted.bytes).tfdt).to.equal(30720 + 512);
        });

        it('counts the SourceBuffer\'s timestamp offset', function () {
            const bytes = segment({ tfdt: 30720, durations: [512, 512] });
            const shifted = shiftToBufferEnd(bytes,
                shiftOpts({ timestampOffset: 10, ranges: [[0, 10 + (30720 + 512) / ts]] }));
            expect(shifted.startInSeconds).to.be.closeTo(12.0, 1e-9);
            expect(read(shifted.bytes).tfdt).to.equal(30720 + 512);
        });

        it('leaves alone a segment that begins at the end of a range or where none is buffered', function () {
            const bytes = segment({ tfdt: 30720, durations: [512, 512] });
            expect(shiftToBufferEnd(bytes, shiftOpts({ ranges: [[0, 2.0]] }))).to.be.null; // jshint ignore:line
            expect(shiftToBufferEnd(bytes, shiftOpts({ ranges: [[0, 1.8], [3, 4]] }))).to.be.null; // jshint ignore:line
        });

        it('moves a segment with a 32-bit decode time, unless the move would take it past 32 bits', function () {
            const bytes = segment({ tfdt: 30720, tfdtVersion: 0, durations: [512, 512] });
            expect(read(shiftToBufferEnd(bytes, shiftOpts()).bytes).tfdt).to.equal(30720 + 512);
            // 2^32 - 512 ticks moved by a frame of 512 reaches 2^32: a 64-bit decode time takes it, a 32-bit one cannot.
            const lastTicks = 0x100000000 - 512;
            const nearEnd = shiftOpts({ ranges: [[0, (lastTicks + 512) / ts]] });
            expect(shiftToBufferEnd(segment({ tfdt: lastTicks, tfdtVersion: 0, durations: [512, 512] }), nearEnd))
                .to.be.null;
            const wide = shiftToBufferEnd(segment({ tfdt: lastTicks, tfdtVersion: 1, durations: [512, 512] }), nearEnd);
            expect(read(wide.bytes).tfdt).to.equal(0x100000000);
        });

        it('leaves alone an overlap wider than the limit, which is not a rung change\'s', function () {
            const bytes = segment({ tfdt: 30720, durations: [512, 512] });
            expect(shiftToBufferEnd(bytes, shiftOpts({ ranges: [[0, 2.5]] }))).to.be.null; // jshint ignore:line
        });

        it('leaves alone a segment with a 64-bit box size, which would be written back in 32 bits', function () {
            const bytes = segment({ tfdt: 30720, defaultDuration: 512, largeMdat: true });
            expect(shiftToBufferEnd(bytes, shiftOpts())).to.be.null; // jshint ignore:line
        });

        it('returns null for a segment the parser cannot read', function () {
            const whole = segment({ tfdt: 30720, durations: [512, 512] });
            expect(shiftToBufferEnd(whole.slice(0, whole.length - 2), shiftOpts())).to.be.null; // jshint ignore:line
        });
    });

    describe('readTrackTiming', function () {

        it('reads the media timescale and trex\'s default sample duration', function () {
            expect(readTrackTiming(init({ timescale: 15360, trexDuration: 512 })))
                .to.deep.equal({ timescale: 15360, defaultSampleDurationInTicks: 512, presentationOffsetInTicks: 0 });
            expect(readTrackTiming(init({ timescale: 90000, mdhdVersion: 1 })))
                .to.deep.equal({ timescale: 90000, defaultSampleDurationInTicks: null, presentationOffsetInTicks: 0 });
        });

        it('reads the edit list\'s media time as the offset taken out of presentation times', function () {
            expect(readTrackTiming(init({ timescale: 15360, trexDuration: 512, edits: [{ mediaTime: 1024 }] })))
                .to.deep.equal({
                    timescale: 15360, defaultSampleDurationInTicks: 512, presentationOffsetInTicks: 1024
                });
        });

        it('returns null for an edit list browsers place differently: an empty edit, or more than one entry', function () {
            expect(readTrackTiming(init({ edits: [{ segmentDuration: 1000, mediaTime: -1 }, { mediaTime: 0 }] })))
                .to.be.null;
            expect(readTrackTiming(init({ edits: [{ mediaTime: 1024 }, { mediaTime: 4096 }] }))).to.be.null;
        });

        it('returns null for what is not an init segment', function () {
            expect(readTrackTiming(segment({ tfdt: 0, durations: [512] }))).to.be.null; // jshint ignore:line
        });
    });
});
