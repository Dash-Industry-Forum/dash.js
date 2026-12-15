import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import ContentSteeringController from '../../../../src/dash/controllers/ContentSteeringController.js';
import EventBus from '../../../../src/core/EventBus.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Errors from '../../../../src/core/errors/Errors.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';

const RESPONSE = DashConstants.CONTENT_STEERING_RESPONSE;
const SERVER_URL = 'https://steering.example.com';
const PATHWAY_CLONE = {
    [RESPONSE.BASE_ID]: 'cdn1',
    [RESPONSE.ID]: 'clone1',
    [RESPONSE.URI_REPLACEMENT]: {
        [RESPONSE.HOST]: 'clone.example.com',
        [RESPONSE.PARAMS]: { foo: 'bar' }
    }
};

describe('ContentSteeringController', () => {
    let context;
    let eventBus;
    let urlLoader;
    let urlLoaderFactory;
    let adapter;
    let manifestModel;
    let serviceDescriptionController;
    let throughputController;
    let collaborators;
    let contentSteeringController;

    function createUnderTest(overrides = {}) {
        const controller = ContentSteeringController(context).getInstance();
        controller.setConfig({
            adapter,
            manifestModel,
            serviceDescriptionController,
            throughputController,
            eventBus,
            ...collaborators,
            ...overrides
        });
        return controller;
    }

    function createInitialized() {
        const controller = createUnderTest();
        controller.initialize();
        return controller;
    }

    function answerWith(data) {
        urlLoader.load.mockImplementation(({ success, complete }) => {
            success(data);
            complete();
        });
    }

    function requestedUrls() {
        return urlLoader.load.mock.calls.map(([config]) => config.request.url);
    }

    function queryParam(url, key) {
        return new URL(url).searchParams.get(key);
    }

    function triggerServiceLocation(event, serviceLocation) {
        eventBus.trigger(event, { request: { serviceLocation } });
    }

    function triggerThroughput(serviceLocation, value) {
        eventBus.trigger(MediaPlayerEvents.THROUGHPUT_MEASUREMENT_STORED, {
            throughputValues: { serviceLocation, value }
        });
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        urlLoader = { load: vi.fn(), abort: vi.fn() };
        answerWith({ [RESPONSE.VERSION]: '1' });
        urlLoaderFactory = vi.fn(() => urlLoader);
        FactoryMaker.extend('URLLoader', urlLoaderFactory, false, context);
        adapter = { getContentSteering: vi.fn(() => ({ serverUrl: SERVER_URL, queryBeforeStart: true })) };
        manifestModel = { getValue: vi.fn(() => ({})) };
        serviceDescriptionController = { getServiceDescriptionSettings: vi.fn(() => ({})) };
        throughputController = {
            getArithmeticMean: vi.fn((values) => values.reduce((sum, entry) => sum + entry.value, 0) / values.length)
        };
        collaborators = { errHandler: { error: vi.fn() }, dashMetrics: {}, mediaPlayerModel: {} };
    });

    afterEach(() => {
        contentSteeringController.reset();
        vi.useRealTimers();
    });

    describe('initialize', () => {
        it('creates the URLLoader with its collaborators and listens to service location events', async () => {
            contentSteeringController = createUnderTest();

            contentSteeringController.initialize();
            triggerServiceLocation(MediaPlayerEvents.FRAGMENT_LOADING_STARTED, 'cdn1');
            await contentSteeringController.loadSteeringData();

            expect(urlLoaderFactory).toHaveBeenCalledWith({ ...collaborators, errors: Errors });
            expect(queryParam(requestedUrls()[0], '_DASH_pathway')).toBe('"cdn1"');
        });
    });

    describe('setConfig', () => {
        it('replaces the adapter with the provided one', () => {
            const steeringData = { serverUrl: 'https://other-steering.example.com' };
            const newAdapter = { getContentSteering: vi.fn(() => steeringData) };
            contentSteeringController = createUnderTest();

            contentSteeringController.setConfig({ adapter: newAdapter });

            expect(contentSteeringController.getSteeringDataFromManifest()).toBe(steeringData);
            expect(adapter.getContentSteering).not.toHaveBeenCalled();
        });

        [
            { name: 'null', config: null },
            { name: 'empty', config: {} }
        ].forEach(({ name, config }) => {
            it(`keeps the previous configuration when the config is ${name}`, () => {
                contentSteeringController = createUnderTest();

                contentSteeringController.setConfig(config);

                expect(contentSteeringController.getSteeringDataFromManifest().serverUrl).toBe(SERVER_URL);
                expect(adapter.getContentSteering).toHaveBeenCalledOnce();
            });
        });
    });

    describe('reset', () => {
        it('clears the steering response and stops listening to service location events', async () => {
            answerWith({ [RESPONSE.VERSION]: '1' });
            contentSteeringController = createInitialized();
            await contentSteeringController.loadSteeringData();

            contentSteeringController.reset();
            const responseAfterReset = contentSteeringController.getCurrentSteeringResponseData();
            triggerServiceLocation(MediaPlayerEvents.FRAGMENT_LOADING_STARTED, 'cdn1');
            await contentSteeringController.loadSteeringData();

            expect(responseAfterReset).toBeNull();
            expect(requestedUrls()[1]).toBe(SERVER_URL);
        });
    });

    describe('getSteeringDataFromManifest', () => {
        it('returns the steering data from the adapter', () => {
            const steeringData = { serverUrl: SERVER_URL, queryBeforeStart: true };
            adapter.getContentSteering.mockReturnValue(steeringData);
            contentSteeringController = createUnderTest();

            const result = contentSteeringController.getSteeringDataFromManifest();

            expect(result).toEqual(steeringData);
        });

        it('returns the steering data from the service description when the adapter returns null', () => {
            const steeringData = { serverUrl: SERVER_URL, queryBeforeStart: false };
            adapter.getContentSteering.mockReturnValue(null);
            serviceDescriptionController.getServiceDescriptionSettings
                .mockReturnValue({ contentSteering: steeringData });
            contentSteeringController = createUnderTest();

            const result = contentSteeringController.getSteeringDataFromManifest();

            expect(result).toEqual(steeringData);
        });
    });

    describe('shouldQueryBeforeStart', () => {
        [
            { name: 'queryBeforeStart is true', steeringData: { serverUrl: SERVER_URL, queryBeforeStart: true } },
            { name: 'queryBeforeStart is false', steeringData: { serverUrl: SERVER_URL, queryBeforeStart: false } },
            { name: 'no steering data exists', steeringData: null }
        ].forEach(({ name, steeringData }) => {
            const expected = !!steeringData && steeringData.queryBeforeStart;

            it(`returns ${expected} when ${name}`, () => {
                adapter.getContentSteering.mockReturnValue(steeringData);
                contentSteeringController = createUnderTest();

                const result = contentSteeringController.shouldQueryBeforeStart();

                expect(result).toBe(expected);
            });
        });
    });

    describe('getCurrentSteeringResponseData', () => {
        it('returns null initially', () => {
            contentSteeringController = createUnderTest();

            const result = contentSteeringController.getCurrentSteeringResponseData();

            expect(result).toBeNull();
        });
    });

    describe('stopSteeringRequestTimer', () => {
        it('cancels the next steering request scheduled by the response TTL', async () => {
            vi.useFakeTimers();
            answerWith({ [RESPONSE.VERSION]: '1', [RESPONSE.TTL]: 10 });
            contentSteeringController = createInitialized();
            await contentSteeringController.loadSteeringData();

            contentSteeringController.stopSteeringRequestTimer();
            vi.advanceTimersByTime(10000);

            expect(urlLoader.load).toHaveBeenCalledOnce();
        });

        it('leaves the next steering request scheduled when not called', async () => {
            vi.useFakeTimers();
            answerWith({ [RESPONSE.VERSION]: '1', [RESPONSE.TTL]: 10 });
            contentSteeringController = createInitialized();
            await contentSteeringController.loadSteeringData();

            vi.advanceTimersByTime(10000);

            expect(urlLoader.load).toHaveBeenCalledTimes(2);
        });
    });

    [
        {
            method: 'getSynthesizedBaseUrlElements',
            reference: {
                url: 'https://example.com/path',
                serviceLocation: 'cdn1',
                dvbPriority: 1,
                dvbWeight: 2,
                availabilityTimeOffset: 0,
                availabilityTimeComplete: true
            },
            expected: {
                url: 'https://clone.example.com/path',
                serviceLocation: 'clone1',
                queryParams: { foo: 'bar' },
                dvbPriority: 1,
                dvbWeight: 2,
                availabilityTimeOffset: 0,
                availabilityTimeComplete: true
            }
        },
        {
            method: 'getSynthesizedLocationElements',
            reference: { url: 'https://example.com/manifest.mpd', serviceLocation: 'cdn1' },
            expected: {
                url: 'https://clone.example.com/manifest.mpd',
                serviceLocation: 'clone1',
                queryParams: { foo: 'bar' }
            }
        }
    ].forEach(({ method, reference, expected }) => {
        describe(method, () => {
            it('returns an empty array when there are no reference elements', () => {
                contentSteeringController = createUnderTest();

                const result = contentSteeringController[method]([]);

                expect(result).toEqual([]);
            });

            it('returns an empty array when there is no steering response data', () => {
                contentSteeringController = createUnderTest();

                const result = contentSteeringController[method]([reference]);

                expect(result).toEqual([]);
            });

            it('returns the elements synthesized from the pathway clones of the steering response', async () => {
                answerWith({ [RESPONSE.VERSION]: '1', [RESPONSE.PATHWAY_CLONES]: [PATHWAY_CLONE] });
                contentSteeringController = createInitialized();
                await contentSteeringController.loadSteeringData();

                const result = contentSteeringController[method]([reference]);

                expect(result).toHaveLength(1);
                expect(result[0]).toEqual(expect.objectContaining(expected));
            });
        });
    });

    describe('event handling', () => {
        [
            MediaPlayerEvents.FRAGMENT_LOADING_STARTED,
            MediaPlayerEvents.MANIFEST_LOADING_STARTED
        ].forEach((event) => {
            it(`adds the service location of ${event} to the pathway parameter of the next request`, async () => {
                contentSteeringController = createInitialized();

                triggerServiceLocation(event, 'cdn1');
                await contentSteeringController.loadSteeringData();

                expect(queryParam(requestedUrls()[0], '_DASH_pathway')).toBe('"cdn1"');
            });

            it(`ignores ${event} without a request`, async () => {
                contentSteeringController = createInitialized();

                eventBus.trigger(event, {});
                await contentSteeringController.loadSteeringData();

                expect(requestedUrls()).toEqual([SERVER_URL]);
            });
        });

        it('adds a stored THROUGHPUT_MEASUREMENT_STORED value to the throughput parameter', async () => {
            contentSteeringController = createInitialized();
            triggerServiceLocation(MediaPlayerEvents.FRAGMENT_LOADING_STARTED, 'cdn1');

            triggerThroughput('cdn1', 5000);
            await contentSteeringController.loadSteeringData();

            expect(queryParam(requestedUrls()[0], '_DASH_throughput')).toBe('5000000');
        });

        [
            { name: 'without serviceLocation', payload: { throughputValues: { value: 5000 } } },
            { name: 'without throughputValues', payload: {} }
        ].forEach(({ name, payload }) => {
            it(`ignores THROUGHPUT_MEASUREMENT_STORED ${name}`, async () => {
                contentSteeringController = createInitialized();
                triggerServiceLocation(MediaPlayerEvents.FRAGMENT_LOADING_STARTED, 'cdn1');

                eventBus.trigger(MediaPlayerEvents.THROUGHPUT_MEASUREMENT_STORED, payload);
                await contentSteeringController.loadSteeringData();

                expect(throughputController.getArithmeticMean).not.toHaveBeenCalled();
                expect(queryParam(requestedUrls()[0], '_DASH_throughput')).toBe('');
            });
        });
    });

    describe('loadSteeringData', () => {
        [
            { name: 'there is no steering data in the manifest', steeringData: null },
            { name: 'there is no server URL', steeringData: { queryBeforeStart: true } }
        ].forEach(({ name, steeringData }) => {
            it(`resolves without a request when ${name}`, async () => {
                adapter.getContentSteering.mockReturnValue(steeringData);
                contentSteeringController = createInitialized();

                const result = await contentSteeringController.loadSteeringData();

                expect(result).toBeUndefined();
                expect(urlLoader.load).not.toHaveBeenCalled();
            });
        });
    });

    describe('service location tracking', () => {
        [
            {
                name: 'fragment loading',
                event: MediaPlayerEvents.FRAGMENT_LOADING_STARTED,
                locations: ['cdn1', 'cdn2'],
                pathway: '"cdn1,cdn2"'
            },
            {
                name: 'manifest loading',
                event: MediaPlayerEvents.MANIFEST_LOADING_STARTED,
                locations: ['cdn1', 'cdn2'],
                pathway: '"cdn1,cdn2"'
            },
            {
                name: 'a repeated service location without duplicates',
                event: MediaPlayerEvents.FRAGMENT_LOADING_STARTED,
                locations: ['cdn1', 'cdn1'],
                pathway: '"cdn1"'
            }
        ].forEach(({ name, event, locations, pathway }) => {
            it(`sends the service locations from ${name} as pathway parameter`, async () => {
                answerWith({ [RESPONSE.VERSION]: '1' });
                contentSteeringController = createInitialized();

                locations.forEach((location) => triggerServiceLocation(event, location));
                await contentSteeringController.loadSteeringData();

                expect(queryParam(requestedUrls()[0], '_DASH_pathway')).toBe(pathway);
            });
        });
    });

    describe('throughput tracking', () => {
        it('sends the mean of the stored throughput measurements in bit/s', async () => {
            answerWith({ [RESPONSE.VERSION]: '1' });
            contentSteeringController = createInitialized();
            triggerServiceLocation(MediaPlayerEvents.FRAGMENT_LOADING_STARTED, 'cdn1');

            triggerThroughput('cdn1', 5000);
            triggerThroughput('cdn1', 6000);
            await contentSteeringController.loadSteeringData();

            expect(requestedUrls()[0]).toContain('_DASH_throughput=5500000');
        });

        it('stores the throughput separately for each service location', async () => {
            contentSteeringController = createInitialized();
            triggerServiceLocation(MediaPlayerEvents.FRAGMENT_LOADING_STARTED, 'cdn1');
            triggerServiceLocation(MediaPlayerEvents.FRAGMENT_LOADING_STARTED, 'cdn2');

            triggerThroughput('cdn1', 5000);
            triggerThroughput('cdn2', 7000);
            await contentSteeringController.loadSteeringData();

            expect(queryParam(requestedUrls()[0], '_DASH_throughput')).toBe('5000000,7000000');
        });
    });
});
