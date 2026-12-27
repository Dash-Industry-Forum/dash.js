import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import MetricsHandlersController from '../../../../src/streaming/metrics/controllers/MetricsHandlersController.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';

describe('MetricsHandlersController', () => {
    let context;
    let eventBus;
    let metricsHandlerFactory;
    let metricsHandlerFactoryConfig;
    let reportingController;
    let handlers;

    function createUnderTest(overrides = {}) {
        return MetricsHandlersController(context).create({
            debug: { getLogger: vi.fn() },
            eventBus,
            metricsConstants: { DVBErrors: 'DVBErrors' },
            events: Events,
            ...overrides
        });
    }

    function createHandler() {
        return { handleNewMetric: vi.fn(), reset: vi.fn() };
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        reportingController = { report: vi.fn() };
        handlers = [];
        metricsHandlerFactory = {
            create: vi.fn(() => {
                const handler = createHandler();
                handlers.push(handler);
                return handler;
            })
        };
        FactoryMaker.extend('MetricsHandlerFactory', (config) => {
            metricsHandlerFactoryConfig = config;
            return metricsHandlerFactory;
        }, false, context);
    });

    it('passes debug, eventBus and metricsConstants to the MetricsHandlerFactory', () => {
        const debug = { getLogger: vi.fn() };
        const metricsConstants = {};

        createUnderTest({ debug, metricsConstants });

        expect(metricsHandlerFactoryConfig).toEqual({ debug, eventBus, metricsConstants });
    });

    describe('initialize', () => {
        [
            {
                metrics: 'DVBErrors',
                keys: ['DVBErrors']
            },
            {
                metrics: 'DVBErrors,BufferLevel(500)',
                keys: ['DVBErrors', 'BufferLevel(500)']
            },
            {
                metrics: 'DVBErrors,HttpList(10,MediaSegment),BufferLevel',
                keys: ['DVBErrors', 'HttpList(10,MediaSegment)', 'BufferLevel']
            },
            {
                metrics: 'HttpList(10',
                keys: ['HttpList(10']
            },
            {
                metrics: 'HttpList(10,BufferLevel(500)',
                keys: ['HttpList(10', 'BufferLevel(500)']
            },
            {
                metrics: 'BufferLevel(500),Foo)',
                keys: ['BufferLevel(500)', 'Foo)']
            },
            {
                metrics: 'HttpList(10,BufferLevel',
                keys: ['HttpList(10', 'BufferLevel']
            }
        ].forEach(({ metrics, keys }) => {
            it(`creates the handlers ${keys.join(' | ')} for "${metrics}"`, () => {
                const metricsHandlersController = createUnderTest();

                metricsHandlersController.initialize(metrics, reportingController);

                expect(metricsHandlerFactory.create.mock.calls).toEqual(keys.map(key => [key, reportingController]));
            });
        });
    });

    describe('metric events', () => {
        [Events.METRIC_ADDED, Events.METRIC_UPDATED].forEach((event) => {
            it(`passes ${event} to every created handler`, () => {
                metricsHandlerFactory.create
                    .mockImplementationOnce(() => {
                        const handler = createHandler();
                        handlers.push(handler);
                        return handler;
                    })
                    .mockReturnValueOnce(null);
                const metricsHandlersController = createUnderTest();
                metricsHandlersController.initialize('DVBErrors,Unknown,BufferLevel', reportingController);

                eventBus.trigger(event, { metric: 'BufferLevel', value: { level: 2 }, mediaType: 'video' });

                expect(handlers).toHaveLength(2);
                handlers.forEach(handler => {
                    expect(handler.handleNewMetric).toHaveBeenCalledExactlyOnceWith('BufferLevel', { level: 2 }, 'video');
                });
            });
        });

        it('ignores metric events before initialize', () => {
            createUnderTest();

            eventBus.trigger(Events.METRIC_ADDED, { metric: 'BufferLevel', value: {}, mediaType: 'video' });

            expect(metricsHandlerFactory.create).not.toHaveBeenCalled();
        });
    });

    describe('reset', () => {
        it('resets every handler', () => {
            const metricsHandlersController = createUnderTest();
            metricsHandlersController.initialize('DVBErrors,BufferLevel', reportingController);

            metricsHandlersController.reset();

            expect(handlers).toHaveLength(2);
            handlers.forEach(handler => expect(handler.reset).toHaveBeenCalledOnce());
        });

        [Events.METRIC_ADDED, Events.METRIC_UPDATED].forEach((event) => {
            it(`stops passing ${event} to the handlers`, () => {
                const metricsHandlersController = createUnderTest();
                metricsHandlersController.initialize('DVBErrors', reportingController);

                metricsHandlersController.reset();
                eventBus.trigger(event, { metric: 'DVBErrors', value: {}, mediaType: 'video' });

                expect(handlers[0].handleNewMetric).not.toHaveBeenCalled();
            });
        });

        [Events.METRIC_ADDED, Events.METRIC_UPDATED].forEach((event) => {
            it(`passes ${event} only once to the handlers of a second initialize`, () => {
                const metricsHandlersController = createUnderTest();
                metricsHandlersController.initialize('DVBErrors', reportingController);
                metricsHandlersController.reset();
                metricsHandlersController.initialize('BufferLevel', reportingController);

                eventBus.trigger(event, { metric: 'BufferLevel', value: {}, mediaType: 'audio' });

                expect(handlers[0].handleNewMetric).not.toHaveBeenCalled();
                expect(handlers[1].handleNewMetric).toHaveBeenCalledOnce();
            });
        });

        it('unregisters every listener it registered on the event bus', () => {
            const on = vi.spyOn(eventBus, 'on');
            const off = vi.spyOn(eventBus, 'off');
            const metricsHandlersController = createUnderTest();
            metricsHandlersController.initialize('DVBErrors', reportingController);

            metricsHandlersController.reset();

            expect(on.mock.calls.map(call => call[0])).toEqual([Events.METRIC_ADDED, Events.METRIC_UPDATED]);
            expect(off.mock.calls).toEqual(on.mock.calls);
        });

        it('forgets the handlers so a second reset does not reset them again', () => {
            const metricsHandlersController = createUnderTest();
            metricsHandlersController.initialize('DVBErrors', reportingController);
            metricsHandlersController.reset();

            metricsHandlersController.reset();

            expect(handlers[0].reset).toHaveBeenCalledOnce();
        });
    });
});
