import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import HttpListHandler from '../../../../src/streaming/metrics/metrics/handlers/HttpListHandler.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';

describe('HttpListHandler', () => {
    const N_MS = '1000';
    let context;
    let reportingController;

    function createUnderTest({ rc = reportingController, n = N_MS, type } = {}) {
        const handler = HttpListHandler(context).create({ metricsConstants: MetricsConstants });
        handler.initialize(MetricsConstants.HTTP_REQUEST, rc, n, type);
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
                const handler = HttpListHandler(context).create({ metricsConstants: MetricsConstants });

                expect(() => handler.initialize(MetricsConstants.HTTP_REQUEST, reportingController, n))
                    .toThrow(message);
            });
        });

        it('starts no reporting interval without a reporting controller', () => {
            createUnderTest({ rc: null });

            expect(vi.getTimerCount()).toBe(0);
        });
    });

    describe('interval reporting', () => {
        [
            { type: undefined, name: 'HttpList(1000)' },
            { type: '', name: 'HttpList(1000)' },
            { type: 'MediaSegment', name: 'HttpList(1000,MediaSegment)' }
        ].forEach(({ type, name }) => {
            it(`reports the collected requests as ${name} for type ${JSON.stringify(type)} every n ms`, () => {
                const handler = createUnderTest({ type });
                const vo = { type: 'MediaSegment', url: 'https://cdn.example.com/seg1.m4s' };
                handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, vo);

                vi.advanceTimersByTime(999);
                const callsBeforeInterval = reportingController.report.mock.calls.length;
                vi.advanceTimersByTime(1);

                expect(callsBeforeInterval).toBe(0);
                expect(reportingController.report).toHaveBeenCalledExactlyOnceWith(name, [vo]);
            });
        });

        it('reports each request only in the interval in which it was collected', () => {
            const handler = createUnderTest();
            const first = { type: 'MPD' };
            const second = { type: 'MediaSegment' };
            handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, first);
            vi.advanceTimersByTime(1000);

            handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, second);
            vi.advanceTimersByTime(2000);

            expect(reportingController.report.mock.calls).toEqual([
                ['HttpList(1000)', [first]],
                ['HttpList(1000)', [second]]
            ]);
        });

        it('reports nothing in an interval without requests', () => {
            createUnderTest();

            vi.advanceTimersByTime(3000);

            expect(reportingController.report).not.toHaveBeenCalled();
        });
    });

    describe('handleNewMetric', () => {
        it('collects only requests of the configured type', () => {
            const handler = createUnderTest({ type: 'MPD' });
            const mpd = { type: 'MPD' };

            handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, { type: 'MediaSegment' });
            handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, mpd);
            vi.advanceTimersByTime(1000);

            expect(reportingController.report).toHaveBeenCalledExactlyOnceWith('HttpList(1000,MPD)', [mpd]);
        });

        it('collects requests of every type when no type is configured', () => {
            const handler = createUnderTest();
            const mpd = { type: 'MPD' };
            const segment = { type: 'MediaSegment' };

            handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, mpd);
            handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, segment);
            vi.advanceTimersByTime(1000);

            expect(reportingController.report).toHaveBeenCalledExactlyOnceWith('HttpList(1000)', [mpd, segment]);
        });

        it('ignores other metrics', () => {
            const handler = createUnderTest();

            handler.handleNewMetric(MetricsConstants.BUFFER_LEVEL, { type: 'MPD' });
            vi.advanceTimersByTime(1000);

            expect(reportingController.report).not.toHaveBeenCalled();
        });
    });

    describe('reset', () => {
        it('stops the reporting interval', () => {
            const handler = createUnderTest();
            handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, { type: 'MPD' });

            handler.reset();
            vi.advanceTimersByTime(2000);

            expect(reportingController.report).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
        });

        it('drops the collected requests and the type filter before a new initialize', () => {
            const handler = createUnderTest({ type: 'MPD' });
            const segment = { type: 'MediaSegment' };
            handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, { type: 'MPD' });

            handler.reset();
            handler.initialize(MetricsConstants.HTTP_REQUEST, reportingController, N_MS);
            handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, segment);
            vi.advanceTimersByTime(1000);

            expect(reportingController.report).toHaveBeenCalledExactlyOnceWith('HttpList(1000)', [segment]);
        });
    });
});
