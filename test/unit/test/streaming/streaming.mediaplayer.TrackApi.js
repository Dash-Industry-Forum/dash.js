import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import TrackApi from '../../../../src/streaming/mediaplayer/TrackApi.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import {
    ARRAY_NOT_SUPPORTED_ERROR,
    MEDIA_PLAYER_NOT_INITIALIZED_ERROR,
    STREAMING_NOT_INITIALIZED_ERROR
} from '../../../../src/streaming/mediaplayer/MediaPlayerApiErrors.js';

describe('TrackApi', () => {
    const STREAM_INFO = { id: 'stream-1' };
    const REPRESENTATION = { id: 'video-720', bandwidth: 3000000 };
    let context;
    let state;
    let mediaPlayer;
    let activeStream;
    let thumbnailController;

    function createUnderTest(stateOverrides = {}) {
        state = { ...state, ...stateOverrides };
        const trackApi = TrackApi(context).create();
        trackApi.setConfig({ state, mediaPlayer });
        return trackApi;
    }

    function createThroughputController() {
        return {
            getAverageLatency: vi.fn(() => 42),
            getAverageThroughput: vi.fn(() => 5000),
            getSafeAverageThroughput: vi.fn(() => 4500),
            getRawThroughputData: vi.fn(() => [{ value: 1 }])
        };
    }

    beforeEach(() => {
        context = {};
        thumbnailController = {
            getCurrentTrack: vi.fn(() => 'thumbnail-track'),
            setTrackById: vi.fn(),
            setTrackByIndex: vi.fn(),
            provide: vi.fn(() => 'provided')
        };
        activeStream = {
            getThumbnailController: vi.fn(() => thumbnailController),
            getCurrentRepresentationForType: vi.fn(() => REPRESENTATION),
            getRepresentationForTypeById: vi.fn(() => REPRESENTATION),
            getRepresentationForTypeByIndex: vi.fn(() => REPRESENTATION),
            getRepresentationsByType: vi.fn(() => [REPRESENTATION])
        };
        mediaPlayer = {
            getActiveStream: vi.fn(() => activeStream),
            getDvrSeekOffset: vi.fn((time) => time + 100)
        };
        state = {
            mediaPlayerInitialized: true,
            streamingInitialized: true,
            throughputController: createThroughputController(),
            abrController: { manuallySetPlaybackQuality: vi.fn() },
            streamController: {
                getActiveStreamInfo: vi.fn(() => STREAM_INFO),
                getStreamById: vi.fn(),
                getStreamForTime: vi.fn(() => activeStream)
            },
            mediaController: {
                getTracksFor: vi.fn(() => []),
                getCurrentTrackFor: vi.fn(() => 'current-track'),
                setInitialSettings: vi.fn(),
                getInitialSettings: vi.fn(() => 'initial-settings'),
                setTrack: vi.fn()
            },
            playbackController: { getIsDynamic: vi.fn(() => false) },
            protectionController: null,
            settings: Settings(context).getInstance(),
            logger: { error: vi.fn(), warn: vi.fn() }
        };
    });

    describe('setConfig', () => {
        [
            { title: 'no config', config: undefined },
            { title: 'a config without state and mediaPlayer', config: {} }
        ].forEach(({ title, config }) => {
            it(`keeps the previous state and mediaPlayer when called with ${title}`, () => {
                const trackApi = createUnderTest();

                trackApi.setConfig(config);

                expect(trackApi.getCurrentRepresentationForType(Constants.VIDEO)).toBe(REPRESENTATION);
                expect(mediaPlayer.getActiveStream).toHaveBeenCalledOnce();
            });
        });

        it('uses the mediaPlayer of the latest config', () => {
            const trackApi = createUnderTest();
            const otherMediaPlayer = { getActiveStream: vi.fn(() => null) };

            trackApi.setConfig({ mediaPlayer: otherMediaPlayer });
            const result = trackApi.getCurrentRepresentationForType(Constants.VIDEO);

            expect(result).toBe(null);
            expect(otherMediaPlayer.getActiveStream).toHaveBeenCalledOnce();
            expect(mediaPlayer.getActiveStream).not.toHaveBeenCalled();
        });
    });

    describe('throughput getters', () => {
        [
            { method: 'getAverageLatency', expected: 42 },
            { method: 'getAverageThroughput', expected: 5000 },
            { method: 'getSafeAverageThroughput', expected: 4500 }
        ].forEach(({ method, expected }) => {
            it(`${method} passes the arguments to the throughput controller and returns its value`, () => {
                const trackApi = createUnderTest();

                const result = trackApi[method](Constants.AUDIO, 'ewma', 5);

                expect(result).toBe(expected);
                expect(state.throughputController[method]).toHaveBeenCalledWith(Constants.AUDIO, 'ewma', 5);
            });

            it(`${method} uses video, no calculation mode and NaN sample size by default`, () => {
                const trackApi = createUnderTest();

                trackApi[method]();

                expect(state.throughputController[method]).toHaveBeenCalledWith(Constants.VIDEO, null, NaN);
            });

            it(`${method} returns 0 without a throughput controller`, () => {
                const trackApi = createUnderTest({ throughputController: null });

                expect(trackApi[method]()).toBe(0);
            });
        });

        it('getRawThroughputData returns the raw data of the requested type', () => {
            const trackApi = createUnderTest();

            const result = trackApi.getRawThroughputData(Constants.AUDIO);

            expect(result).toEqual([{ value: 1 }]);
            expect(state.throughputController.getRawThroughputData).toHaveBeenCalledWith(Constants.AUDIO);
        });

        it('getRawThroughputData uses video by default', () => {
            const trackApi = createUnderTest();

            trackApi.getRawThroughputData();

            expect(state.throughputController.getRawThroughputData).toHaveBeenCalledWith(Constants.VIDEO);
        });

        it('getRawThroughputData returns an empty list without a throughput controller', () => {
            const trackApi = createUnderTest({ throughputController: null });

            expect(trackApi.getRawThroughputData()).toEqual([]);
        });
    });

    describe('getCurrentRepresentationForType', () => {
        it('throws when streaming is not initialized', () => {
            const trackApi = createUnderTest({ streamingInitialized: false });

            expect(() => trackApi.getCurrentRepresentationForType(Constants.VIDEO))
                .toThrow(STREAMING_NOT_INITIALIZED_ERROR);
        });

        it('returns null for a type other than video, audio or image', () => {
            const trackApi = createUnderTest();

            const result = trackApi.getCurrentRepresentationForType(Constants.TEXT);

            expect(result).toBe(null);
            expect(mediaPlayer.getActiveStream).not.toHaveBeenCalled();
        });

        it('returns null when there is no active stream', () => {
            mediaPlayer.getActiveStream.mockReturnValue(null);
            const trackApi = createUnderTest();

            expect(trackApi.getCurrentRepresentationForType(Constants.VIDEO)).toBe(null);
        });

        [Constants.VIDEO, Constants.AUDIO].forEach((type) => {
            it(`returns the current ${type} representation of the active stream`, () => {
                const trackApi = createUnderTest();

                const result = trackApi.getCurrentRepresentationForType(type);

                expect(result).toBe(REPRESENTATION);
                expect(activeStream.getCurrentRepresentationForType).toHaveBeenCalledWith(type);
            });
        });

        it('returns the current thumbnail track for the image type', () => {
            const trackApi = createUnderTest();

            const result = trackApi.getCurrentRepresentationForType(Constants.IMAGE);

            expect(result).toBe('thumbnail-track');
            expect(activeStream.getCurrentRepresentationForType).not.toHaveBeenCalled();
        });

        it('returns -1 for the image type when the stream has no thumbnail controller', () => {
            activeStream.getThumbnailController.mockReturnValue(null);
            const trackApi = createUnderTest();

            const result = trackApi.getCurrentRepresentationForType(Constants.IMAGE);

            // Current behaviour, not the intended one (#5312): returns -1, although documented to return a
            // Representation or null
            expect(result).toBe(-1);
        });
    });

    [
        {
            method: 'setRepresentationForTypeById',
            streamMethod: 'getRepresentationForTypeById',
            thumbnailMethod: 'setTrackById',
            key: 'video-720'
        },
        {
            method: 'setRepresentationForTypeByIndex',
            streamMethod: 'getRepresentationForTypeByIndex',
            thumbnailMethod: 'setTrackByIndex',
            key: 2
        }
    ].forEach(({ method, streamMethod, thumbnailMethod, key }) => {
        describe(method, () => {
            it('ignores a type other than video, audio or image, even before streaming is initialized', () => {
                const trackApi = createUnderTest({ streamingInitialized: false });

                trackApi[method](Constants.TEXT, key);

                expect(mediaPlayer.getActiveStream).not.toHaveBeenCalled();
            });

            it('throws when streaming is not initialized', () => {
                const trackApi = createUnderTest({ streamingInitialized: false });

                expect(() => trackApi[method](Constants.VIDEO, key)).toThrow(STREAMING_NOT_INITIALIZED_ERROR);
            });

            it('does nothing when there is no active stream', () => {
                mediaPlayer.getActiveStream.mockReturnValue(null);
                const trackApi = createUnderTest();

                trackApi[method](Constants.VIDEO, key);

                expect(state.abrController.manuallySetPlaybackQuality).not.toHaveBeenCalled();
            });

            [Constants.VIDEO, Constants.AUDIO].forEach((type) => {
                it(`sets the ${type} representation manually without replacing segments by default`, () => {
                    const trackApi = createUnderTest();

                    trackApi[method](type, key);

                    expect(activeStream[streamMethod]).toHaveBeenCalledWith(type, key);
                    expect(state.abrController.manuallySetPlaybackQuality)
                        .toHaveBeenCalledWith(type, STREAM_INFO, REPRESENTATION, { forceReplace: false });
                });
            });

            it('passes forceReplace to the ABR controller', () => {
                const trackApi = createUnderTest();

                trackApi[method](Constants.VIDEO, key, true);

                expect(state.abrController.manuallySetPlaybackQuality)
                    .toHaveBeenCalledWith(Constants.VIDEO, STREAM_INFO, REPRESENTATION, { forceReplace: true });
            });

            it('does not change the quality when the stream has no matching representation', () => {
                activeStream[streamMethod].mockReturnValue(null);
                const trackApi = createUnderTest();

                trackApi[method](Constants.AUDIO, key);

                expect(state.abrController.manuallySetPlaybackQuality).not.toHaveBeenCalled();
            });

            it('sets the thumbnail track for the image type', () => {
                const trackApi = createUnderTest();

                trackApi[method](Constants.IMAGE, key);

                expect(thumbnailController[thumbnailMethod]).toHaveBeenCalledWith(key);
                expect(activeStream[streamMethod]).not.toHaveBeenCalled();
                expect(state.abrController.manuallySetPlaybackQuality).not.toHaveBeenCalled();
            });

            it('does nothing for the image type when the stream has no thumbnail controller', () => {
                activeStream.getThumbnailController.mockReturnValue(null);
                const trackApi = createUnderTest();

                trackApi[method](Constants.IMAGE, key);

                expect(thumbnailController[thumbnailMethod]).not.toHaveBeenCalled();
                expect(state.abrController.manuallySetPlaybackQuality).not.toHaveBeenCalled();
            });
        });
    });

    [
        { method: 'getRepresentationsByType', filterBySettings: true },
        { method: 'getRepresentationsByTypeUnfiltered', filterBySettings: false }
    ].forEach(({ method, filterBySettings }) => {
        describe(method, () => {
            it('throws when streaming is not initialized', () => {
                const trackApi = createUnderTest({ streamingInitialized: false });

                expect(() => trackApi[method](Constants.VIDEO)).toThrow(STREAMING_NOT_INITIALIZED_ERROR);
            });

            it(`returns the representations of the active stream with filterBySettings ${filterBySettings}`, () => {
                const trackApi = createUnderTest();

                const result = trackApi[method](Constants.VIDEO);

                expect(result).toEqual([REPRESENTATION]);
                expect(activeStream.getRepresentationsByType).toHaveBeenCalledWith(Constants.VIDEO, filterBySettings);
                expect(state.streamController.getStreamById).not.toHaveBeenCalled();
            });

            it('returns the representations of the stream with the given id', () => {
                const otherStream = { getRepresentationsByType: vi.fn(() => ['other']) };
                state.streamController.getStreamById.mockReturnValue(otherStream);
                const trackApi = createUnderTest();

                const result = trackApi[method](Constants.AUDIO, 'stream-2');

                expect(result).toEqual(['other']);
                expect(state.streamController.getStreamById).toHaveBeenCalledWith('stream-2');
                expect(otherStream.getRepresentationsByType).toHaveBeenCalledWith(Constants.AUDIO, filterBySettings);
                expect(mediaPlayer.getActiveStream).not.toHaveBeenCalled();
            });

            it('returns an empty list when the stream does not exist', () => {
                mediaPlayer.getActiveStream.mockReturnValue(null);
                const trackApi = createUnderTest();

                expect(trackApi[method](Constants.VIDEO)).toEqual([]);
            });
        });
    });

    describe('getTracksFor', () => {
        const TRACKS = [
            { id: 'a', normalizedKeyIds: new Set(['key-a']) },
            { id: 'b', normalizedKeyIds: new Set(['key-b']) }
        ];

        it('throws when streaming is not initialized', () => {
            const trackApi = createUnderTest({ streamingInitialized: false });

            expect(() => trackApi.getTracksFor(Constants.AUDIO)).toThrow(STREAMING_NOT_INITIALIZED_ERROR);
        });

        it('returns an empty list when there is no active stream', () => {
            state.streamController.getActiveStreamInfo.mockReturnValue(null);
            const trackApi = createUnderTest();

            const result = trackApi.getTracksFor(Constants.AUDIO);

            expect(result).toEqual([]);
            expect(state.mediaController.getTracksFor).not.toHaveBeenCalled();
        });

        it('returns all tracks of the active stream when there is no protection controller', () => {
            state.mediaController.getTracksFor.mockReturnValue(TRACKS);
            const trackApi = createUnderTest();

            const result = trackApi.getTracksFor(Constants.AUDIO);

            expect(result).toEqual(TRACKS);
            expect(state.mediaController.getTracksFor).toHaveBeenCalledWith(Constants.AUDIO, STREAM_INFO.id);
        });

        it('returns only the tracks whose keys are usable', () => {
            state.mediaController.getTracksFor.mockReturnValue(TRACKS);
            const protectionController = { areKeyIdsUsable: vi.fn((keyIds) => keyIds.has('key-b')) };
            const trackApi = createUnderTest({ protectionController });

            const result = trackApi.getTracksFor(Constants.AUDIO);

            expect(result).toEqual([TRACKS[1]]);
            expect(protectionController.areKeyIdsUsable).toHaveBeenCalledWith(TRACKS[0].normalizedKeyIds);
        });
    });

    describe('getCurrentTrackFor', () => {
        it('throws when streaming is not initialized', () => {
            const trackApi = createUnderTest({ streamingInitialized: false });

            expect(() => trackApi.getCurrentTrackFor(Constants.AUDIO)).toThrow(STREAMING_NOT_INITIALIZED_ERROR);
        });

        it('returns the current track of the active stream', () => {
            const trackApi = createUnderTest();

            const result = trackApi.getCurrentTrackFor(Constants.AUDIO);

            expect(result).toBe('current-track');
            expect(state.mediaController.getCurrentTrackFor).toHaveBeenCalledWith(Constants.AUDIO, STREAM_INFO.id);
        });

        it('returns null when there is no active stream', () => {
            state.streamController.getActiveStreamInfo.mockReturnValue(null);
            const trackApi = createUnderTest();

            expect(trackApi.getCurrentTrackFor(Constants.AUDIO)).toBe(null);
        });
    });

    describe('setCurrentTrack', () => {
        const TRACK = { index: 3, normalizedKeyIds: new Set(['key']) };

        it('throws when streaming is not initialized', () => {
            const trackApi = createUnderTest({ streamingInitialized: false });

            expect(() => trackApi.setCurrentTrack(TRACK)).toThrow(STREAMING_NOT_INITIALIZED_ERROR);
        });

        it('sets the track and saves its settings by default when there is no protection controller', () => {
            const trackApi = createUnderTest();

            trackApi.setCurrentTrack(TRACK);

            expect(state.mediaController.setTrack).toHaveBeenCalledWith(TRACK, { noSettingsSave: false });
        });

        it('passes noSettingsSave to the media controller when the keys are usable', () => {
            const protectionController = { areKeyIdsUsable: vi.fn(() => true) };
            const trackApi = createUnderTest({ protectionController });

            trackApi.setCurrentTrack(TRACK, true);

            expect(protectionController.areKeyIdsUsable).toHaveBeenCalledWith(TRACK.normalizedKeyIds);
            expect(state.mediaController.setTrack).toHaveBeenCalledWith(TRACK, { noSettingsSave: true });
        });

        it('logs an error and keeps the track when its keys are not usable', () => {
            const protectionController = { areKeyIdsUsable: vi.fn(() => false) };
            const trackApi = createUnderTest({ protectionController });

            trackApi.setCurrentTrack(TRACK);

            expect(state.mediaController.setTrack).not.toHaveBeenCalled();
            expect(state.logger.error).toHaveBeenCalledWith(
                'Can not switch to track with index 3 because key is not usable'
            );
        });
    });

    describe('getInitialMediaSettingsFor', () => {
        it('throws when the media player is not initialized', () => {
            const trackApi = createUnderTest({ mediaPlayerInitialized: false });

            expect(() => trackApi.getInitialMediaSettingsFor(Constants.AUDIO))
                .toThrow(MEDIA_PLAYER_NOT_INITIALIZED_ERROR);
        });

        it('returns the initial settings of the media controller', () => {
            const trackApi = createUnderTest();

            const result = trackApi.getInitialMediaSettingsFor(Constants.AUDIO);

            expect(result).toBe('initial-settings');
            expect(state.mediaController.getInitialSettings).toHaveBeenCalledWith(Constants.AUDIO);
        });
    });

    describe('setInitialMediaSettingsFor', () => {
        function setAndGetSettings(value) {
            const trackApi = createUnderTest();
            trackApi.setInitialMediaSettingsFor(Constants.AUDIO, value);
            return state.mediaController.setInitialSettings.mock.calls[0][1];
        }

        it('throws when the media player is not initialized', () => {
            const trackApi = createUnderTest({ mediaPlayerInitialized: false });

            expect(() => trackApi.setInitialMediaSettingsFor(Constants.AUDIO, {}))
                .toThrow(MEDIA_PLAYER_NOT_INITIALIZED_ERROR);
            expect(state.mediaController.setInitialSettings).not.toHaveBeenCalled();
        });

        it('passes an empty object for empty settings', () => {
            const trackApi = createUnderTest();

            trackApi.setInitialMediaSettingsFor(Constants.AUDIO, {});

            expect(state.mediaController.setInitialSettings).toHaveBeenCalledWith(Constants.AUDIO, {});
        });

        it('copies id, lang, index and codec unchanged', () => {
            const lang = /de|deu/;

            const result = setAndGetSettings({ id: 'audio-1', lang, index: 2, codec: 'audio/mp4;codecs="ec-3"' });

            expect(result).toEqual({ id: 'audio-1', lang, index: 2, codec: 'audio/mp4;codecs="ec-3"' });
        });

        it('drops an index that is not a number', () => {
            const result = setAndGetSettings({ index: 'first' });

            expect(result).toEqual({});
        });

        it('drops unknown properties', () => {
            const result = setAndGetSettings({ lang: 'en', unknown: 'value' });

            expect(result).toEqual({ lang: 'en' });
        });

        [
            { name: 'viewpoint', defaultKey: 'viewpoint' },
            { name: 'audioChannelConfiguration', defaultKey: 'audioChannelConfiguration' },
            { name: 'role', defaultKey: 'role' },
            { name: 'accessibility', defaultKey: 'accessibility' }
        ].forEach(({ name, defaultKey }) => {
            it(`uses the default scheme and logs a warning for a ${name} given as a primitive`, () => {
                const defaultSchemeIdUri = state.settings.get().streaming.defaultSchemeIdUri[defaultKey];

                const result = setAndGetSettings({ [name]: 'value-1' });

                expect(result[name]).toEqual({ schemeIdUri: defaultSchemeIdUri, value: 'value-1' });
                expect(state.logger.warn).toHaveBeenCalledWith(
                    `No schemeIdUri provided for ${name}, using default "${defaultSchemeIdUri}"`
                );
            });

            it(`keeps the scheme and value of a ${name} given as an object`, () => {
                const result = setAndGetSettings({ [name]: { schemeIdUri: 'urn:custom', value: 'v' } });

                expect(result[name]).toEqual({ schemeIdUri: 'urn:custom', value: 'v' });
                expect(state.logger.warn).not.toHaveBeenCalled();
            });

            it(`fills a ${name} object without scheme and value with empty strings`, () => {
                const result = setAndGetSettings({ [name]: {} });

                expect(result[name]).toEqual({ schemeIdUri: '', value: '' });
            });

            it(`throws for a ${name} given as an array`, () => {
                const trackApi = createUnderTest();

                expect(() => trackApi.setInitialMediaSettingsFor(Constants.AUDIO, { [name]: ['main'] }))
                    .toThrow(ARRAY_NOT_SUPPORTED_ERROR);
                expect(state.mediaController.setInitialSettings).not.toHaveBeenCalled();
            });
        });

        ['viewpoint', 'audioChannelConfiguration', 'accessibility'].forEach((name) => {
            [null, ''].forEach((value) => {
                it(`unsets ${name} when it is ${JSON.stringify(value)}`, () => {
                    const result = setAndGetSettings({ [name]: value });

                    expect(result).toEqual({ [name]: null });
                });
            });
        });

        it('ignores a role of null', () => {
            const result = setAndGetSettings({ role: null });

            expect(result).toEqual({});
        });

        it('throws a TypeError for an empty role string', () => {
            const trackApi = createUnderTest();

            // Current behaviour, not the intended one (#5312): an empty string should unset the role (like the other
            // descriptors), but the 'Main' check dereferences the null result
            expect(() => trackApi.setInitialMediaSettingsFor(Constants.AUDIO, { role: '' })).toThrow(TypeError);
        });

        [
            { title: 'the primitive Main', role: 'Main' },
            { title: 'Main with the DASH role scheme', role: { schemeIdUri: Constants.DASH_ROLE_SCHEME_ID, value: 'Main' } }
        ].forEach(({ title, role }) => {
            it(`rewrites ${title} to main`, () => {
                const result = setAndGetSettings({ role });

                expect(result.role).toEqual({ schemeIdUri: Constants.DASH_ROLE_SCHEME_ID, value: DashConstants.MAIN });
            });
        });

        it('keeps Main with a scheme other than the DASH role scheme', () => {
            const result = setAndGetSettings({ role: { schemeIdUri: 'urn:custom', value: 'Main' } });

            expect(result.role).toEqual({ schemeIdUri: 'urn:custom', value: 'Main' });
        });
    });

    describe('provideThumbnail', () => {
        it('does nothing when the callback is not a function', () => {
            const trackApi = createUnderTest();

            const result = trackApi.provideThumbnail(10, 'not-a-function');

            expect(result).toBe(undefined);
            expect(state.streamController.getStreamForTime).not.toHaveBeenCalled();
        });

        it('calls back with null for a negative time', () => {
            const trackApi = createUnderTest();
            const callback = vi.fn();

            trackApi.provideThumbnail(-1, callback);

            expect(callback).toHaveBeenCalledWith(null);
            expect(state.streamController.getStreamForTime).not.toHaveBeenCalled();
        });

        it('provides the thumbnail of the stream at the given time for static content', () => {
            const trackApi = createUnderTest();
            const callback = vi.fn();

            const result = trackApi.provideThumbnail(10, callback);

            expect(result).toBe('provided');
            expect(mediaPlayer.getDvrSeekOffset).not.toHaveBeenCalled();
            expect(state.streamController.getStreamForTime).toHaveBeenCalledWith(10);
            expect(thumbnailController.provide).toHaveBeenCalledWith(10, callback);
        });

        it('provides the thumbnail for time 0', () => {
            const trackApi = createUnderTest();
            const callback = vi.fn();

            trackApi.provideThumbnail(0, callback);

            expect(callback).not.toHaveBeenCalled();
            expect(thumbnailController.provide).toHaveBeenCalledWith(0, callback);
        });

        it('converts the time with the DVR seek offset for dynamic content', () => {
            state.playbackController.getIsDynamic.mockReturnValue(true);
            const trackApi = createUnderTest();
            const callback = vi.fn();

            trackApi.provideThumbnail(10, callback);

            expect(mediaPlayer.getDvrSeekOffset).toHaveBeenCalledWith(10);
            expect(state.streamController.getStreamForTime).toHaveBeenCalledWith(110);
            expect(thumbnailController.provide).toHaveBeenCalledWith(110, callback);
        });

        it('calls back with null when there is no stream at the given time', () => {
            state.streamController.getStreamForTime.mockReturnValue(null);
            const trackApi = createUnderTest();
            const callback = vi.fn();

            trackApi.provideThumbnail(10, callback);

            expect(callback).toHaveBeenCalledWith(null);
        });

        it('calls back with null when the stream has no thumbnail controller', () => {
            activeStream.getThumbnailController.mockReturnValue(null);
            const trackApi = createUnderTest();
            const callback = vi.fn();

            trackApi.provideThumbnail(10, callback);

            expect(callback).toHaveBeenCalledWith(null);
            expect(thumbnailController.provide).not.toHaveBeenCalled();
        });
    });
});
