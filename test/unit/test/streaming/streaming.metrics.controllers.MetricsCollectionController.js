import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import MetricsCollectionController
    from '../../../../src/streaming/metrics/controllers/MetricsCollectionController.js';
import MetricsReportingEvents from '../../../../src/streaming/metrics/MetricsReportingEvents.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';

describe('MetricsCollectionController', () => {
    const MANIFEST = { Metrics: [] };
    const ENTRY_A = { metrics: 'DVBErrors', Range: [], Reporting: [{ schemeIdUri: 'a' }] };
    const ENTRY_B = { metrics: 'BufferLevel', Range: [], Reporting: [{ schemeIdUri: 'b' }] };
    const ENTRY_C = { metrics: 'HttpList', Range: [], Reporting: [{ schemeIdUri: 'c' }] };

    let context;
    let config;
    let eventBus;
    let manifestParsing;
    let manifestParsingConfig;
    // One record per created MetricsController stub: { config, stub }
    let created;
    // Behaviour of the initialize method of the next created MetricsController stubs
    let initializeImpl;
    let onInitialisationComplete;

    function createUnderTest(overrides = {}) {
        return MetricsCollectionController(context).create({ ...config, ...overrides });
    }

    function updateManifest(entries) {
        manifestParsing.getMetrics.mockReturnValue(entries);
        eventBus.trigger(Events.MANIFEST_UPDATED, { manifest: MANIFEST });
    }

    function controllerFor(entry) {
        return created.find(c => c.stub.initialize.mock.calls[0][0] === entry).stub;
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        config = {
            eventBus,
            events: Events,
            adapter: { getIsDynamic: vi.fn() },
            constants: { START_TIME: 'starttime' },
            mediaElement: {}
        };
        created = [];
        initializeImpl = () => {};
        manifestParsing = { getMetrics: vi.fn().mockReturnValue([]) };
        FactoryMaker.extend('ManifestParsing', (cfg) => {
            manifestParsingConfig = cfg;
            return manifestParsing;
        }, false, context);
        FactoryMaker.extend('MetricsController', (cfg) => {
            const stub = { initialize: vi.fn((entry) => initializeImpl(entry)), reset: vi.fn() };
            created.push({ config: cfg, stub });
            return stub;
        }, false, context);
        onInitialisationComplete = vi.fn();
        eventBus.on(MetricsReportingEvents.METRICS_INITIALISATION_COMPLETE, onInitialisationComplete);
    });

    describe('on MANIFEST_UPDATED', () => {
        it('parses the Metrics of the manifest with the adapter and constants of its config', () => {
            createUnderTest();

            updateManifest([]);

            expect(manifestParsingConfig).toEqual({ adapter: config.adapter, constants: config.constants });
            expect(manifestParsing.getMetrics).toHaveBeenCalledExactlyOnceWith(MANIFEST);
        });

        it('creates and initializes one MetricsController per Metrics entry with its config', () => {
            createUnderTest();

            updateManifest([ENTRY_A, ENTRY_B]);

            expect(created).toHaveLength(2);
            created.forEach(c => expect(c.config).toEqual(config));
            expect(created[0].stub.initialize).toHaveBeenCalledExactlyOnceWith(ENTRY_A);
            expect(created[1].stub.initialize).toHaveBeenCalledExactlyOnceWith(ENTRY_B);
        });

        it('triggers METRICS_INITIALISATION_COMPLETE', () => {
            createUnderTest();

            updateManifest([ENTRY_A]);

            expect(onInitialisationComplete).toHaveBeenCalledOnce();
        });

        it('ignores an update with an error', () => {
            createUnderTest();
            manifestParsing.getMetrics.mockReturnValue([ENTRY_A]);

            eventBus.trigger(Events.MANIFEST_UPDATED, { manifest: MANIFEST, error: new Error('failed') });

            expect(manifestParsing.getMetrics).not.toHaveBeenCalled();
            expect(created).toEqual([]);
            expect(onInitialisationComplete).not.toHaveBeenCalled();
        });

        it('drops a MetricsController whose initialize throws and creates it again on the next update', () => {
            createUnderTest();
            initializeImpl = () => {
                throw new Error('invalid');
            };

            updateManifest([ENTRY_A]);
            initializeImpl = () => {};
            updateManifest([ENTRY_A]);

            expect(created).toHaveLength(2);
            expect(onInitialisationComplete).toHaveBeenCalledTimes(2);
            expect(created[0].stub.reset).not.toHaveBeenCalled();
        });

        it('keeps the MetricsControllers of unchanged entries', () => {
            createUnderTest();
            updateManifest([ENTRY_A, ENTRY_B]);

            updateManifest([ENTRY_A, ENTRY_B]);

            expect(created).toHaveLength(2);
            created.forEach(c => expect(c.stub.reset).not.toHaveBeenCalled());
        });

        it('creates a MetricsController for an added entry and keeps the existing one', () => {
            createUnderTest();
            updateManifest([ENTRY_A]);

            updateManifest([ENTRY_B, ENTRY_A]);

            expect(created).toHaveLength(2);
            expect(controllerFor(ENTRY_A).reset).not.toHaveBeenCalled();
            expect(controllerFor(ENTRY_B).reset).not.toHaveBeenCalled();
        });

        it('resets the MetricsController of a removed last entry', () => {
            createUnderTest();
            updateManifest([ENTRY_A, ENTRY_B]);

            updateManifest([ENTRY_A]);

            expect(controllerFor(ENTRY_A).reset).not.toHaveBeenCalled();
            expect(controllerFor(ENTRY_B).reset).toHaveBeenCalledOnce();
        });

        it('creates a new MetricsController when a removed entry comes back', () => {
            createUnderTest();
            updateManifest([ENTRY_A, ENTRY_B]);
            updateManifest([ENTRY_A]);

            updateManifest([ENTRY_A, ENTRY_B]);

            expect(created).toHaveLength(3);
            expect(created[2].stub.initialize).toHaveBeenCalledExactlyOnceWith(ENTRY_B);
            expect(created[2].stub.reset).not.toHaveBeenCalled();
        });

        it('resets the MetricsController of a removed first entry and keeps the others', () => {
            createUnderTest();
            updateManifest([ENTRY_A, ENTRY_B]);

            updateManifest([ENTRY_C, ENTRY_B]);

            expect(controllerFor(ENTRY_A).reset).toHaveBeenCalledOnce();
            expect(controllerFor(ENTRY_B).reset).not.toHaveBeenCalled();
            expect(controllerFor(ENTRY_C).reset).not.toHaveBeenCalled();
        });

        it('resets the MetricsController of a removed entry when another entry is listed twice', () => {
            createUnderTest();
            updateManifest([ENTRY_A, ENTRY_B]);

            updateManifest([ENTRY_A, ENTRY_A]);

            expect(controllerFor(ENTRY_A).reset).not.toHaveBeenCalled();
            expect(controllerFor(ENTRY_B).reset).toHaveBeenCalledOnce();
        });
    });

    describe('on STREAM_TEARDOWN_COMPLETE', () => {
        it('resets all MetricsControllers and creates new ones on the next update', () => {
            createUnderTest();
            updateManifest([ENTRY_A, ENTRY_B]);

            eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
            updateManifest([ENTRY_A]);

            expect(created[0].stub.reset).toHaveBeenCalledOnce();
            expect(created[1].stub.reset).toHaveBeenCalledOnce();
            expect(created).toHaveLength(3);
            expect(created[2].stub.initialize).toHaveBeenCalledWith(ENTRY_A);
        });
    });

    describe('reset', () => {
        it('stops handling MANIFEST_UPDATED', () => {
            const metricsCollectionController = createUnderTest();

            metricsCollectionController.reset();
            updateManifest([ENTRY_A]);

            expect(created).toEqual([]);
            expect(onInitialisationComplete).not.toHaveBeenCalled();
        });

        it('stops handling STREAM_TEARDOWN_COMPLETE', () => {
            const metricsCollectionController = createUnderTest();
            updateManifest([ENTRY_A]);

            metricsCollectionController.reset();
            eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);

            expect(created[0].stub.reset).not.toHaveBeenCalled();
        });
    });
});
