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
    let scheduleController;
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
        scheduleController = { setTimeToLoadDelay: vi.fn() };
        rulesContext = {
            getThroughputController: () => throughputController,
            getAbrController: () => abrController,
            getMediaInfo: () => ({}),
            getMediaType: () => 'video',
            getStreamInfo: () => ({ id: 'streamId' }),
            getScheduleController: () => scheduleController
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
            expect(scheduleController.setTimeToLoadDelay).toHaveBeenCalledWith(0);
        });

        describe('with a measured throughput', () => {
            beforeEach(() => {
                throughputController = { getSafeAverageThroughput: () => 3000, getAverageLatency: () => 40 };
            });

            it('reports the throughput and latency it decided on', () => {
                const switchRequest = throughputRule.getSwitchRequest(rulesContext);

                expect(switchRequest.reason).toEqual(expect.objectContaining({ throughput: 3000, latency: 40 }));
                expect(abrController.getOptimalRepresentationForBitrate).toHaveBeenCalledWith({}, 3000, true);
            });

            it('switches for a live stream before the buffer is loaded', () => {
                bufferState = { state: MetricsConstants.BUFFER_EMPTY };
                rulesContext.getStreamInfo = () => ({ id: 'streamId', manifestInfo: { isDynamic: true } });

                expect(throughputRule.getSwitchRequest(rulesContext).representation.id).toBe(1);
            });

            it('returns NO_CHANGE for a static stream before the buffer is loaded', () => {
                bufferState = { state: MetricsConstants.BUFFER_EMPTY };

                expect(throughputRule.getSwitchRequest(rulesContext).representation).toBe(SwitchRequest.NO_CHANGE);
                expect(scheduleController.setTimeToLoadDelay).not.toHaveBeenCalled();
            });

            it('returns NO_CHANGE while a download is abandoned', () => {
                abrController.getAbandonmentStateFor.mockReturnValue(MetricsConstants.ABANDON_LOAD);

                expect(throughputRule.getSwitchRequest(rulesContext).representation).toBe(SwitchRequest.NO_CHANGE);
                expect(abrController.getAbandonmentStateFor).toHaveBeenCalledWith('streamId', 'video');
            });

            it('asks for the abandonment state without a stream id when there is no streamInfo', () => {
                rulesContext.getStreamInfo = () => null;

                throughputRule.getSwitchRequest(rulesContext);

                expect(abrController.getAbandonmentStateFor).toHaveBeenCalledWith(null, 'video');
            });

            it('reports n/a as bitrate when no Representation fits the throughput', () => {
                abrController.getOptimalRepresentationForBitrate.mockReturnValue(null);

                const switchRequest = throughputRule.getSwitchRequest(rulesContext);

                expect(switchRequest.representation).toBeNull();
                expect(switchRequest.reason.message).toContain('n/a');
            });
        });
    });
});
