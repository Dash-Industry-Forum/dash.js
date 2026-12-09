import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import MetricsHandlerFactory from '../../../../src/streaming/metrics/metrics/MetricsHandlerFactory.js';
import MetricsReportingEvents from '../../../../src/streaming/metrics/MetricsReportingEvents.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import EventBus from '../../../../src/core/EventBus.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('MetricsHandlerFactory', () => {
    let context;
    let eventBus;
    let debug;
    let reportingController;
    let handlerStubs;
    let handlerConfigs;

    function createHandlerStub(factoryName) {
        FactoryMaker.extend(factoryName, function (config) {
            const stub = { initialize: vi.fn(), reset: vi.fn(), handleNewMetric: vi.fn() };
            handlerConfigs[factoryName] = config;
            handlerStubs[factoryName] = stub;
            return stub;
        }, false, context);
    }

    function createUnderTest(overrides = {}) {
        return MetricsHandlerFactory(context).getInstance({
            debug,
            eventBus,
            metricsConstants: MetricsConstants,
            ...overrides
        });
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        debug = new DebugMock();
        reportingController = { report: vi.fn() };
        handlerStubs = {};
        handlerConfigs = {};
    });

    describe('create', () => {
        [
            { listType: 'BufferLevel(500)', factoryName: 'BufferLevelHandler', args: ['BufferLevel', '500', undefined] },
            { listType: 'HttpList(1000)', factoryName: 'HttpListHandler', args: ['HttpList', '1000', undefined] },
            { listType: 'HttpList(1000,MPD)', factoryName: 'HttpListHandler', args: ['HttpList', '1000', 'MPD'] },
            { listType: 'HttpList(1000, MPD)', factoryName: 'HttpListHandler', args: ['HttpList', '1000', 'MPD'] },
            { listType: 'PlayList', factoryName: 'GenericMetricHandler', args: ['PlayList', undefined, undefined] },
            { listType: 'RepSwitchList', factoryName: 'GenericMetricHandler',
                args: ['RepSwitchList', undefined, undefined] },
            { listType: 'TcpList', factoryName: 'GenericMetricHandler', args: ['TcpList', undefined, undefined] }
        ].forEach(({ listType, factoryName, args }) => {
            it(`creates and initialises a ${factoryName} for ${listType}`, () => {
                createHandlerStub(factoryName);
                const factory = createUnderTest();

                const handler = factory.create(listType, reportingController);

                expect(handler).toBe(handlerStubs[factoryName]);
                expect(handlerConfigs[factoryName]).toEqual({ eventBus, metricsConstants: MetricsConstants });
                expect(handler.initialize).toHaveBeenCalledExactlyOnceWith(args[0], reportingController, args[1],
                    args[2]);
            });
        });

        it('creates a working DVBErrors handler', () => {
            const onBecameReportingPlayer = vi.fn();
            eventBus.on(MetricsReportingEvents.BECAME_REPORTING_PLAYER, onBecameReportingPlayer);
            const factory = createUnderTest();
            const vo = { errorcode: 'C03' };

            const handler = factory.create('DVBErrors', reportingController);
            handler.handleNewMetric(MetricsConstants.DVB_ERRORS, vo);
            eventBus.trigger(MetricsReportingEvents.METRICS_INITIALISATION_COMPLETE);

            expect(reportingController.report).toHaveBeenCalledExactlyOnceWith(MetricsConstants.DVB_ERRORS, vo);
            // Current behaviour, not the intended one (#5299): the event fires whether or not the player is a
            // reporting player
            expect(onBecameReportingPlayer).toHaveBeenCalledOnce();
        });

        it('returns null and logs an error for an unknown metric key', () => {
            const factory = createUnderTest();

            const handler = factory.create('Unknown(5)', reportingController);

            expect(handler).toBeNull();
            expect(debug.log.error).toContain('Could not create handler for type Unknown with args 5, undefined');
        });

        it('returns null and logs an error when the handler rejects its arguments', () => {
            const factory = createUnderTest();

            const handler = factory.create('BufferLevel', reportingController);

            expect(handler).toBeNull();
            expect(debug.log.error).toContain('Could not create handler for type BufferLevel');
            expect(debug.log.error).toContain('(missing n)');
        });

        it('throws when a handler cannot be created and no debug is configured', () => {
            const factory = createUnderTest({ debug: undefined });

            // Current behaviour, not the intended one (#5299): without config.debug the logger is an empty object, so
            // the catch block throws a TypeError from logger.error instead of returning null.
            expect(() => factory.create('Unknown', reportingController)).toThrow(TypeError);
        });
    });

    describe('register', () => {
        it('creates handlers for a registered metric key', () => {
            const customHandler = { initialize: vi.fn() };
            const customFactory = vi.fn(() => ({ create: () => customHandler }));
            const factory = createUnderTest();

            factory.register('CustomList', customFactory);
            const handler = factory.create('CustomList(200)', reportingController);

            expect(handler).toBe(customHandler);
            expect(customFactory).toHaveBeenCalledWith(context);
            expect(customHandler.initialize).toHaveBeenCalledWith('CustomList', reportingController, '200', undefined);
        });

        it('replaces the handler of a known metric key', () => {
            const customHandler = { initialize: vi.fn() };
            const factory = createUnderTest();

            factory.register('PlayList', () => ({ create: () => customHandler }));
            const handler = factory.create('PlayList', reportingController);

            expect(handler).toBe(customHandler);
        });
    });

    describe('unregister', () => {
        it('returns null for a metric key that was unregistered', () => {
            const factory = createUnderTest();

            factory.unregister('PlayList');
            const handler = factory.create('PlayList', reportingController);

            expect(handler).toBeNull();
        });
    });

    it('creates handlers when the factory was created without a config', () => {
        const factory = MetricsHandlerFactory(context).getInstance();
        const vo = { start: 1 };

        const handler = factory.create('PlayList', reportingController);
        handler.handleNewMetric('PlayList', vo);

        expect(reportingController.report).toHaveBeenCalledExactlyOnceWith('PlayList', vo);
    });

    it('returns the same instance for the same context', () => {
        const factory = createUnderTest();

        const other = MetricsHandlerFactory(context).getInstance();

        expect(other).toBe(factory);
    });
});
