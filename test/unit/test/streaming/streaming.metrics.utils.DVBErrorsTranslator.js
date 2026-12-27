import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import DVBErrorsTranslator from '../../../../src/streaming/metrics/utils/DVBErrorsTranslator.js';
import DVBErrors from '../../../../src/streaming/metrics/vo/DVBErrors.js';
import MetricsReportingEvents from '../../../../src/streaming/metrics/MetricsReportingEvents.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';

describe('DVBErrorsTranslator', () => {
    const NOW = new Date(Date.UTC(2026, 0, 1, 12, 0, 0));
    const MPD_URL = 'https://cdn.example.com/manifest.mpd';
    const ORIGINAL_MPD_URL = 'https://origin.example.com/manifest.mpd';
    let context;
    let eventBus;
    let dashMetrics;

    function createUnderTest() {
        const translator = DVBErrorsTranslator(context).getInstance({
            eventBus,
            dashMetrics,
            metricsConstants: MetricsConstants,
            events: Events
        });
        translator.initialize();
        return translator;
    }

    function updateManifest(manifest = { url: MPD_URL, originalUrl: ORIGINAL_MPD_URL }) {
        eventBus.trigger(Events.MANIFEST_UPDATED, { manifest });
    }

    function reportedErrors() {
        return dashMetrics.addDVBErrors.mock.calls.map(([vo]) => vo);
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        dashMetrics = { addDVBErrors: vi.fn() };
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('manifest handling', () => {
        it('reports nothing before a manifest was loaded', () => {
            createUnderTest();

            eventBus.trigger(MetricsReportingEvents.BECAME_REPORTING_PLAYER);

            expect(dashMetrics.addDVBErrors).not.toHaveBeenCalled();
        });

        it('ignores a manifest update that carries an error', () => {
            createUnderTest();

            eventBus.trigger(Events.MANIFEST_UPDATED, { manifest: { url: MPD_URL }, error: { code: 1 } });
            eventBus.trigger(MetricsReportingEvents.BECAME_REPORTING_PLAYER);

            expect(dashMetrics.addDVBErrors).not.toHaveBeenCalled();
        });

        it('uses the original MPD url when the manifest has one', () => {
            createUnderTest();
            updateManifest();

            eventBus.trigger(MetricsReportingEvents.BECAME_REPORTING_PLAYER);

            expect(reportedErrors()[0].mpdurl).toBe(ORIGINAL_MPD_URL);
        });

        it('falls back to the MPD url when the manifest has no original url', () => {
            createUnderTest();
            updateManifest({ url: MPD_URL });

            eventBus.trigger(MetricsReportingEvents.BECAME_REPORTING_PLAYER);

            expect(reportedErrors()[0].mpdurl).toBe(MPD_URL);
        });
    });

    describe('BECAME_REPORTING_PLAYER', () => {
        it('adds a DVBErrors entry with the became-reporter error code and the current time', () => {
            createUnderTest();
            updateManifest();

            eventBus.trigger(MetricsReportingEvents.BECAME_REPORTING_PLAYER);

            const [vo] = reportedErrors();
            expect(vo).toBeInstanceOf(DVBErrors);
            expect(vo).toEqual(expect.objectContaining({
                errorcode: DVBErrors.BECAME_REPORTER,
                mpdurl: ORIGINAL_MPD_URL,
                terror: NOW,
                url: null,
                servicelocation: null
            }));
        });
    });

    describe('SERVICE_LOCATION_BASE_URL_BLACKLIST_CHANGED', () => {
        it('adds a DVBErrors entry with the base URL changed error code and the service location', () => {
            createUnderTest();
            updateManifest();

            eventBus.trigger(Events.SERVICE_LOCATION_BASE_URL_BLACKLIST_CHANGED, { entry: 'cdn-a' });

            expect(reportedErrors()).toEqual([expect.objectContaining({
                errorcode: DVBErrors.BASE_URL_CHANGED,
                servicelocation: 'cdn-a',
                terror: NOW
            })]);
        });
    });

    describe('HTTP request metrics', () => {
        const TRESPONSE = new Date(Date.UTC(2026, 0, 1, 11, 59, 0));

        function httpRequest(responsecode) {
            return {
                responsecode,
                url: 'https://cdn.example.com/seg1.m4s',
                tresponse: TRESPONSE,
                _serviceLocation: 'cdn-a'
            };
        }

        [
            { responsecode: 0, errorcode: DVBErrors.CONNECTION_ERROR },
            { responsecode: null, errorcode: DVBErrors.CONNECTION_ERROR },
            { responsecode: undefined, errorcode: DVBErrors.CONNECTION_ERROR },
            { responsecode: 99, errorcode: 99 },
            { responsecode: 400, errorcode: 400 },
            { responsecode: 404, errorcode: 404 },
            { responsecode: 599, errorcode: 599 },
            { responsecode: 600, errorcode: 600 }
        ].forEach(({ responsecode, errorcode }) => {
            it(`adds a DVBErrors entry with error code ${errorcode} for response code ${responsecode}`, () => {
                createUnderTest();
                updateManifest();

                eventBus.trigger(Events.METRIC_ADDED, {
                    metric: MetricsConstants.HTTP_REQUEST,
                    value: httpRequest(responsecode)
                });

                expect(reportedErrors()).toEqual([expect.objectContaining({
                    errorcode,
                    url: 'https://cdn.example.com/seg1.m4s',
                    terror: TRESPONSE,
                    servicelocation: 'cdn-a',
                    mpdurl: ORIGINAL_MPD_URL
                })]);
            });
        });

        [100, 200, 304, 399].forEach((responsecode) => {
            it(`reports nothing for response code ${responsecode}`, () => {
                createUnderTest();
                updateManifest();

                eventBus.trigger(Events.METRIC_ADDED, {
                    metric: MetricsConstants.HTTP_REQUEST,
                    value: httpRequest(responsecode)
                });

                expect(dashMetrics.addDVBErrors).not.toHaveBeenCalled();
            });
        });

        it('handles an updated HTTP request metric like an added one', () => {
            createUnderTest();
            updateManifest();

            eventBus.trigger(Events.METRIC_UPDATED, { metric: MetricsConstants.HTTP_REQUEST, value: httpRequest(500) });

            expect(reportedErrors()).toEqual([expect.objectContaining({ errorcode: 500 })]);
        });

        it('uses the current time when the request has no response time', () => {
            createUnderTest();
            updateManifest();

            eventBus.trigger(Events.METRIC_ADDED, {
                metric: MetricsConstants.HTTP_REQUEST,
                value: { ...httpRequest(503), tresponse: null }
            });

            expect(reportedErrors()[0].terror).toEqual(NOW);
        });

        it('ignores other metrics', () => {
            createUnderTest();
            updateManifest();

            eventBus.trigger(Events.METRIC_ADDED, { metric: MetricsConstants.BUFFER_LEVEL, value: httpRequest(500) });

            expect(dashMetrics.addDVBErrors).not.toHaveBeenCalled();
        });
    });

    describe('PLAYBACK_ERROR', () => {
        [
            { code: MediaError.MEDIA_ERR_NETWORK, errorcode: DVBErrors.CONNECTION_ERROR },
            { code: MediaError.MEDIA_ERR_DECODE, errorcode: DVBErrors.CORRUPT_MEDIA_OTHER }
        ].forEach(({ code, errorcode }) => {
            it(`adds a DVBErrors entry with error code ${errorcode} for media error ${code}`, () => {
                createUnderTest();
                updateManifest();

                eventBus.trigger(Events.PLAYBACK_ERROR, { error: { code } });

                expect(reportedErrors()).toEqual([expect.objectContaining({ errorcode, terror: NOW })]);
            });
        });

        [
            { title: 'an aborted media error', event: { error: { code: MediaError.MEDIA_ERR_ABORTED } } },
            { title: 'an unsupported source error', event: { error: { code: MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED } } },
            { title: 'an event without error', event: {} }
        ].forEach(({ title, event }) => {
            it(`reports nothing for ${title}`, () => {
                createUnderTest();
                updateManifest();

                eventBus.trigger(Events.PLAYBACK_ERROR, event);

                expect(dashMetrics.addDVBErrors).not.toHaveBeenCalled();
            });
        });
    });

    describe('reset', () => {
        const failedRequestMetric = () => ({ metric: MetricsConstants.HTTP_REQUEST, value: { responsecode: 500 } });

        [
            {
                title: 'BECAME_REPORTING_PLAYER',
                trigger: (bus) => bus.trigger(MetricsReportingEvents.BECAME_REPORTING_PLAYER)
            },
            {
                title: 'SERVICE_LOCATION_BASE_URL_BLACKLIST_CHANGED',
                trigger: (bus) => bus.trigger(Events.SERVICE_LOCATION_BASE_URL_BLACKLIST_CHANGED, { entry: 'a' })
            },
            {
                title: 'METRIC_ADDED',
                trigger: (bus) => bus.trigger(Events.METRIC_ADDED, failedRequestMetric())
            },
            {
                title: 'METRIC_UPDATED',
                trigger: (bus) => bus.trigger(Events.METRIC_UPDATED, failedRequestMetric())
            },
            {
                title: 'PLAYBACK_ERROR',
                trigger: (bus) => bus.trigger(Events.PLAYBACK_ERROR, { error: { code: MediaError.MEDIA_ERR_NETWORK } })
            }
        ].forEach(({ title, trigger }) => {
            it(`stops reporting on ${title}`, () => {
                const translator = createUnderTest();
                updateManifest();

                translator.reset();
                trigger(eventBus);

                expect(dashMetrics.addDVBErrors).not.toHaveBeenCalled();
            });
        });

        it('stops listening for manifest updates', () => {
            const translator = createUnderTest();

            translator.reset();
            updateManifest();
            translator.initialize();
            eventBus.trigger(MetricsReportingEvents.BECAME_REPORTING_PLAYER);

            expect(dashMetrics.addDVBErrors).not.toHaveBeenCalled();
        });
    });
});
