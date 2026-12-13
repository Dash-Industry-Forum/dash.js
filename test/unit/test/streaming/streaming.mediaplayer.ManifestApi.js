import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ManifestApi from '../../../../src/streaming/mediaplayer/ManifestApi.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import {
    MEDIA_PLAYER_NOT_INITIALIZED_ERROR,
    SOURCE_NOT_ATTACHED_ERROR,
    STREAMING_NOT_INITIALIZED_ERROR
} from '../../../../src/streaming/mediaplayer/MediaPlayerApiErrors.js';

describe('ManifestApi', () => {
    const STREAM_INFO = { id: 'stream-1' };
    const MANIFEST = { type: 'static' };
    let context;
    let eventBus;
    let state;
    let mediaPlayer;

    function createUnderTest(stateOverrides = {}) {
        state = { ...state, ...stateOverrides };
        const manifestApi = ManifestApi(context).create();
        manifestApi.setConfig({ state, mediaPlayer });
        return manifestApi;
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        mediaPlayer = { isReady: vi.fn(() => true) };
        state = {
            mediaPlayerInitialized: true,
            streamingInitialized: true,
            source: null,
            manifestLoader: { name: 'the player\'s manifest loader' },
            adapter: {
                getStreamsInfo: vi.fn(() => [STREAM_INFO]),
                getAllMediaInfoForType: vi.fn(() => ['media-info']),
                getLocation: vi.fn(() => ['location-1'])
            },
            streamController: {
                load: vi.fn(),
                refreshManifest: vi.fn(),
                getActiveStreamInfo: vi.fn(() => STREAM_INFO),
                getStreamById: vi.fn(() => 'active-stream')
            },
            contentSteeringController: {
                loadSteeringData: vi.fn(() => 'steering-promise'),
                getCurrentSteeringResponseData: vi.fn(() => 'steering-data'),
                getSynthesizedLocationElements: vi.fn(() => ['synthesized-1'])
            },
            manifestModel: { getValue: vi.fn(() => MANIFEST) },
            baseURLController: { getBaseUrls: vi.fn(() => ['base-url']) }
        };
    });

    describe('setConfig', () => {
        [
            { title: 'no config', config: undefined },
            { title: 'a config without state and mediaPlayer', config: {} }
        ].forEach(({ title, config }) => {
            it(`keeps the previous state and mediaPlayer when called with ${title}`, () => {
                const manifestApi = createUnderTest();

                manifestApi.setConfig(config);
                manifestApi.refreshManifest(vi.fn());

                expect(mediaPlayer.isReady).toHaveBeenCalledOnce();
                expect(state.streamController.refreshManifest).toHaveBeenCalledOnce();
            });
        });

        it('uses the state of the latest config', () => {
            const manifestApi = createUnderTest();
            const otherAdapter = {};

            manifestApi.setConfig({ state: { adapter: otherAdapter } });

            expect(manifestApi.getDashAdapter()).toBe(otherAdapter);
        });
    });

    describe('getStreamsFromManifest', () => {
        it('throws when streaming is not initialized', () => {
            const manifestApi = createUnderTest({ streamingInitialized: false });

            expect(() => manifestApi.getStreamsFromManifest(MANIFEST)).toThrow(STREAMING_NOT_INITIALIZED_ERROR);
        });

        it('returns the stream infos of the manifest', () => {
            const manifestApi = createUnderTest();

            const result = manifestApi.getStreamsFromManifest(MANIFEST);

            expect(result).toEqual([STREAM_INFO]);
            expect(state.adapter.getStreamsInfo).toHaveBeenCalledWith(MANIFEST);
        });
    });

    describe('getTracksForTypeFromManifest', () => {
        it('throws when streaming is not initialized', () => {
            const manifestApi = createUnderTest({ streamingInitialized: false });

            expect(() => manifestApi.getTracksForTypeFromManifest(Constants.AUDIO, MANIFEST))
                .toThrow(STREAMING_NOT_INITIALIZED_ERROR);
        });

        it('returns the media infos of the given stream', () => {
            const streamInfo = { id: 'stream-2' };
            const manifestApi = createUnderTest();

            const result = manifestApi.getTracksForTypeFromManifest(Constants.AUDIO, MANIFEST, streamInfo);

            expect(result).toEqual(['media-info']);
            expect(state.adapter.getStreamsInfo).not.toHaveBeenCalled();
            expect(state.adapter.getAllMediaInfoForType).toHaveBeenCalledWith(streamInfo, Constants.AUDIO, MANIFEST);
        });

        it('uses the first stream of the manifest when no stream is given', () => {
            const manifestApi = createUnderTest();

            const result = manifestApi.getTracksForTypeFromManifest(Constants.VIDEO, MANIFEST);

            expect(result).toEqual(['media-info']);
            expect(state.adapter.getStreamsInfo).toHaveBeenCalledWith(MANIFEST, 1);
            expect(state.adapter.getAllMediaInfoForType).toHaveBeenCalledWith(STREAM_INFO, Constants.VIDEO, MANIFEST);
        });

        it('returns an empty list when the manifest has no stream', () => {
            state.adapter.getStreamsInfo.mockReturnValue([]);
            const manifestApi = createUnderTest();

            const result = manifestApi.getTracksForTypeFromManifest(Constants.VIDEO, MANIFEST);

            expect(result).toEqual([]);
            expect(state.adapter.getAllMediaInfoForType).not.toHaveBeenCalled();
        });
    });

    describe('getSource', () => {
        it('throws when no source is attached', () => {
            const manifestApi = createUnderTest();

            expect(() => manifestApi.getSource()).toThrow(SOURCE_NOT_ATTACHED_ERROR);
        });

        it('returns the attached source', () => {
            const manifestApi = createUnderTest({ source: 'https://example.com/manifest.mpd' });

            expect(manifestApi.getSource()).toBe('https://example.com/manifest.mpd');
        });
    });

    describe('updateSource', () => {
        it('stores the new source and loads it without resetting the player', () => {
            const manifestApi = createUnderTest({ source: 'https://example.com/old.mpd' });

            manifestApi.updateSource('https://example.com/new.mpd?token=2');

            expect(manifestApi.getSource()).toBe('https://example.com/new.mpd?token=2');
            expect(state.streamController.load).toHaveBeenCalledWith('https://example.com/new.mpd?token=2');
        });
    });

    describe('refreshManifest', () => {
        it('throws when the media player is not initialized', () => {
            const manifestApi = createUnderTest({ mediaPlayerInitialized: false });

            expect(() => manifestApi.refreshManifest(vi.fn())).toThrow(MEDIA_PLAYER_NOT_INITIALIZED_ERROR);
            expect(state.streamController.refreshManifest).not.toHaveBeenCalled();
        });

        it('calls back with the source error and does not refresh when the player is not ready', () => {
            mediaPlayer.isReady.mockReturnValue(false);
            const manifestApi = createUnderTest();
            const callback = vi.fn();

            manifestApi.refreshManifest(callback);

            expect(callback).toHaveBeenCalledWith(null, SOURCE_NOT_ATTACHED_ERROR);
            expect(state.streamController.refreshManifest).not.toHaveBeenCalled();
        });

        it('throws a TypeError without a callback when the player is not ready', () => {
            mediaPlayer.isReady.mockReturnValue(false);
            const manifestApi = createUnderTest();

            // Current behaviour, not the intended one (#5312): the callback is optional elsewhere in this method, but
            // the not-ready path calls it without checking that it is a function
            expect(() => manifestApi.refreshManifest()).toThrow(TypeError);
        });

        it('refreshes the manifest without registering a handler when no callback is given', () => {
            const onSpy = vi.spyOn(eventBus, 'on');
            const manifestApi = createUnderTest();

            manifestApi.refreshManifest();

            expect(state.streamController.refreshManifest).toHaveBeenCalledOnce();
            expect(onSpy).not.toHaveBeenCalled();
        });

        it('calls back with the loaded manifest once and then removes its handler', () => {
            const manifestApi = createUnderTest();
            const callback = vi.fn();

            manifestApi.refreshManifest(callback);
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: state.manifestLoader, manifest: MANIFEST });
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                sender: state.manifestLoader,
                manifest: { other: true }
            });

            expect(state.streamController.refreshManifest).toHaveBeenCalledOnce();
            expect(callback).toHaveBeenCalledOnce();
            expect(callback).toHaveBeenCalledWith(MANIFEST);
        });

        it('waits for the player\'s own loader, ignoring a manifest another loader loaded', () => {
            const manifestApi = createUnderTest();
            const callback = vi.fn();

            manifestApi.refreshManifest(callback);
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: {}, manifest: { other: true } });
            expect(callback).not.toHaveBeenCalled();

            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: state.manifestLoader, manifest: MANIFEST });
            expect(callback).toHaveBeenCalledOnce();
            expect(callback).toHaveBeenCalledWith(MANIFEST);
        });

        it('calls back with the error when loading the manifest fails', () => {
            const manifestApi = createUnderTest();
            const callback = vi.fn();
            const error = { code: 25, message: 'manifest load failed' };

            manifestApi.refreshManifest(callback);
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: state.manifestLoader, error });
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: state.manifestLoader, manifest: MANIFEST });

            expect(callback).toHaveBeenCalledOnce();
            expect(callback).toHaveBeenCalledWith(null, error);
        });
    });

    describe('getActiveStream', () => {
        it('throws when streaming is not initialized', () => {
            const manifestApi = createUnderTest({ streamingInitialized: false });

            expect(() => manifestApi.getActiveStream()).toThrow(STREAMING_NOT_INITIALIZED_ERROR);
        });

        it('returns the stream of the active stream info', () => {
            const manifestApi = createUnderTest();

            const result = manifestApi.getActiveStream();

            expect(result).toBe('active-stream');
            expect(state.streamController.getStreamById).toHaveBeenCalledWith(STREAM_INFO.id);
        });

        it('returns null when there is no active stream info', () => {
            state.streamController.getActiveStreamInfo.mockReturnValue(null);
            const manifestApi = createUnderTest();

            expect(manifestApi.getActiveStream()).toBe(null);
            expect(state.streamController.getStreamById).not.toHaveBeenCalled();
        });
    });

    describe('getDashAdapter', () => {
        it('returns the adapter of the state', () => {
            const manifestApi = createUnderTest();

            expect(manifestApi.getDashAdapter()).toBe(state.adapter);
        });
    });

    [
        { method: 'triggerSteeringRequest', controllerMethod: 'loadSteeringData', expected: 'steering-promise' },
        {
            method: 'getCurrentSteeringResponseData',
            controllerMethod: 'getCurrentSteeringResponseData',
            expected: 'steering-data'
        }
    ].forEach(({ method, controllerMethod, expected }) => {
        describe(method, () => {
            it(`returns the result of the content steering controller's ${controllerMethod}`, () => {
                const manifestApi = createUnderTest();

                const result = manifestApi[method]();

                expect(result).toBe(expected);
                expect(state.contentSteeringController[controllerMethod]).toHaveBeenCalledOnce();
            });

            it('returns undefined without a content steering controller', () => {
                const manifestApi = createUnderTest({ contentSteeringController: null });

                expect(manifestApi[method]()).toBe(undefined);
            });
        });
    });

    describe('getManifest', () => {
        it('returns the value of the manifest model', () => {
            const manifestApi = createUnderTest();

            expect(manifestApi.getManifest()).toBe(MANIFEST);
        });
    });

    describe('getAvailableBaseUrls', () => {
        it('returns the base URLs of the current manifest', () => {
            const manifestApi = createUnderTest();

            const result = manifestApi.getAvailableBaseUrls();

            expect(result).toEqual(['base-url']);
            expect(state.baseURLController.getBaseUrls).toHaveBeenCalledWith(MANIFEST);
        });

        it('returns an empty list without a manifest', () => {
            state.manifestModel.getValue.mockReturnValue(null);
            const manifestApi = createUnderTest();

            const result = manifestApi.getAvailableBaseUrls();

            expect(result).toEqual([]);
            expect(state.baseURLController.getBaseUrls).not.toHaveBeenCalled();
        });
    });

    describe('getAvailableLocations', () => {
        it('returns the manifest locations followed by the synthesized locations', () => {
            const manifestApi = createUnderTest();

            const result = manifestApi.getAvailableLocations();

            expect(result).toEqual(['location-1', 'synthesized-1']);
            expect(state.adapter.getLocation).toHaveBeenCalledWith(MANIFEST);
            expect(state.contentSteeringController.getSynthesizedLocationElements)
                .toHaveBeenCalledWith(['location-1']);
        });

        it('returns an empty list without a manifest', () => {
            state.manifestModel.getValue.mockReturnValue(null);
            const manifestApi = createUnderTest();

            const result = manifestApi.getAvailableLocations();

            expect(result).toEqual([]);
            expect(state.adapter.getLocation).not.toHaveBeenCalled();
        });
    });
});
