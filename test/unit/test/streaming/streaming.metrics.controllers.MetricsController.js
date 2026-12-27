import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import MetricsController from '../../../../src/streaming/metrics/controllers/MetricsController.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';

describe('MetricsController', () => {
    let context;
    let config;
    let metricsEntry;
    // Stubs and the config each stub factory received, by factory name
    let stubs;
    let stubConfigs;

    function createUnderTest(overrides = {}) {
        return MetricsController(context).create({ ...config, ...overrides });
    }

    function extendWithStub(name) {
        stubs[name] = { initialize: vi.fn(), reset: vi.fn() };
        FactoryMaker.extend(name, (cfg) => {
            stubConfigs[name] = cfg;
            return stubs[name];
        }, false, context);
    }

    beforeEach(() => {
        context = {};
        stubs = {};
        stubConfigs = {};
        config = {
            mediaElement: { currentTime: 0 },
            debug: { getLogger: vi.fn() },
            metricsConstants: {},
            mediaPlayerModel: {},
            eventBus: { on: vi.fn(), off: vi.fn() },
            events: {}
        };
        metricsEntry = {
            metrics: 'DVBErrors',
            Range: [{ starttime: 0, duration: 10 }],
            Reporting: [{ schemeIdUri: 'urn:dvb:dash:reporting:2014' }]
        };
        ['RangeController', 'ReportingController', 'MetricsHandlersController'].forEach(extendWithStub);
    });

    describe('initialize', () => {
        it('creates the RangeController with the media element and the Range entries', () => {
            const metricsController = createUnderTest();

            metricsController.initialize(metricsEntry);

            expect(stubConfigs.RangeController).toEqual({ mediaElement: config.mediaElement });
            expect(stubs.RangeController.initialize).toHaveBeenCalledExactlyOnceWith(metricsEntry.Range);
        });

        it('creates the ReportingController with the Reporting entries and the RangeController', () => {
            const metricsController = createUnderTest();

            metricsController.initialize(metricsEntry);

            expect(stubConfigs.ReportingController).toEqual({
                debug: config.debug,
                metricsConstants: config.metricsConstants,
                mediaPlayerModel: config.mediaPlayerModel
            });
            expect(stubs.ReportingController.initialize)
                .toHaveBeenCalledExactlyOnceWith(metricsEntry.Reporting, stubs.RangeController);
        });

        it('creates the MetricsHandlersController with the metrics key list and the ReportingController', () => {
            const metricsController = createUnderTest();

            metricsController.initialize(metricsEntry);

            expect(stubConfigs.MetricsHandlersController).toEqual({
                debug: config.debug,
                eventBus: config.eventBus,
                metricsConstants: config.metricsConstants,
                events: config.events
            });
            expect(stubs.MetricsHandlersController.initialize)
                .toHaveBeenCalledExactlyOnceWith(metricsEntry.metrics, stubs.ReportingController);
        });

        it('creates its controllers with undefined collaborators when created without config', () => {
            const metricsController = MetricsController(context).create();

            metricsController.initialize(metricsEntry);

            expect(stubConfigs.RangeController).toEqual({ mediaElement: undefined });
        });

        [
            {
                failing: 'RangeController',
                reset: ['RangeController'],
                notCreated: ['ReportingController', 'MetricsHandlersController']
            },
            {
                failing: 'ReportingController',
                reset: ['RangeController', 'ReportingController'],
                notCreated: ['MetricsHandlersController']
            },
            {
                failing: 'MetricsHandlersController',
                reset: ['RangeController', 'ReportingController', 'MetricsHandlersController'],
                notCreated: []
            }
        ].forEach(({ failing, reset, notCreated }) => {
            it(`resets the created controllers and rethrows when the ${failing} fails`, () => {
                const error = new Error('invalid');
                stubs[failing].initialize.mockImplementation(() => {
                    throw error;
                });
                const metricsController = createUnderTest();

                expect(() => metricsController.initialize(metricsEntry)).toThrow(error);

                reset.forEach(name => expect(stubs[name].reset).toHaveBeenCalledOnce());
                notCreated.forEach(name => expect(stubConfigs[name]).toBeUndefined());
            });
        });
    });

    describe('reset', () => {
        it('resets all three controllers', () => {
            const metricsController = createUnderTest();
            metricsController.initialize(metricsEntry);

            metricsController.reset();

            Object.values(stubs).forEach(stub => expect(stub.reset).toHaveBeenCalledOnce());
        });

        it('does nothing before initialize', () => {
            const metricsController = createUnderTest();

            metricsController.reset();

            Object.values(stubs).forEach(stub => expect(stub.reset).not.toHaveBeenCalled());
        });
    });
});
