import { describe, it, expect } from 'vite-plus/test';
import QoeInfo from '../../../../src/streaming/rules/abr/lolp/QoeInfo.js';

describe('QoeInfo', () => {
    it('starts without weights and with all sums at 0', () => {
        const qoeInfo = new QoeInfo();

        expect(qoeInfo).toEqual({
            type: null,
            lastBitrate: null,
            weights: {
                bitrateReward: null,
                bitrateSwitchPenalty: null,
                rebufferPenalty: null,
                latencyPenalty: null,
                playbackSpeedPenalty: null
            },
            bitrateWSum: 0,
            bitrateSwitchWSum: 0,
            rebufferWSum: 0,
            latencyWSum: 0,
            playbackSpeedWSum: 0,
            totalQoe: 0
        });
    });
});
