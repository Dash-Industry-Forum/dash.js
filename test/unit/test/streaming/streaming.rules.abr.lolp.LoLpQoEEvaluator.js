import { describe, it, beforeEach, expect } from 'vite-plus/test';
import LoLpQoeEvaluator from '../../../../src/streaming/rules/abr/lolp/LoLpQoEEvaluator.js';

describe('LoLpQoeEvaluator', () => {
    // Segment duration 2 s, bitrates between 1000 and 4000 kbit/s
    const SETUP = [2, 4000, 1000];

    let context;
    let qoeEvaluator;

    function createUnderTest() {
        return LoLpQoeEvaluator(context).create();
    }

    beforeEach(() => {
        context = {};
        qoeEvaluator = createUnderTest();
    });

    describe('setupPerSegmentQoe', () => {
        it('derives the weights from the segment duration and the bitrate range', () => {
            qoeEvaluator.setupPerSegmentQoe(...SETUP);

            expect(qoeEvaluator.getPerSegmentQoe()).toEqual(expect.objectContaining({
                type: 'segment',
                weights: {
                    bitrateReward: 2,
                    bitrateSwitchPenalty: 1,
                    rebufferPenalty: 4000,
                    latencyPenalty: [{ threshold: 1.1, penalty: 50 }, { threshold: 100000000, penalty: 400 }],
                    playbackSpeedPenalty: 1000
                }
            }));
        });

        it('falls back to default weights without segment duration and bitrates', () => {
            qoeEvaluator.setupPerSegmentQoe(0, 0, 0);

            expect(qoeEvaluator.getPerSegmentQoe().weights).toEqual(expect.objectContaining({
                bitrateReward: 1,
                rebufferPenalty: 1000,
                playbackSpeedPenalty: 200
            }));
        });
    });

    describe('logSegmentMetrics', () => {
        it('does nothing before setupPerSegmentQoe', () => {
            qoeEvaluator.logSegmentMetrics(2000, 0, 1, 1);

            expect(qoeEvaluator.getPerSegmentQoe()).toBeNull();
        });

        it('adds the weighted metrics of each segment to the total QoE', () => {
            qoeEvaluator.setupPerSegmentQoe(...SETUP);

            // 2 * 2000 - 4000 * 0.5 - 50 * 1.0 - 1000 * 0.05
            qoeEvaluator.logSegmentMetrics(2000, 0.5, 1.0, 1.05);
            const afterFirst = qoeEvaluator.getPerSegmentQoe().totalQoe;
            // + 2 * 1000 - |1000 - 2000| - 400 * 2.0 (latency above 1.1 s)
            qoeEvaluator.logSegmentMetrics(1000, 0, 2.0, 1);
            const qoeInfo = qoeEvaluator.getPerSegmentQoe();

            expect(afterFirst).toBeCloseTo(1900, 6);
            expect(qoeInfo).toEqual(expect.objectContaining({
                lastBitrate: 1000,
                bitrateWSum: 6000,
                bitrateSwitchWSum: 1000,
                rebufferWSum: 2000,
                latencyWSum: 850
            }));
            expect(qoeInfo.playbackSpeedWSum).toBeCloseTo(50, 6);
            expect(qoeInfo.totalQoe).toBeCloseTo(2100, 6);
        });
    });

    describe('calculateSingleUseQoe', () => {
        it('returns 0 before setupPerSegmentQoe', () => {
            expect(qoeEvaluator.calculateSingleUseQoe(2000, 0, 1, 1)).toBe(0);
        });

        it('returns the QoE of a single segment without changing the logged QoE', () => {
            qoeEvaluator.setupPerSegmentQoe(...SETUP);
            qoeEvaluator.logSegmentMetrics(1000, 0, 0, 1);

            const qoe = qoeEvaluator.calculateSingleUseQoe(2000, 0.5, 1.0, 1.05);

            expect(qoe).toBeCloseTo(1900, 6);
            expect(qoeEvaluator.getPerSegmentQoe().totalQoe).toBe(2000);
        });
    });

    describe('reset', () => {
        it('drops the setup', () => {
            qoeEvaluator.setupPerSegmentQoe(...SETUP);

            qoeEvaluator.reset();

            expect(qoeEvaluator.getPerSegmentQoe()).toBeNull();
            expect(qoeEvaluator.calculateSingleUseQoe(2000, 0, 1, 1)).toBe(0);
        });
    });
});
