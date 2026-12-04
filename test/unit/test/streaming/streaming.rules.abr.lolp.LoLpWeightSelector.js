import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import LoLpWeightSelector from '../../../../src/streaming/rules/abr/lolp/LoLpWeightSelector.js';

describe('LoLpWeightSelector', () => {
    const SEGMENT_DURATION = 2;
    const BUFFER_MIN = 0.3;
    const TARGET_LATENCY = 1.5;

    let context;
    let qoeEvaluator;
    let neurons;
    let weightSelector;

    function createUnderTest() {
        return LoLpWeightSelector(context).create({
            targetLatency: TARGET_LATENCY,
            bufferMin: BUFFER_MIN,
            segmentDuration: SEGMENT_DURATION,
            qoeEvaluator
        });
    }

    function neuron(bandwidth, latency = 0.5) {
        return { representation: { bandwidth }, state: { latency } };
    }

    beforeEach(() => {
        context = {};
        // The QoE only depends on the weighted latency: the highest latency weight wins
        qoeEvaluator = { calculateSingleUseQoe: vi.fn((bitrate, rebuffer, weightedLatency) => -weightedLatency) };
        neurons = [neuron(1000000), neuron(2000000)];
        weightSelector = createUnderTest();
    });

    it('returns the minimum buffer and the segment duration of its config', () => {
        expect(weightSelector.getMinBuffer()).toBe(BUFFER_MIN);
        expect(weightSelector.getSegmentDuration()).toBe(SEGMENT_DURATION);
    });

    describe('getNextBuffer', () => {
        [
            { title: 'adds the segment minus the download time', buffer: 3, downloadTime: 0.5, expected: 4.5 },
            { title: 'adds nothing for a download as long as the segment', buffer: 3, downloadTime: 2, expected: 3 },
            { title: 'drains one segment when the download takes longer than the segment', buffer: 3, downloadTime: 5, expected: 1 }
        ].forEach(({ title, buffer, downloadTime, expected }) => {
            it(title, () => {
                expect(weightSelector.getNextBuffer(buffer, downloadTime)).toBe(expected);
            });
        });

        it('getNextBufferWithBitrate derives the download time from bitrate and throughput', () => {
            // 2 s of 2 Mbit/s at 4 Mbit/s take 1 s
            expect(weightSelector.getNextBufferWithBitrate(2000000, 3, 4000000)).toBe(4);
        });
    });

    describe('findWeightVector', () => {
        it('returns the first weight vector with the best QoE', () => {
            const weights = weightSelector.findWeightVector(neurons, 1, 3, 0, 4000000, 1);

            expect(weights).toEqual([0.2, 1, 0.2, 0.2]);
            expect(qoeEvaluator.calculateSingleUseQoe).toHaveBeenCalledTimes(2 * Math.pow(5, 4));
        });

        it('passes the bitrate, rebuffering and latency of each candidate to the QoE evaluator', () => {
            // Current behaviour, not the intended one (#5244): the bitrate is in bit/s, but LoLpRule sets the
            // evaluator up in kbit/s. 2 s of 2 Mbit/s at 1 Mbit/s take 4 s and the buffer drains from 3 s to 1 s.
            // The selector passes 4 s - 1 s = 3 s of rebuffering instead of the 1 s stall.
            weightSelector.findWeightVector([neuron(2000000, 0.5)], 1, 3, 0, 1000000, 1.05);

            expect(qoeEvaluator.calculateSingleUseQoe).toHaveBeenCalledWith(2000000, 3 / 0.2, 0.5 / 0.2, 1.05);
        });

        it('returns -1 when no candidate keeps the buffer above the minimum', () => {
            // Every download takes longer than a segment and drains the buffer below 0.3 s
            const weights = weightSelector.findWeightVector(neurons, 1, 2.2, 0, 100000, 1);

            expect(weights).toBe(-1);
        });

        it('returns -1 when the latency stays above the target', () => {
            // The allowed latency is the target plus the change since the last call
            const first = weightSelector.findWeightVector(neurons, 2, 3, 0, 4000000, 1);

            const second = weightSelector.findWeightVector(neurons, 2, 3, 0, 4000000, 1);

            expect(first).toEqual([0.2, 1, 0.2, 0.2]);
            expect(second).toBe(-1);
        });
    });
});
