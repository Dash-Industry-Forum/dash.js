import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import { fakeXhr } from 'nise';
import TimeSyncController from '../../../../src/streaming/controllers/TimeSyncController.js';
import Events from '../../../../src/core/events/Events.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import Errors from '../../../../src/core/errors/Errors.js';
import DashParser from '../../../../src/dash/parser/DashParser.js';
import DashManifestModel from '../../../../src/dash/models/DashManifestModel.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import DebugMock from '../../mocks/DebugMock.js';

// Date is faked to NOW, so the device time before and after a request is the same and the offset is exactly the
// server time minus NOW.
describe('TimeSyncController', () => {
    const NOW = Date.UTC(2026, 8, 13, 12, 34, 56);
    const SERVER_TIME_ISO = '2026-09-13T12:35:06Z';
    const SERVER_TIME_RFC = 'Sun, 13 Sep 2026 12:35:06 GMT';
    const SERVER_OFFSET = 10000;
    const XSDATE_SCHEME = 'urn:mpeg:dash:utc:http-xsdate:2014';
    const TIME_URL = 'https://time.example.com/?iso';

    let context;
    let settings;
    let errHandler;
    let dashMetrics;
    let requests;
    let onOffset;
    let onCompleted;
    let timeSyncController;

    function offsets() {
        return onOffset.mock.calls.map(([e]) => e.offset);
    }

    function xsdateSource(value = TIME_URL) {
        return { schemeIdUri: XSDATE_SCHEME, value };
    }

    function respondWithTime(request, time) {
        request.respond(200, { 'Content-Type': 'text/plain' }, time);
    }

    beforeEach(() => {
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
        window.XMLHttpRequest = fakeXhr.useFakeXMLHttpRequest();
        requests = [];
        window.XMLHttpRequest.onCreate = (xhr) => {
            requests.push(xhr);
        };

        context = {};
        settings = Settings(context).getInstance();
        errHandler = new ErrorHandlerMock();
        dashMetrics = { getLatestMPDRequestHeaderValueByID: vi.fn(() => null) };
        onOffset = vi.fn();
        onCompleted = vi.fn();
        const eventBus = EventBus(context).getInstance();
        eventBus.on(Events.UPDATE_TIME_SYNC_OFFSET, onOffset);
        eventBus.on(Events.TIME_SYNCHRONIZATION_COMPLETED, onCompleted);

        timeSyncController = TimeSyncController(context).getInstance();
        timeSyncController.setConfig({
            settings,
            errHandler,
            dashMetrics,
            baseURLController: { resolve: () => ({ url: 'https://example.com/live/manifest.mpd' }) }
        });
        timeSyncController.initialize();
    });

    afterEach(() => {
        timeSyncController.reset();
        window.XMLHttpRequest.restore();
        vi.useRealTimers();
    });

    describe('setConfig', () => {
        it('keeps the baseURLController and dashMetrics when a later config has none', () => {
            dashMetrics.getLatestMPDRequestHeaderValueByID.mockReturnValue(SERVER_TIME_RFC);
            timeSyncController.setConfig({ errHandler });

            timeSyncController.attemptSync([xsdateSource('time?iso')], true);
            expect(requests[0].url).toBe('https://example.com/live/time?iso');
            requests[0].respond(404, {}, '');

            expect(offsets()).toEqual([SERVER_OFFSET]);
        });
    });

    describe('without synchronization', () => {
        it('completes at once without a request for a static manifest', () => {
            timeSyncController.attemptSync([xsdateSource()], false);

            expect(onCompleted).toHaveBeenCalledOnce();
            expect(requests).toHaveLength(0);
            expect(onOffset).not.toHaveBeenCalled();
        });

        it('completes at once without a request when utcSynchronization is disabled', () => {
            settings.update({ streaming: { utcSynchronization: { enabled: false } } });

            timeSyncController.attemptSync([xsdateSource()], true);

            expect(onCompleted).toHaveBeenCalledOnce();
            expect(requests).toHaveLength(0);
        });
    });

    describe('without a usable timing source', () => {
        beforeEach(() => {
            settings.update({ streaming: { utcSynchronization: { useManifestDateHeaderTimeSource: false } } });
        });

        it('triggers TIME_SYNCHRONIZATION_COMPLETED and a sync error when the date header is not used', () => {
            timeSyncController.attemptSync([], true);

            expect(onCompleted).toHaveBeenCalledOnce();
            expect(errHandler.errorCode).toBe(Errors.TIME_SYNC_FAILED_ERROR_CODE);
        });

        it('triggers UPDATE_TIME_SYNC_OFFSET with offset NaN when the date header is not used', () => {
            timeSyncController.attemptSync([], true);

            expect(offsets()).toEqual([NaN]);
        });

        it('skips unsupported and unknown schemes and fails without a request when no source is left', () => {
            timeSyncController.attemptSync([
                { schemeIdUri: 'urn:mpeg:dash:utc:ntp:2014', value: 'ntp.example.com' },
                { schemeIdUri: 'urn:example:unknown', value: TIME_URL }
            ], true);

            expect(requests).toHaveLength(0);
            expect(offsets()).toEqual([NaN]);
            expect(errHandler.errorCode).toBe(Errors.TIME_SYNC_FAILED_ERROR_CODE);
        });
    });

    describe('with the date header of the MPD response', () => {
        it('uses the Date header when no timing source is given', () => {
            dashMetrics.getLatestMPDRequestHeaderValueByID.mockReturnValue(SERVER_TIME_RFC);

            timeSyncController.attemptSync([], true);

            expect(dashMetrics.getLatestMPDRequestHeaderValueByID).toHaveBeenCalledWith('Date');
            expect(offsets()).toEqual([SERVER_OFFSET]);
            expect(errHandler.errorCode).toBeUndefined();
        });

        it('reports a failed sync when the MPD response has no Date header', () => {
            timeSyncController.attemptSync([], true);

            expect(offsets()).toEqual([NaN]);
            expect(errHandler.errorCode).toBe(Errors.TIME_SYNC_FAILED_ERROR_CODE);
        });
    });

    describe('with an http timing source', () => {
        it('requests the time source with GET and completes the synchronization only after its response', () => {
            timeSyncController.attemptSync([xsdateSource()], true);

            expect(requests).toHaveLength(1);
            expect(requests[0].method).toBe('GET');
            expect(requests[0].url).toBe(TIME_URL);
            expect(onCompleted).not.toHaveBeenCalled();

            respondWithTime(requests[0], SERVER_TIME_ISO);

            expect(onCompleted).toHaveBeenCalledOnce();
        });

        it('calculates the offset from the response of the time source', () => {
            timeSyncController.attemptSync([xsdateSource()], true);
            respondWithTime(requests[0], SERVER_TIME_ISO);

            expect(offsets()).toEqual([SERVER_OFFSET]);
        });

        it('adds artificialTimeOffsetToApply to the offset', () => {
            settings.update({ streaming: { utcSynchronization: { artificialTimeOffsetToApply: 500 } } });

            timeSyncController.attemptSync([xsdateSource()], true);
            respondWithTime(requests[0], SERVER_TIME_ISO);

            expect(offsets()).toEqual([10500]);
        });

        it('does not start a second synchronization while the first is running', () => {
            timeSyncController.attemptSync([xsdateSource()], true);
            timeSyncController.attemptSync([xsdateSource()], true);

            expect(requests).toHaveLength(1);
        });

        it('requests the next URL of a white-space separated list when the first request fails', () => {
            timeSyncController.attemptSync([xsdateSource('https://a.example.com/time https://b.example.com/time')], true);
            requests[0].respond(404, {}, '');

            expect(requests.map(({ url }) => url)).toEqual(['https://a.example.com/time', 'https://b.example.com/time']);

            respondWithTime(requests[1], SERVER_TIME_ISO);

            expect(offsets()).toEqual([SERVER_OFFSET]);
        });

        it('falls back to the next timing source when the response cannot be decoded', () => {
            timeSyncController.attemptSync([xsdateSource('https://a.example.com/time'), xsdateSource('https://b.example.com/time')], true);
            respondWithTime(requests[0], 'not a date');

            expect(requests.map(({ url }) => url)).toEqual(['https://a.example.com/time', 'https://b.example.com/time']);

            respondWithTime(requests[1], SERVER_TIME_ISO);

            expect(offsets()).toEqual([SERVER_OFFSET]);
        });

        it('resolves a relative time source URL against the base URL', () => {
            timeSyncController.attemptSync([xsdateSource('time?iso')], true);

            expect(requests[0].url).toBe('https://example.com/live/time?iso');
        });

        it('reads the Date response header of an http-head time source', () => {
            timeSyncController.attemptSync([{ schemeIdUri: 'urn:mpeg:dash:utc:http-head:2014', value: TIME_URL }], true);

            expect(requests[0].method).toBe('HEAD');

            requests[0].respond(200, { Date: SERVER_TIME_RFC }, '');

            expect(offsets()).toEqual([SERVER_OFFSET]);
        });

        it('parses an http-iso time source without a timezone as UTC', () => {
            timeSyncController.attemptSync([{ schemeIdUri: 'urn:mpeg:dash:utc:http-iso:2014', value: 'https://time.akamai.com/?iso&ms' }], true);
            respondWithTime(requests[0], '2026-09-13T12:34:56.789');

            expect(offsets()).toEqual([789]);
        });
    });

    describe('background synchronization after the first sync', () => {
        function syncAndConfirm(backgroundTimes) {
            timeSyncController.attemptSync([xsdateSource()], true);
            respondWithTime(requests[0], SERVER_TIME_ISO);
            backgroundTimes.forEach((time, i) => {
                expect(requests[i + 1].url).toBe(TIME_URL);
                respondWithTime(requests[i + 1], time);
            });
        }

        it('requests the time source backgroundAttempts more times', () => {
            syncAndConfirm(['2026-09-13T12:35:06Z', '2026-09-13T12:35:06Z']);

            expect(requests).toHaveLength(3);
        });

        it('keeps the first offset when the average background offset drifts by at most maximumAllowedDrift', () => {
            syncAndConfirm(['2026-09-13T12:35:06.050Z', '2026-09-13T12:35:06.100Z']);

            expect(offsets()).toEqual([SERVER_OFFSET]);
        });

        it('applies the average background offset when it drifts by more than maximumAllowedDrift', () => {
            syncAndConfirm(['2026-09-13T12:35:06.300Z', '2026-09-13T12:35:06.500Z']);

            expect(offsets()).toEqual([SERVER_OFFSET, 10400]);
        });
    });

    describe('with a direct timing source parsed from the MPD', () => {
        it.each([
            ['without a timezone', '2026-09-13T12:34:56.789', '2014', 789],
            ['without seconds or a timezone', '2026-09-13T12:34', '2014', -56000],
            ['with UTC', '2026-09-13T12:34:56.789Z', '2014', 789],
            ['with a timezone offset', '2026-09-13T14:34:56.789+02:00', '2014', 789],
            ['with an empty fraction and a timezone offset', '2026-09-13T14:34:56.+02:00', '2014', 0],
            ['with the legacy scheme', '2026-09-13T12:34:56.789', '2012', 789],
            ['with an RFC date', 'Sun, 13 Sep 2026 12:34:56 GMT', '2014', 0]
        ])('sets the offset of a value %s', (_, value, version, expectedOffset) => {
            const parser = DashParser(context).create({ debug: new DebugMock() });
            const manifest = parser.parse(`<MPD type="dynamic">
                <UTCTiming schemeIdUri="urn:mpeg:dash:utc:direct:${version}" value="${value}"/>
            </MPD>`);
            const sources = DashManifestModel(context).getInstance().getUTCTimingSources(manifest);
            settings.update({ streaming: { utcSynchronization: { backgroundAttempts: 0 } } });

            timeSyncController.attemptSync(sources, true);

            expect(offsets()).toEqual([expectedOffset]);
        });
    });
});
