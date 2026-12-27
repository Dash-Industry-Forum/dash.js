import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import LoLPRule from '../../../../src/streaming/rules/abr/lolp/LoLpRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';

describe('LoLPRule', () => {
    const STREAM_INFO = { id: 'streamId' };

    let context;
    let mediaInfo;
    let representations;
    let currentRepresentation;
    let bufferState;
    let throughputInKbit;
    let latency;
    let timeToFirstByteMs;
    let abandonmentState;
    let learningController;
    let qoeEvaluator;
    let scheduleController;
    let abrController;
    let rulesContext;
    let loLPRule;

    function createUnderTest() {
        FactoryMaker.extend('LearningAbrController', () => learningController, false, context);
        FactoryMaker.extend('LoLpQoeEvaluator', () => qoeEvaluator, false, context);
        return LoLPRule(context).create({
            dashMetrics: {
                getCurrentBufferState: vi.fn(() => bufferState),
                getCurrentBufferLevel: vi.fn(() => 6),
                getCurrentHttpRequest: vi.fn(() => ({
                    trequest: new Date(0),
                    tresponse: new Date(timeToFirstByteMs),
                    _tfinish: new Date(6000)
                }))
            }
        });
    }

    beforeEach(() => {
        context = {};
        mediaInfo = { type: Constants.VIDEO };
        representations = [1000000, 2000000, 4000000].map((bandwidth, i) => ({ id: `r${i}`, bandwidth }));
        currentRepresentation = { ...representations[1], fragmentDuration: 2 };
        bufferState = { state: MetricsConstants.BUFFER_LOADED };
        throughputInKbit = 3000;
        latency = 1.2;
        timeToFirstByteMs = 500;
        abandonmentState = MetricsConstants.ALLOW_LOAD;
        learningController = { getNextQuality: vi.fn(() => representations[2]), reset: vi.fn() };
        qoeEvaluator = { setupPerSegmentQoe: vi.fn(), logSegmentMetrics: vi.fn(), reset: vi.fn() };
        scheduleController = {
            setTimeToLoadDelay: vi.fn(),
            getPlaybackController: () => ({
                getCurrentLiveLatency: () => latency,
                getPlaybackRate: () => 1.05
            })
        };
        abrController = {
            getAbandonmentStateFor: vi.fn(() => abandonmentState),
            getPossibleVoRepresentationsFilteredBySettings: vi.fn(() => representations)
        };
        rulesContext = {
            getMediaInfo: () => mediaInfo,
            getAbrController: () => abrController,
            getStreamInfo: () => STREAM_INFO,
            getRepresentation: () => currentRepresentation,
            getScheduleController: () => scheduleController,
            getThroughputController: () => ({ getSafeAverageThroughput: () => throughputInKbit })
        };
        loLPRule = createUnderTest();
    });

    describe('getSwitchRequest', () => {
        it('throws without a rules context', () => {
            // Current behaviour (#5247): the rule throws its errors again, and the rules collection does not catch
            // them, so the other rules of that check are lost
            expect(() => loLPRule.getSwitchRequest()).toThrow();
        });

        [
            { title: 'for audio', arrange: () => { mediaInfo.type = Constants.AUDIO; } },
            { title: 'while the throughput is unknown', arrange: () => { throughputInKbit = NaN; } },
            { title: 'without a buffer state', arrange: () => { bufferState = null; } },
            { title: 'while a download is abandoned', arrange: () => { abandonmentState = MetricsConstants.ABANDON_LOAD; } }
        ].forEach(({ title, arrange }) => {
            it(`returns NO_CHANGE ${title}`, () => {
                arrange();

                const switchRequest = loLPRule.getSwitchRequest(rulesContext);

                expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
                expect(learningController.getNextQuality).not.toHaveBeenCalled();
            });
        });

        it('returns the Representation of the learning controller with the configured priority', () => {
            Settings(context).getInstance().update({ streaming: { abr: { rules: { loLPRule: { priority: 2 } } } } });

            const switchRequest = loLPRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[2]);
            expect(switchRequest.reason).toEqual({ throughput: 3000, latency: 1.2 });
            expect(switchRequest.priority).toBe(2);
            expect(scheduleController.setTimeToLoadDelay).toHaveBeenCalledWith(0);
        });

        it('passes the situation to the learning controller with the throughput in bit/s', () => {
            loLPRule.getSwitchRequest(rulesContext);

            expect(learningController.getNextQuality).toHaveBeenCalledWith(abrController, mediaInfo, 3000000, 1.2, 6,
                1.05, currentRepresentation, expect.anything());
        });

        it('creates the dynamic weight selector with the segment duration and a 0.3 s minimum buffer', () => {
            loLPRule.getSwitchRequest(rulesContext);
            const weightSelector = learningController.getNextQuality.mock.calls[0][7];

            expect(weightSelector.getSegmentDuration()).toBe(2);
            expect(weightSelector.getMinBuffer()).toBe(0.3);
        });

        it('uses a latency of 0 when the live latency is unknown', () => {
            latency = NaN;

            const switchRequest = loLPRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.latency).toBe(0);
        });

        it('logs the QoE of the last segment in kbit/s', () => {
            loLPRule.getSwitchRequest(rulesContext);

            expect(qoeEvaluator.setupPerSegmentQoe).toHaveBeenCalledWith(2, 4000, 1000);
            expect(qoeEvaluator.logSegmentMetrics).toHaveBeenCalledWith(2000, 0, 1.2, 1.05);
        });

        // Current behaviour: the rule takes tresponse, the time of the first byte, as end of the download and ignores
        // _tfinish (#5239)
        it('logs the time to first byte beyond the segment duration as rebuffering', () => {
            timeToFirstByteMs = 3500;

            loLPRule.getSwitchRequest(rulesContext);

            expect(qoeEvaluator.logSegmentMetrics).toHaveBeenCalledWith(2000, 1.5, 1.2, 1.05);
        });
    });

    describe('reset', () => {
        it('resets the learning controller and the QoE evaluator', () => {
            loLPRule.reset();

            expect(learningController.reset).toHaveBeenCalledOnce();
            expect(qoeEvaluator.reset).toHaveBeenCalledOnce();
        });
    });
});
