import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import BufferLevelHandler from '../../../../src/streaming/metrics/metrics/handlers/BufferLevelHandler.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';

describe('BufferLevelHandler', () => {
    const N_MS = '500';
    let context;
    let reportingController;

    function createUnderTest({ rc = reportingController, n = N_MS } = {}) {
        const handler = BufferLevelHandler(context).create({ metricsConstants: MetricsConstants });
        handler.initialize(MetricsConstants.BUFFER_LEVEL, rc, n);
        return handler;
    }

    beforeEach(() => {
        context = {};
        reportingController = { report: vi.fn() };
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('initialize', () => {
        [
            { n: undefined, message: 'missing n' },
            { n: 'abc', message: 'n is NaN' },
            { n: '-1', message: 'n must be positive' }
        ].forEach(({ n, message }) => {
            it(`throws "${message}" for n ${JSON.stringify(n)}`, () => {
                const handler = BufferLevelHandler(context).create({ metricsConstants: MetricsConstants });

                expect(() => handler.initialize(MetricsConstants.BUFFER_LEVEL, reportingController, n))
                    .toThrow(message);
            });
        });

        it('starts no reporting interval without a reporting controller', () => {
            createUnderTest({ rc: null });

            expect(vi.getTimerCount()).toBe(0);
        });

        it('does not validate n without a reporting controller', () => {
            const handler = BufferLevelHandler(context).create({ metricsConstants: MetricsConstants });

            expect(() => handler.initialize(MetricsConstants.BUFFER_LEVEL, null, undefined)).not.toThrow();
        });
    });

    describe('interval reporting', () => {
        it('reports the lowest stored buffer level with the full metric name every n ms', () => {
            const handler = createUnderTest();
            const video = { level: 8000, t: 1 };
            const audio = { level: 3000, t: 2 };
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, video, 'video');
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, audio, 'audio');

            vi.advanceTimersByTime(499);
            const callsBeforeInterval = reportingController.report.mock.calls.length;
            vi.advanceTimersByTime(1);

            expect(callsBeforeInterval).toBe(0);
            expect(reportingController.report).toHaveBeenCalledExactlyOnceWith('BufferLevel(500)', audio);
        });

        it('reports the lowest buffer level when it was stored first', () => {
            const handler = createUnderTest();
            const audio = { level: 3000, t: 1 };
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, audio, 'audio');
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, { level: 8000, t: 2 }, 'video');
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, { level: 5000, t: 3 }, 'text');

            vi.advanceTimersByTime(500);

            expect(reportingController.report).toHaveBeenCalledExactlyOnceWith('BufferLevel(500)', audio);
        });

        it('reports the sample stored last when two buffer levels are equal', () => {
            const handler = createUnderTest();
            const video = { level: 3000, t: 1 };
            const audio = { level: 3000, t: 2 };
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, video, 'video');
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, audio, 'audio');

            vi.advanceTimersByTime(500);

            expect(reportingController.report).toHaveBeenCalledExactlyOnceWith('BufferLevel(500)', audio);
        });

        it('does not report the same buffer level sample twice', () => {
            const handler = createUnderTest();
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, { level: 1000, t: 1 }, 'video');

            vi.advanceTimersByTime(1500);

            expect(reportingController.report).toHaveBeenCalledOnce();
        });

        it('reports a new sample of the same media type in the next interval', () => {
            const handler = createUnderTest();
            const first = { level: 1000, t: 1 };
            const second = { level: 2000, t: 2 };
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, first, 'video');
            vi.advanceTimersByTime(500);

            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, second, 'video');
            vi.advanceTimersByTime(500);

            expect(reportingController.report.mock.calls).toEqual([
                ['BufferLevel(500)', first],
                ['BufferLevel(500)', second]
            ]);
        });

        it('reports nothing while no buffer level is stored', () => {
            createUnderTest();

            vi.advanceTimersByTime(1000);

            expect(reportingController.report).not.toHaveBeenCalled();
        });
    });

    describe('handleNewMetric', () => {
        it('removes the stored sample of a media type when its level is negative', () => {
            const handler = createUnderTest();
            const video = { level: 8000, t: 1 };
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, video, 'video');
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, { level: 100, t: 2 }, 'audio');

            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, { level: -1, t: 3 }, 'audio');
            vi.advanceTimersByTime(500);

            expect(reportingController.report).toHaveBeenCalledExactlyOnceWith('BufferLevel(500)', video);
        });

        it('stores a level of zero', () => {
            const handler = createUnderTest();
            const empty = { level: 0, t: 1 };
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, { level: 100, t: 2 }, 'video');

            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, empty, 'audio');
            vi.advanceTimersByTime(500);

            expect(reportingController.report).toHaveBeenCalledExactlyOnceWith('BufferLevel(500)', empty);
        });

        it('ignores other metrics', () => {
            const handler = createUnderTest();

            handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, { level: 100, t: 1 }, 'video');
            vi.advanceTimersByTime(500);

            expect(reportingController.report).not.toHaveBeenCalled();
        });
    });

    describe('reset', () => {
        it('stops the reporting interval', () => {
            const handler = createUnderTest();
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, { level: 100, t: 1 }, 'video');

            handler.reset();
            vi.advanceTimersByTime(1000);

            expect(reportingController.report).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
        });

        it('forgets the last reported sample so it is reported again after a new initialize', () => {
            const handler = createUnderTest();
            const vo = { level: 100, t: 1 };
            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, vo, 'video');
            vi.advanceTimersByTime(500);

            handler.reset();
            handler.initialize(MetricsConstants.BUFFER_LEVEL, reportingController, N_MS);
            vi.advanceTimersByTime(500);

            expect(reportingController.report).toHaveBeenCalledTimes(2);
        });
    });
});
