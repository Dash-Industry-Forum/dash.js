import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ThroughputRule from '../../../../src/streaming/rules/abr/ThroughputRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import Settings from '../../../../src/core/Settings.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';

describe('ThroughputRule', () => {
    let context;
    let bufferState;
    let throughputController;
    let abrController;
    let rulesContext;
    let throughputRule;

    function createUnderTest() {
        const dashMetrics = { getCurrentBufferState: vi.fn(() => bufferState) };
        return ThroughputRule(context).create({ dashMetrics });
    }

    beforeEach(() => {
        context = {};
        bufferState = { state: MetricsConstants.BUFFER_LOADED };
        throughputController = null;
        abrController = {
            getAbandonmentStateFor: vi.fn(() => MetricsConstants.ALLOW_LOAD),
            getOptimalRepresentationForBitrate: vi.fn((mediaInfo, throughput) => ({ id: 1, throughput }))
        };
        rulesContext = {
            getThroughputController: () => throughputController,
            getAbrController: () => abrController,
            getMediaInfo: () => ({}),
            getMediaType: () => 'video',
            getStreamInfo: () => ({ id: 'streamId' }),
            getScheduleController: () => ({ setTimeToLoadDelay: vi.fn() })
        };
        throughputRule = createUnderTest();
    });

    describe('getSwitchRequest', () => {
        it('returns NO_CHANGE without a rules context', () => {
            expect(throughputRule.getSwitchRequest().representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('returns NO_CHANGE with a malformed rules context', () => {
            expect(throughputRule.getSwitchRequest({}).representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('returns NO_CHANGE without a throughput controller', () => {
            expect(throughputRule.getSwitchRequest(rulesContext).representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('returns NO_CHANGE without a buffer state', () => {
            bufferState = null;
            throughputController = { getSafeAverageThroughput: () => 3000000, getAverageLatency: () => 0 };

            expect(throughputRule.getSwitchRequest(rulesContext).representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('switches to the Representation for the measured throughput with the configured priority', () => {
            const throughput = 3000000;
            const rules = { throughputRule: { priority: 5 } };
            Settings(context).getInstance().update({ streaming: { abr: { rules } } });
            throughputController = { getSafeAverageThroughput: () => throughput, getAverageLatency: () => 0 };

            const switchRequest = throughputRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation.id).toBe(1);
            expect(switchRequest.reason.throughput).toBe(throughput);
            expect(switchRequest.priority).toBe(5);
        });
    });
});
