import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import FragmentController from '../../../../src/streaming/controllers/FragmentController.js';
import Events from '../../../../src/core/events/Events.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';

describe('FragmentController', () => {
    const STREAM_ID = 'streamId';

    let context;
    let eventBus;
    let fragmentController;

    function createUnderTest() {
        return FragmentController(context).create({
            streamInfo: { id: STREAM_ID },
            mediaPlayerModel: new MediaPlayerModelMock(),
            settings: Settings(context).getInstance()
        });
    }

    function createRequest(overrides = {}) {
        return {
            mediaType: Constants.VIDEO,
            type: 'InitializationSegment',
            serviceLocation: 'cdn-a',
            startTime: 10,
            duration: 2,
            index: 5,
            isInitializationRequest: () => true,
            representation: { mediaInfo: { streamInfo: { id: 'period-1' } } },
            ...overrides
        };
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        fragmentController = createUnderTest();
    });

    afterEach(() => {
        fragmentController.reset();
    });

    describe('getStreamId', () => {
        it('returns the id of the stream info', () => {
            expect(fragmentController.getStreamId()).toBe(STREAM_ID);
        });
    });

    describe('getModel', () => {
        it('creates a fragment model for a media type', () => {
            const model = fragmentController.getModel(Constants.VIDEO);

            expect(model).toBeDefined();
            expect(model.getType()).toBe(Constants.VIDEO);
        });

        it('returns the same model for the same media type and another one for another type', () => {
            const videoModel = fragmentController.getModel(Constants.VIDEO);
            const audioModel = fragmentController.getModel(Constants.AUDIO);

            expect(fragmentController.getModel(Constants.VIDEO)).toBe(videoModel);
            expect(fragmentController.getModel(Constants.AUDIO)).toBe(audioModel);
            expect(audioModel).not.toBe(videoModel);
        });
    });

    describe('when a fragment finished loading', () => {
        it('triggers INIT_FRAGMENT_LOADED with the chunk of an init segment', () => {
            const onInitFragmentLoaded = vi.fn();
            eventBus.on(Events.INIT_FRAGMENT_LOADED, onInitFragmentLoaded);
            const bytes = new ArrayBuffer(4);
            const request = createRequest();

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, { response: bytes, request, sender: {} });

            expect(onInitFragmentLoaded).toHaveBeenCalledOnce();
            const { chunk, request: loadedRequest } = onInitFragmentLoaded.mock.calls[0][0];
            expect(loadedRequest).toBe(request);
            expect(chunk).toMatchObject({
                streamId: STREAM_ID,
                segmentType: 'InitializationSegment',
                start: 10,
                duration: 2,
                end: 12,
                bytes,
                index: 5,
                representation: request.representation,
                endFragment: true
            });
        });

        it('triggers MEDIA_FRAGMENT_LOADED for a media segment', () => {
            const onInitFragmentLoaded = vi.fn();
            const onMediaFragmentLoaded = vi.fn();
            eventBus.on(Events.INIT_FRAGMENT_LOADED, onInitFragmentLoaded);
            eventBus.on(Events.MEDIA_FRAGMENT_LOADED, onMediaFragmentLoaded);
            const request = createRequest({ type: 'MediaSegment', isInitializationRequest: () => false });

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, { response: new ArrayBuffer(4), request, sender: {} });

            expect(onMediaFragmentLoaded).toHaveBeenCalledOnce();
            expect(onInitFragmentLoaded).not.toHaveBeenCalled();
        });

        it('marks the chunk of a FRAGMENT_LOADING_PROGRESS event as not the end of the fragment', () => {
            const onMediaFragmentLoaded = vi.fn();
            eventBus.on(Events.MEDIA_FRAGMENT_LOADED, onMediaFragmentLoaded);
            const request = createRequest({ type: 'MediaSegment', isInitializationRequest: () => false });

            eventBus.trigger(Events.FRAGMENT_LOADING_PROGRESS, { response: new ArrayBuffer(4), request, sender: {} });

            expect(onMediaFragmentLoaded.mock.calls[0][0].chunk.endFragment).toBe(false);
        });

        it('ignores an event without sender', () => {
            const onInitFragmentLoaded = vi.fn();
            eventBus.on(Events.INIT_FRAGMENT_LOADED, onInitFragmentLoaded);
            const event = { response: new ArrayBuffer(4), request: createRequest() };

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, event);

            expect(onInitFragmentLoaded).not.toHaveBeenCalled();
        });

        it.each([
            ['without bytes', { response: null, request: createRequest() }],
            ['of an inactive stream', {
                response: new ArrayBuffer(4),
                request: createRequest({ representation: { mediaInfo: {} } })
            }]
        ])('triggers no fragment loaded event for a fragment %s', (_, event) => {
            const onInitFragmentLoaded = vi.fn();
            eventBus.on(Events.INIT_FRAGMENT_LOADED, onInitFragmentLoaded);

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, { ...event, sender: {} });

            expect(onInitFragmentLoaded).not.toHaveBeenCalled();
        });

        it('stops handling events after reset', () => {
            const onInitFragmentLoaded = vi.fn();
            eventBus.on(Events.INIT_FRAGMENT_LOADED, onInitFragmentLoaded);

            const event = { response: new ArrayBuffer(4), request: createRequest(), sender: {} };

            fragmentController.reset();
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, event);

            expect(onInitFragmentLoaded).not.toHaveBeenCalled();
        });
    });

    describe('when a fragment failed to load', () => {
        it.each([
            [Constants.VIDEO, {}],
            [Constants.AUDIO, {}],
            ['fragmented text', { mediaType: Constants.TEXT, representation: { mediaInfo: { isFragmented: true, streamInfo: {} } } }]
        ])('adds the service location of a %s request to the blacklist', (mediaType, overrides) => {
            const onBlacklistAdd = vi.fn();
            eventBus.on(Events.SERVICE_LOCATION_BASE_URL_BLACKLIST_ADD, onBlacklistAdd);
            const request = createRequest({ mediaType, ...overrides });

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, { error: {}, response: {}, request, sender: {} });

            expect(onBlacklistAdd).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ entry: 'cdn-a' }));
        });

        it('does not add the service location of a non-fragmented text request to the blacklist', () => {
            const onBlacklistAdd = vi.fn();
            eventBus.on(Events.SERVICE_LOCATION_BASE_URL_BLACKLIST_ADD, onBlacklistAdd);
            const request = createRequest({
                mediaType: Constants.TEXT,
                representation: { mediaInfo: { isFragmented: false, streamInfo: {} } }
            });

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, { error: {}, response: {}, request, sender: {} });

            expect(onBlacklistAdd).not.toHaveBeenCalled();
        });
    });
});
