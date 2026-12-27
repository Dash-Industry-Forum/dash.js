import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import MetricsReporting from '../../../../src/streaming/metrics/MetricsReporting.js';
import MetricsReportingEvents from '../../../../src/streaming/metrics/MetricsReportingEvents.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';

describe('MetricsReporting', () => {
    let context;
    let dvbErrorsTranslator;
    let dvbErrorsTranslatorConfig;
    let metricsCollectionController;
    let metricsCollectionControllerConfig;
    let reportingFactory;
    let metricsHandlerFactory;

    function createUnderTest() {
        return MetricsReporting(context).create();
    }

    beforeEach(() => {
        context = {};
        dvbErrorsTranslator = { initialize: vi.fn() };
        metricsCollectionController = { reset: vi.fn() };
        reportingFactory = { create: vi.fn(), register: vi.fn() };
        metricsHandlerFactory = { create: vi.fn(), register: vi.fn() };
        FactoryMaker.extend('DVBErrorsTranslator', (config) => {
            dvbErrorsTranslatorConfig = config;
            return dvbErrorsTranslator;
        }, false, context);
        FactoryMaker.extend('MetricsCollectionController', (config) => {
            metricsCollectionControllerConfig = config;
            return metricsCollectionController;
        }, false, context);
        FactoryMaker.extend('ReportingFactory', () => reportingFactory, false, context);
        FactoryMaker.extend('MetricsHandlerFactory', () => metricsHandlerFactory, false, context);
    });

    it('exposes the MetricsReportingEvents on the factory', () => {
        expect(MetricsReporting.events).toBe(MetricsReportingEvents);
    });

    describe('createMetricsReporting', () => {
        let config;

        beforeEach(() => {
            config = {
                eventBus: { on: vi.fn() },
                dashMetrics: { getCurrentDVBErrors: vi.fn() },
                metricsConstants: { DVB_ERRORS: 'DVBErrors' },
                events: { MANIFEST_UPDATED: 'manifestUpdated' },
                adapter: {},
                mediaElement: {}
            };
        });

        it('initializes a DVBErrorsTranslator with eventBus, dashMetrics, metricsConstants and events', () => {
            const metricsReporting = createUnderTest();

            metricsReporting.createMetricsReporting(config);

            expect(dvbErrorsTranslatorConfig).toEqual({
                eventBus: config.eventBus,
                dashMetrics: config.dashMetrics,
                metricsConstants: config.metricsConstants,
                events: config.events
            });
            expect(dvbErrorsTranslator.initialize).toHaveBeenCalledOnce();
        });

        it('returns a MetricsCollectionController created with the full config', () => {
            const metricsReporting = createUnderTest();

            const result = metricsReporting.createMetricsReporting(config);

            expect(result).toBe(metricsCollectionController);
            expect(metricsCollectionControllerConfig).toBe(config);
        });
    });

    [
        { method: 'getReportingFactory', expected: () => reportingFactory },
        { method: 'getMetricsHandlerFactory', expected: () => metricsHandlerFactory }
    ].forEach(({ method, expected }) => {
        describe(method, () => {
            it('returns the instance of the context', () => {
                const metricsReporting = createUnderTest();

                const result = metricsReporting[method]();

                expect(result).toBe(expected());
            });
        });
    });
});
