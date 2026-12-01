import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import AbandonRequestsRule from '../../../../src/streaming/rules/abr/AbandonRequestsRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import Settings from '../../../../src/core/Settings.js';

describe('AbandonRequestsRule', () => {
    const NOW = 100000;

    let context;
    let bufferLevel;
    let request;
    let representations;
    let abrController;
    let rulesContext;
    let abandonRequestsRule;

    function createUnderTest() {
        return AbandonRequestsRule(context).create({
            dashMetrics: { getCurrentBufferLevel: vi.fn(() => bufferLevel) },
            mediaPlayerModel: { getBufferTimeDefault: vi.fn(() => 12) },
            settings: Settings(context).getInstance()
        });
    }

    // Six traces of 10 kB. The first one takes 600 ms because it holds the latency, the others 100 ms. The rule
    // skips the first one and measures 50 kB in 500 ms: 800 kbit/s. With the first trace it would be 436 kbit/s.
    // The remaining 940 kB of the 4 Mbit/s segment would take about 10 s.
    function createRequest(overrides = {}) {
        return {
            index: 5,
            duration: 2,
            firstByteDate: new Date(NOW - 1000),
            bytesLoaded: 60000,
            bytesTotal: 1000000,
            traces: Array.from({ length: 6 }, (trace, index) => ({ b: [10000], d: index === 0 ? 600 : 100 })),
            representation: representations[2],
            ...overrides
        };
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        context = {};
        bufferLevel = 4;
        representations = [1000, 2000, 4000].map((bitrateInKbit, absoluteIndex) => ({
            id: `r${absoluteIndex}`,
            absoluteIndex,
            bitrateInKbit
        }));
        abrController = {
            isPlayingAtLowestQuality: vi.fn(() => false),
            getOptimalRepresentationForBitrate: vi.fn(() => representations[0])
        };
        request = createRequest();
        rulesContext = {
            getCurrentRequest: () => request,
            getMediaType: () => 'video',
            getMediaInfo: () => ({ type: 'video' }),
            getRepresentation: () => representations[2],
            getAbrController: () => abrController
        };
        abandonRequestsRule = createUnderTest();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('shouldAbandon', () => {
        it('abandons the request for the Representation that fits the measured throughput', () => {
            const rules = { abandonRequestsRule: { priority: 1 } };
            Settings(context).getInstance().update({ streaming: { abr: { rules } } });

            const switchRequest = abandonRequestsRule.shouldAbandon(rulesContext);

            expect(switchRequest.representation).toBe(representations[0]);
            expect(switchRequest.priority).toBe(1);
            expect(switchRequest.reason.throughputInKbit).toBe(800);
            expect(abrController.getOptimalRepresentationForBitrate).toHaveBeenCalledWith({ type: 'video' }, 800, true);
        });

        it('abandons a request only once', () => {
            abandonRequestsRule.shouldAbandon(rulesContext);

            const switchRequest = abandonRequestsRule.shouldAbandon(rulesContext);

            expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('abandons the same request index again after reset', () => {
            abandonRequestsRule.shouldAbandon(rulesContext);

            abandonRequestsRule.reset();
            const switchRequest = abandonRequestsRule.shouldAbandon(rulesContext);

            expect(switchRequest.representation).toBe(representations[0]);
        });

        it('returns NO_CHANGE without a rules context', () => {
            expect(abandonRequestsRule.shouldAbandon().representation).toBe(SwitchRequest.NO_CHANGE);
        });

        [
            { title: 'for a request without an index', arrange: () => { request.index = NaN; } },
            { title: 'before the first byte arrived', arrange: () => { request.firstByteDate = null; } },
            { title: 'while the buffer is above the stable buffer time', arrange: () => { bufferLevel = 13; } },
            { title: 'with less than six throughput samples', arrange: () => { request.traces.pop(); } },
            {
                title: 'within 500 ms after the first byte',
                arrange: () => { request.firstByteDate = new Date(NOW - 500); }
            },
            { title: 'when the download is complete', arrange: () => { request.bytesLoaded = request.bytesTotal; } },
            {
                title: 'when the download ends within 1.8 segment durations',
                arrange: () => { request.bytesTotal = 300000; }
            },
            {
                title: 'when the remaining bytes are fewer than the whole segment at the lower bitrate',
                arrange: () => {
                    abrController.getOptimalRepresentationForBitrate.mockReturnValue(representations[1]);
                    request.bytesLoaded = 600000;
                }
            },
            {
                title: 'at the lowest quality',
                arrange: () => { abrController.isPlayingAtLowestQuality.mockReturnValue(true); }
            },
            {
                title: 'when evaluating the request fails',
                arrange: () => { rulesContext.getCurrentRequest = () => { throw new Error('no request'); }; }
            }
        ].forEach(({ title, arrange }) => {
            it(`returns NO_CHANGE ${title}`, () => {
                arrange();

                const switchRequest = abandonRequestsRule.shouldAbandon(rulesContext);

                expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
            });
        });
    });
});
