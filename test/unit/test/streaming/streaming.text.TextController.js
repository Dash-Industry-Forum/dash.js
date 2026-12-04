import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import TextController from '../../../../src/streaming/text/TextController.js';
import VoHelper from '../../helpers/VOHelper.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';
import MediaControllerMock from '../../mocks/MediaControllerMock.js';
import BaseURLControllerMock from '../../mocks/BaseURLControllerMock.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import Settings from '../../../../src/core/Settings.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';

describe('TextController', () => {
    const FORCED_ROLE = { schemeIdUri: Constants.DASH_ROLE_SCHEME_ID, value: DashConstants.FORCED_SUBTITLE };
    const MAIN_ROLE = { schemeIdUri: Constants.DASH_ROLE_SCHEME_ID, value: 'main' };

    let context;
    let settings;
    let eventBus;
    let streamInfo;
    let videoModelMock;
    let mediaControllerMock;
    let textController;
    // Set by createWithStubs
    let stubs;
    let mediaController;
    let videoModel;

    function createUnderTest(overrides = {}) {
        const controller = TextController(context).create({
            videoModel: videoModelMock,
            mediaController: mediaControllerMock,
            baseURLController: new BaseURLControllerMock(),
            adapter: new AdapterMock(),
            streamInfo,
            settings,
            ...overrides
        });
        controller.initialize();
        controller.initializeForStream(streamInfo);
        return controller;
    }

    // Controller with two fragmented STPP tracks and the text tracks created
    function createWithFragmentedTracks() {
        const mediaInfo = {
            lang: 'ger',
            label: 'ger',
            labels: '',
            roles: ['main'],
            id: 'track1',
            mimeType: 'codecs="stpp',
            isFragmented: true,
            isEmbedded: false
        };
        const mediaInfo2 = {
            lang: 'eng',
            label: 'eng',
            labels: '',
            roles: ['alternate'],
            id: 'track2',
            mimeType: 'codecs="stpp',
            isFragmented: true,
            isEmbedded: false
        };
        const controller = createUnderTest();
        controller.addMediaInfosToBuffer(streamInfo, Constants.TEXT, [mediaInfo, mediaInfo2], null);
        controller.createTracks(streamInfo);
        return controller;
    }

    // Controller whose TextTracks, TextSourceBuffer and DVBFonts are stubs. textTrackInfos are the tracks of
    // TextTracks, currentTrackIdx the selected one, fragmentedTracks the fragmented media infos of the
    // TextSourceBuffer, currentTracks the current track per media type in the MediaController and config overrides
    // the controller config.
    function createWithStubs({
        textTrackInfos = [],
        currentTrackIdx = -1,
        fragmentedTracks = [],
        fonts = [],
        currentTracks = {},
        config = {}
    } = {}) {
        let trackIdx = currentTrackIdx;
        stubs = {
            configs: {},
            textTracks: {
                initialize: vi.fn(),
                createTracks: vi.fn(),
                deleteAllTextTracks: vi.fn(),
                disableManualTracks: vi.fn(),
                invalidateCueWindow: vi.fn(),
                setModeForTrackIdx: vi.fn(),
                updateTextTrackWindow: vi.fn(),
                manualCueProcessing: vi.fn(),
                getTrackIdxForId: vi.fn((id) => textTrackInfos.findIndex((info) => info.id === id)),
                getTextTrackInfos: () => textTrackInfos,
                getCurrentTrackIdx: () => trackIdx,
                setCurrentTrackIdx: vi.fn((idx) => {
                    trackIdx = idx;
                }),
                getCurrentTextTrackInfo: () => textTrackInfos[trackIdx]
            },
            textSourceBuffer: {
                initialize: vi.fn(),
                addMediaInfos: vi.fn(),
                addEmbeddedTrack: vi.fn(),
                getConfig: () => ({ fragmentedTracks }),
                setCurrentFragmentedTrackIdx: vi.fn(),
                resetMediaInfos: vi.fn(),
                resetEmbedded: vi.fn(),
                reset: vi.fn()
            },
            dvbFonts: {
                addFontsFromTracks: vi.fn(),
                getFonts: vi.fn(() => fonts),
                downloadFonts: vi.fn(),
                reset: vi.fn()
            }
        };
        Object.entries({ TextTracks: 'textTracks', TextSourceBuffer: 'textSourceBuffer', DVBFonts: 'dvbFonts' }).forEach(([name, stubName]) => {
            FactoryMaker.extend(name, (config) => {
                stubs.configs[stubName] = config;
                return stubs[stubName];
            }, false, context);
        });
        mediaController = {
            getCurrentTrackFor: vi.fn((type) => currentTracks[type]),
            getAvailablePreferredLanguages: vi.fn((tracks, defaultSettings) => defaultSettings.lang),
            matchSettings: vi.fn((defaultSettings, track) => defaultSettings.lang === track.lang),
            saveTextSettingsDisabled: vi.fn(),
            setTrack: vi.fn()
        };
        videoModel = {
            getTextTrack: vi.fn(() => null),
            getTime: vi.fn(() => 0)
        };
        textController = createUnderTest({ mediaController, videoModel, ...config });
        return textController;
    }

    function textTrackInfo(id, lang, { roles = [], isFragmented = false, isEmbedded = false, ...rest } = {}) {
        return { id, lang, kind: 'subtitles', isTTML: false, roles, isFragmented, isEmbedded, ...rest };
    }

    function triggerTextTracksQueueInitialized(tracks, index) {
        eventBus.trigger(Events.TEXT_TRACKS_QUEUE_INITIALIZED, { tracks, index, streamId: streamInfo.id });
    }

    // Does what TextTracks.createTracks does with the stubbed TextTracks: it selects the default track first and
    // then announces the tracks with the index of that track
    function initializeStubbedTextTracks(tracks, index) {
        stubs.textTracks.setCurrentTrackIdx(index);
        stubs.textTracks.setCurrentTrackIdx.mockClear();
        triggerTextTracksQueueInitialized(tracks, index);
    }

    function listen(event) {
        const listener = vi.fn();
        eventBus.on(event, listener);
        return listener;
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        settings = Settings(context).getInstance();
        streamInfo = new VoHelper().getDummyStreamInfo();
        videoModelMock = new VideoModelMock();
        mediaControllerMock = new MediaControllerMock();
    });

    afterEach(() => {
        textController.reset();
    });

    describe('enableText', () => {
        describe('with fragmented tracks', () => {
            beforeEach(() => {
                textController = createWithFragmentedTracks();
            });

            [-1, undefined, 'toto'].forEach((enable) => {
                it(`throws and keeps the text state when enable is ${enable}`, () => {
                    const textEnabled = textController.isTextEnabled();

                    const enableText = () => textController.enableText(streamInfo.id, enable);

                    expect(enableText).toThrow(Constants.BAD_ARGUMENT_ERROR);
                    expect(textController.isTextEnabled()).toBe(textEnabled);
                });
            });

            it('keeps the text state when it is set to its current value', () => {
                const textEnabled = textController.isTextEnabled();

                textController.enableText(streamInfo.id, textEnabled);

                expect(textController.isTextEnabled()).toBe(textEnabled);
            });
        });

        describe('with stubbed text tracks', () => {
            const tracks = [textTrackInfo('ger', 'ger'), textTrackInfo('eng', 'eng')];

            it('selects the last enabled track again when text is enabled after it was disabled', () => {
                createWithStubs({ textTrackInfos: tracks, currentTrackIdx: 1 });
                // The selected track (1) differs from the index of the event (0)
                triggerTextTracksQueueInitialized(tracks, 0);

                textController.enableText(streamInfo.id, false);
                const enabledAfterDisabling = textController.isTextEnabled();
                const result = textController.enableText(streamInfo.id, true);

                expect(result).toBe(true);
                expect(enabledAfterDisabling).toBe(false);
                expect(textController.isTextEnabled()).toBe(true);
                expect(stubs.textTracks.setCurrentTrackIdx.mock.calls).toEqual([[-1], [1]]);
            });

            it('selects the track index of the text tracks added event when text is enabled', () => {
                createWithStubs({ textTrackInfos: tracks });
                triggerTextTracksQueueInitialized(tracks, 0);
                textController.setTextTrack(streamInfo.id, -1);

                textController.enableText(streamInfo.id, true);

                expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(0);
            });

            it('disables text once the text tracks are added when it was disabled before', () => {
                const onTextTracksAdded = listen(Events.TEXT_TRACKS_ADDED);
                createWithStubs({ textTrackInfos: tracks });
                textController.setTextTrack(streamInfo.id, 0);

                textController.enableText(streamInfo.id, false);
                const callsBeforeTracksAdded = [...stubs.textTracks.setCurrentTrackIdx.mock.calls];
                triggerTextTracksQueueInitialized(tracks, 0);

                expect(callsBeforeTracksAdded).toEqual([[0]]);
                expect(stubs.textTracks.setCurrentTrackIdx.mock.calls).toEqual([[0], [-1]]);
                expect(onTextTracksAdded).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
            });
        });
    });

    describe('enableForcedTextStreaming', () => {
        beforeEach(() => {
            createWithStubs();
        });

        it('reports text as enabled while all tracks are disabled', () => {
            const enabledBefore = textController.isTextEnabled();

            const result = textController.enableForcedTextStreaming(true);

            expect(result).toBe(true);
            expect(enabledBefore).toBe(false);
            expect(textController.getAllTracksAreDisabled()).toBe(true);
            expect(textController.isTextEnabled()).toBe(true);
        });

        it('reports text as disabled again when forced streaming is turned off', () => {
            textController.enableForcedTextStreaming(true);

            textController.enableForcedTextStreaming(false);

            expect(textController.isTextEnabled()).toBe(false);
        });

        it('throws and keeps the state when the argument is not a boolean', () => {
            expect(() => textController.enableForcedTextStreaming('true')).toThrow(Constants.BAD_ARGUMENT_ERROR);
            expect(textController.isTextEnabled()).toBe(false);
        });
    });

    describe('initializeForStream', () => {
        it('creates and initializes the text tracks and the text source buffer of the stream', () => {
            const errHandler = {};
            const manifestModel = {};
            const timelineConverter = {};
            const adapter = new AdapterMock();
            const baseURLController = new BaseURLControllerMock();

            createWithStubs({ config: { errHandler, manifestModel, timelineConverter, adapter, baseURLController } });

            expect(stubs.configs.textTracks).toEqual({ videoModel, settings, streamInfo });
            expect(stubs.textTracks.initialize).toHaveBeenCalledOnce();
            expect(stubs.configs.textSourceBuffer).toEqual(expect.objectContaining({
                errHandler,
                adapter,
                dvbFonts: stubs.dvbFonts,
                manifestModel,
                mediaController,
                videoModel,
                textTracks: stubs.textTracks,
                streamInfo,
                settings,
                timelineConverter
            }));
            expect(stubs.textSourceBuffer.initialize).toHaveBeenCalledOnce();
            expect(stubs.configs.dvbFonts).toEqual({ adapter, baseURLController });
            expect(textController.getTextSourceBuffer(streamInfo)).toBe(stubs.textSourceBuffer);
        });

        it('starts with all tracks disabled', () => {
            createWithStubs();

            expect(textController.getAllTracksAreDisabled()).toBe(true);
            expect(textController.isTextEnabled()).toBe(false);
        });
    });

    describe('forwarding to the stream', () => {
        const otherStreamInfo = { id: 'otherStream' };

        beforeEach(() => {
            createWithStubs({ textTrackInfos: [textTrackInfo('eng', 'eng')], currentTrackIdx: 0 });
        });

        it('createTracks creates the tracks of the stream', () => {
            textController.createTracks(streamInfo);

            expect(stubs.textTracks.createTracks).toHaveBeenCalledOnce();
        });

        it('addMediaInfosToBuffer passes type, media infos and fragment model to the text source buffer', () => {
            const mediaInfos = [{ id: 'eng' }];
            const fragmentModel = {};

            textController.addMediaInfosToBuffer(streamInfo, Constants.TEXT, mediaInfos, fragmentModel);

            expect(stubs.textSourceBuffer.addMediaInfos)
                .toHaveBeenCalledWith(Constants.TEXT, mediaInfos, fragmentModel);
        });

        it('addMediaInfosToBuffer passes null as fragment model when none is given', () => {
            const mediaInfos = [{ id: 'eng' }];

            textController.addMediaInfosToBuffer(streamInfo, Constants.TEXT, mediaInfos);

            expect(stubs.textSourceBuffer.addMediaInfos).toHaveBeenCalledWith(Constants.TEXT, mediaInfos, null);
        });

        it('addEmbeddedTrack adds the media info to the text source buffer', () => {
            const mediaInfo = { id: 'CC1' };

            textController.addEmbeddedTrack(streamInfo, mediaInfo);

            expect(stubs.textSourceBuffer.addEmbeddedTrack).toHaveBeenCalledWith(mediaInfo);
        });

        it('getCurrentTrackIdx returns the current track index of the stream', () => {
            expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(0);
        });

        it('does nothing for a stream that was not initialized', () => {
            textController.createTracks(otherStreamInfo);
            textController.addMediaInfosToBuffer(otherStreamInfo, Constants.TEXT, []);
            textController.addEmbeddedTrack(otherStreamInfo, {});

            expect(stubs.textTracks.createTracks).not.toHaveBeenCalled();
            expect(stubs.textSourceBuffer.addMediaInfos).not.toHaveBeenCalled();
            expect(stubs.textSourceBuffer.addEmbeddedTrack).not.toHaveBeenCalled();
            expect(textController.getTextSourceBuffer(otherStreamInfo)).toBeUndefined();
        });
    });

    describe('text tracks added', () => {
        const ger = textTrackInfo('ger', 'ger', { roles: [MAIN_ROLE] });
        const eng = textTrackInfo('eng', 'eng', { roles: [MAIN_ROLE] });
        const tracks = [ger, eng];
        const currentTextTrack = {
            lang: 'eng',
            roles: ['main'],
            index: 1,
            codec: 'stpp',
            accessibility: ['description']
        };
        let onTextTracksAdded;

        function textTracksAddedEvent(enabled, index) {
            return expect.objectContaining({ enabled, index, tracks, streamId: streamInfo.id });
        }

        beforeEach(() => {
            onTextTracksAdded = listen(Events.TEXT_TRACKS_ADDED);
        });

        it('deselects and hides the default track and reports text as disabled when text is not enabled by default', () => {
            settings.update({ streaming: { text: { defaultEnabled: false } } });
            createWithStubs({ textTrackInfos: tracks, currentTracks: { text: currentTextTrack } });
            videoModel.getTextTrack.mockReturnValue({ mode: Constants.TEXT_SHOWING });

            initializeStubbedTextTracks(tracks, 0);

            expect(stubs.textTracks.setCurrentTrackIdx.mock.calls).toEqual([[-1]]);
            expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(-1);
            expect(stubs.textTracks.setModeForTrackIdx.mock.calls).toEqual([[0, Constants.TEXT_HIDDEN]]);
            expect(stubs.textTracks.disableManualTracks).toHaveBeenCalledOnce();
            expect(mediaController.setTrack).not.toHaveBeenCalled();
            expect(onTextTracksAdded).toHaveBeenCalledWith(textTracksAddedEvent(false, 0));
            expect(mediaController.saveTextSettingsDisabled).toHaveBeenCalled();
            expect(textController.getAllTracksAreDisabled()).toBe(true);
        });

        it('selects the track when text is not enabled by default but forced text streaming is on', () => {
            settings.update({ streaming: { text: { defaultEnabled: false } } });
            createWithStubs({ textTrackInfos: tracks, currentTracks: { text: currentTextTrack } });
            textController.enableForcedTextStreaming(true);

            initializeStubbedTextTracks(tracks, 0);

            expect(stubs.textTracks.setCurrentTrackIdx.mock.calls).toEqual([[1]]);
            expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(1);
            expect(onTextTracksAdded).toHaveBeenCalledWith(textTracksAddedEvent(true, 1));
            expect(textController.getAllTracksAreDisabled()).toBe(false);
        });

        it('selects the track that matches the settings of the current text track', () => {
            createWithStubs({ textTrackInfos: tracks, currentTracks: { text: currentTextTrack } });

            initializeStubbedTextTracks(tracks, 0);

            expect(mediaController.getAvailablePreferredLanguages).toHaveBeenCalledWith(tracks, {
                lang: 'eng',
                role: 'main',
                index: 1,
                codec: 'stpp',
                accessibility: 'description'
            });
            expect(stubs.textTracks.setCurrentTrackIdx.mock.calls).toEqual([[1]]);
            expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(1);
            expect(onTextTracksAdded).toHaveBeenCalledWith(textTracksAddedEvent(true, 1));
        });

        it('matches the tracks against the preferred language of the media controller', () => {
            createWithStubs({ textTrackInfos: tracks, currentTracks: { text: currentTextTrack } });
            mediaController.getAvailablePreferredLanguages.mockReturnValue('ger');

            initializeStubbedTextTracks(tracks, 1);

            expect(stubs.textTracks.setCurrentTrackIdx.mock.calls).toEqual([[0]]);
            expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(0);
            expect(onTextTracksAdded).toHaveBeenCalledWith(expect.objectContaining({ index: 0 }));
        });

        [
            { title: 'no track matches the current text track', currentTracks: { text: { ...currentTextTrack, lang: 'fre' } } },
            { title: 'there is no current text track', currentTracks: {} }
        ].forEach(({ title, currentTracks }) => {
            it(`keeps the default track of the event selected and enables text when ${title}`, () => {
                createWithStubs({ textTrackInfos: tracks, currentTracks });

                initializeStubbedTextTracks(tracks, 1);

                expect(stubs.textTracks.setCurrentTrackIdx).not.toHaveBeenCalled();
                expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(1);
                expect(textController.getAllTracksAreDisabled()).toBe(false);
                expect(onTextTracksAdded).toHaveBeenCalledWith(textTracksAddedEvent(true, 1));
            });
        });

        it('adds the fonts of the tracks and downloads them', () => {
            createWithStubs({ textTrackInfos: tracks });

            initializeStubbedTextTracks(tracks, 0);

            expect(stubs.dvbFonts.addFontsFromTracks).toHaveBeenCalledWith(tracks, streamInfo.id);
            expect(stubs.dvbFonts.downloadFonts).toHaveBeenCalledOnce();
        });

        it('disables the tracks with an essential font until the font is downloaded', () => {
            const fonts = [
                { isEssential: true, streamId: streamInfo.id, trackId: 'eng' },
                { isEssential: false, streamId: streamInfo.id, trackId: 'ger' }
            ];
            createWithStubs({ textTrackInfos: tracks, fonts });

            initializeStubbedTextTracks(tracks, 0);

            expect(stubs.textTracks.setModeForTrackIdx.mock.calls).toEqual([[1, Constants.TEXT_DISABLED]]);
        });
    });

    describe('font download', () => {
        const tracks = [textTrackInfo('ger', 'ger'), textTrackInfo('eng', 'eng')];

        function font(isEssential, trackId) {
            return { isEssential, trackId, streamId: streamInfo.id, fontFamily: 'family', url: 'https://cdn.example.com/font.woff' };
        }

        [
            { title: 'disables the track when an essential font fails', event: Events.DVB_FONT_DOWNLOAD_FAILED, isEssential: true, expected: [[1, Constants.TEXT_DISABLED]] },
            { title: 'keeps the track when a non-essential font fails', event: Events.DVB_FONT_DOWNLOAD_FAILED, isEssential: false, expected: [] },
            { title: 'keeps the track when a non-essential font is downloaded', event: Events.DVB_FONT_DOWNLOAD_COMPLETE, isEssential: false, expected: [] }
        ].forEach(({ title, event, isEssential, expected }) => {
            it(title, () => {
                createWithStubs({ textTrackInfos: tracks, currentTrackIdx: 1 });

                eventBus.trigger(event, font(isEssential, 'eng'));

                expect(stubs.textTracks.setModeForTrackIdx.mock.calls).toEqual(expected);
            });
        });

        [
            { title: 'shows the current track', trackId: 'eng', expected: [[1, Constants.TEXT_SHOWING]] },
            { title: 'hides a track that is not the current one', trackId: 'ger', expected: [[0, Constants.TEXT_HIDDEN]] }
        ].forEach(({ title, trackId, expected }) => {
            it(`${title} when its essential font is downloaded`, () => {
                createWithStubs({ textTrackInfos: tracks, currentTrackIdx: 1 });

                eventBus.trigger(Events.DVB_FONT_DOWNLOAD_COMPLETE, font(true, trackId));

                expect(stubs.textTracks.setModeForTrackIdx.mock.calls).toEqual(expected);
            });
        });
    });

    describe('playback time updated', () => {
        it('updates the cue window of the stream', () => {
            createWithStubs();

            eventBus.trigger(Events.PLAYBACK_TIME_UPDATED, { time: 12, streamId: streamInfo.id });

            expect(stubs.textTracks.updateTextTrackWindow).toHaveBeenCalledWith(12);
            expect(stubs.textTracks.manualCueProcessing).not.toHaveBeenCalled();
        });

        it('processes the cues manually when custom WebVTT rendering is enabled', () => {
            settings.update({ streaming: { text: { webvtt: { customRenderingEnabled: true } } } });
            createWithStubs();

            eventBus.trigger(Events.PLAYBACK_TIME_UPDATED, { time: 12, streamId: streamInfo.id });

            expect(stubs.textTracks.manualCueProcessing).toHaveBeenCalledWith(12);
        });

        [
            { title: 'the time is not a number', payload: { time: NaN, streamId: 'DUMMY_STREAM-01' } },
            { title: 'the stream is unknown', payload: { time: 12, streamId: 'otherStream' } }
        ].forEach(({ title, payload }) => {
            it(`does not update the cue window when ${title}`, () => {
                createWithStubs();

                eventBus.trigger(Events.PLAYBACK_TIME_UPDATED, payload);

                expect(stubs.textTracks.updateTextTrackWindow).not.toHaveBeenCalled();
            });
        });

        it('does not throw when updating the cue window fails', () => {
            createWithStubs();
            stubs.textTracks.updateTextTrackWindow.mockImplementation(() => {
                throw new Error('update failed');
            });

            const trigger = () => eventBus.trigger(Events.PLAYBACK_TIME_UPDATED, { time: 12, streamId: streamInfo.id });

            expect(trigger).not.toThrow();
        });
    });

    describe('playback seeking', () => {
        it('disables the manual tracks when custom WebVTT rendering is enabled', () => {
            settings.update({ streaming: { text: { webvtt: { customRenderingEnabled: true } } } });
            createWithStubs();

            eventBus.trigger(Events.PLAYBACK_SEEKING, { streamId: streamInfo.id });

            expect(stubs.textTracks.disableManualTracks).toHaveBeenCalledOnce();
        });

        it('keeps the manual tracks when custom WebVTT rendering is disabled', () => {
            createWithStubs();

            eventBus.trigger(Events.PLAYBACK_SEEKING, { streamId: streamInfo.id });

            expect(stubs.textTracks.disableManualTracks).not.toHaveBeenCalled();
        });

        it('ignores an unknown stream', () => {
            settings.update({ streaming: { text: { webvtt: { customRenderingEnabled: true } } } });
            createWithStubs();

            eventBus.trigger(Events.PLAYBACK_SEEKING, { streamId: 'otherStream' });

            expect(stubs.textTracks.disableManualTracks).not.toHaveBeenCalled();
        });

        it('does not throw when disabling the manual tracks fails', () => {
            settings.update({ streaming: { text: { webvtt: { customRenderingEnabled: true } } } });
            createWithStubs();
            stubs.textTracks.disableManualTracks.mockImplementation(() => {
                throw new Error('disable failed');
            });

            const trigger = () => eventBus.trigger(Events.PLAYBACK_SEEKING, { streamId: streamInfo.id });

            expect(trigger).not.toThrow();
        });
    });

    describe('playback seeked', () => {
        [
            { time: 12, expected: 12 },
            { time: undefined, expected: 0 },
            { time: NaN, expected: 0 }
        ].forEach(({ time, expected }) => {
            it(`forces a cue window update at ${expected} when the video time is ${time}`, () => {
                createWithStubs();
                videoModel.getTime.mockReturnValue(time);

                eventBus.trigger(Events.PLAYBACK_SEEKED, { streamId: streamInfo.id });

                expect(stubs.textTracks.updateTextTrackWindow).toHaveBeenCalledWith(expected, true);
            });
        });

        it('ignores an unknown stream', () => {
            createWithStubs();

            eventBus.trigger(Events.PLAYBACK_SEEKED, { streamId: 'otherStream' });

            expect(stubs.textTracks.updateTextTrackWindow).not.toHaveBeenCalled();
        });

        it('does not throw when updating the cue window fails', () => {
            createWithStubs();
            stubs.textTracks.updateTextTrackWindow.mockImplementation(() => {
                throw new Error('update failed');
            });

            const trigger = () => eventBus.trigger(Events.PLAYBACK_SEEKED, { streamId: streamInfo.id });

            expect(trigger).not.toThrow();
        });
    });

    describe('audio media info updated', () => {
        const engMain = textTrackInfo('engMain', 'eng', { roles: [MAIN_ROLE] });
        const noRoles = textTrackInfo('freNoRoles', 'fre');
        const engForced = textTrackInfo('engForced', 'eng', { roles: [FORCED_ROLE] });
        const freForced = textTrackInfo('freForced', 'fre', { roles: [MAIN_ROLE, FORCED_ROLE] });
        const tracks = [engMain, noRoles, engForced, freForced];

        function updateAudio(lang, payload = {}) {
            eventBus.trigger(Events.MEDIAINFO_UPDATED, {
                mediaType: Constants.AUDIO,
                currentMediaInfo: { lang },
                streamId: streamInfo.id,
                ...payload
            });
        }

        it('selects the forced subtitle track in the audio language when all tracks are disabled', () => {
            createWithStubs({ textTrackInfos: tracks, currentTracks: { audio: { lang: 'fre' } } });

            updateAudio('fre');

            expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(3);
            expect(mediaController.setTrack).toHaveBeenCalledWith(freForced);
        });

        [
            { title: 'there is no forced subtitle track in the audio language', textTrackInfos: tracks, audio: { lang: 'ger' } },
            { title: 'there is no forced subtitle track', textTrackInfos: [engMain, noRoles], audio: { lang: 'eng' } },
            { title: 'there is no current audio track', textTrackInfos: tracks, audio: undefined }
        ].forEach(({ title, textTrackInfos, audio }) => {
            it(`keeps all tracks disabled when ${title}`, () => {
                createWithStubs({ textTrackInfos, currentTracks: { audio } });

                updateAudio('ger');

                expect(stubs.textTracks.setCurrentTrackIdx).not.toHaveBeenCalled();
                expect(textController.getAllTracksAreDisabled()).toBe(true);
            });
        });

        it('switches to the forced subtitle track in the new audio language', () => {
            createWithStubs({ textTrackInfos: tracks, currentTracks: { audio: { lang: 'fre' } } });
            textController.setTextTrack(streamInfo.id, 2);

            updateAudio('fre');

            expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(3);
        });

        it('disables text when there is no forced subtitle track in the new audio language', () => {
            createWithStubs({ textTrackInfos: tracks, currentTracks: { audio: { lang: 'ger' } } });
            textController.setTextTrack(streamInfo.id, 2);

            updateAudio('ger');

            expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(-1);
            expect(textController.getAllTracksAreDisabled()).toBe(true);
        });

        [
            { title: 'the current track is not a forced subtitle track', currentTrackIdx: 0, lang: 'fre' },
            { title: 'the current track has no roles', currentTrackIdx: 1, lang: 'eng' },
            { title: 'the audio language equals the track language', currentTrackIdx: 2, lang: 'eng' },
            { title: 'the audio media info has no language', currentTrackIdx: 2, lang: undefined }
        ].forEach(({ title, currentTrackIdx, lang }) => {
            it(`keeps the current track when ${title}`, () => {
                createWithStubs({ textTrackInfos: tracks, currentTracks: { audio: { lang: 'fre' } } });
                textController.setTextTrack(streamInfo.id, currentTrackIdx);
                stubs.textTracks.setCurrentTrackIdx.mockClear();

                updateAudio(lang);

                expect(stubs.textTracks.setCurrentTrackIdx).not.toHaveBeenCalled();
                expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(currentTrackIdx);
            });
        });

        [
            { title: 'the media type is not audio', payload: { mediaType: Constants.VIDEO } },
            { title: 'there is no current media info', payload: { currentMediaInfo: null } }
        ].forEach(({ title, payload }) => {
            it(`ignores the update when ${title}`, () => {
                createWithStubs({ textTrackInfos: tracks, currentTracks: { audio: { lang: 'fre' } } });

                updateAudio('fre', payload);

                expect(stubs.textTracks.setCurrentTrackIdx).not.toHaveBeenCalled();
            });
        });

        it('does not throw for a stream without text tracks', () => {
            createWithStubs({ textTrackInfos: tracks, currentTracks: { audio: { lang: 'fre' } } });

            const update = () => updateAudio('fre', { streamId: 'otherStream' });

            expect(update).not.toThrow();
            expect(stubs.textTracks.setCurrentTrackIdx).not.toHaveBeenCalled();
        });
    });

    describe('deactivateStream', () => {
        it('resets the media infos and deletes the text tracks of the stream', () => {
            createWithStubs();

            textController.deactivateStream(streamInfo);

            expect(stubs.textSourceBuffer.resetMediaInfos).toHaveBeenCalledOnce();
            expect(stubs.textTracks.deleteAllTextTracks).toHaveBeenCalledOnce();
            expect(textController.getTextSourceBuffer(streamInfo)).toBe(stubs.textSourceBuffer);
        });

        [
            { title: 'no stream info', info: null },
            { title: 'an unknown stream', info: { id: 'otherStream' } }
        ].forEach(({ title, info }) => {
            it(`does nothing for ${title}`, () => {
                createWithStubs();

                textController.deactivateStream(info);

                expect(stubs.textSourceBuffer.resetMediaInfos).not.toHaveBeenCalled();
                expect(stubs.textTracks.deleteAllTextTracks).not.toHaveBeenCalled();
            });
        });
    });

    describe('clearDataForStream', () => {
        it('resets the text source buffer, deletes the text tracks and forgets the stream', () => {
            createWithStubs();

            textController.clearDataForStream(streamInfo.id);
            textController.createTracks(streamInfo);

            expect(stubs.textSourceBuffer.resetEmbedded).toHaveBeenCalledOnce();
            expect(stubs.textSourceBuffer.reset).toHaveBeenCalledOnce();
            expect(stubs.textTracks.deleteAllTextTracks).toHaveBeenCalledOnce();
            expect(stubs.textTracks.createTracks).not.toHaveBeenCalled();
            expect(textController.getTextSourceBuffer(streamInfo)).toBeUndefined();
        });

        it('does nothing for an unknown stream', () => {
            createWithStubs();

            textController.clearDataForStream('otherStream');

            expect(stubs.textSourceBuffer.reset).not.toHaveBeenCalled();
            expect(stubs.textTracks.deleteAllTextTracks).not.toHaveBeenCalled();
            expect(textController.getTextSourceBuffer(streamInfo)).toBe(stubs.textSourceBuffer);
        });
    });

    describe('reset', () => {
        it('resets the text source buffers and the fonts and disables all tracks', () => {
            createWithStubs({ textTrackInfos: [textTrackInfo('eng', 'eng')] });
            textController.setTextTrack(streamInfo.id, 0);

            textController.reset();

            expect(stubs.textSourceBuffer.resetEmbedded).toHaveBeenCalledOnce();
            expect(stubs.textSourceBuffer.reset).toHaveBeenCalledOnce();
            expect(stubs.dvbFonts.reset).toHaveBeenCalledOnce();
            expect(textController.getAllTracksAreDisabled()).toBe(true);
            expect(textController.getTextSourceBuffer(streamInfo)).toBeUndefined();
        });

        it('stops handling events', () => {
            settings.update({ streaming: { text: { webvtt: { customRenderingEnabled: true } } } });
            const tracks = [textTrackInfo('eng', 'eng', { roles: [FORCED_ROLE] })];
            const onTextTracksAdded = listen(Events.TEXT_TRACKS_ADDED);
            createWithStubs({ textTrackInfos: tracks, currentTracks: { audio: { lang: 'eng' } } });
            textController.reset();
            // A stream initialized after the reset must not be reached by the old event handlers
            textController.initializeForStream(streamInfo);

            triggerTextTracksQueueInitialized(tracks, 0);
            eventBus.trigger(Events.PLAYBACK_TIME_UPDATED, { time: 12, streamId: streamInfo.id });
            eventBus.trigger(Events.PLAYBACK_SEEKING, { streamId: streamInfo.id });
            eventBus.trigger(Events.PLAYBACK_SEEKED, { streamId: streamInfo.id });
            eventBus.trigger(Events.DVB_FONT_DOWNLOAD_FAILED, { isEssential: true, trackId: 'eng', streamId: streamInfo.id });
            eventBus.trigger(Events.DVB_FONT_DOWNLOAD_COMPLETE, { isEssential: true, trackId: 'eng', streamId: streamInfo.id });
            eventBus.trigger(Events.MEDIAINFO_UPDATED, {
                mediaType: Constants.AUDIO,
                currentMediaInfo: { lang: 'eng' },
                streamId: streamInfo.id
            });

            expect(onTextTracksAdded).not.toHaveBeenCalled();
            expect(stubs.textTracks.setCurrentTrackIdx).not.toHaveBeenCalled();
            expect(stubs.textTracks.updateTextTrackWindow).not.toHaveBeenCalled();
            expect(stubs.textTracks.disableManualTracks).not.toHaveBeenCalled();
            expect(stubs.textTracks.setModeForTrackIdx).not.toHaveBeenCalled();
        });
    });

    describe('setTextTrack', () => {
        describe('with fragmented tracks', () => {
            beforeEach(() => {
                textController = createWithFragmentedTracks();
            });

            it('disables all tracks when the index is -1', () => {
                videoModelMock.tracks = [{
                    id: 'track1'
                }, {
                    id: 'track2'
                }];
                textController.setTextTrack(streamInfo.id, 0);

                textController.setTextTrack(streamInfo.id, -1);

                expect(textController.getAllTracksAreDisabled()).toBe(true);
            });

            it('enables the tracks when a track index is given', () => {
                videoModelMock.tracks = [{
                    id: 'track1',
                    mode: 'showing'
                }, {
                    id: 'track2'
                }];

                textController.setTextTrack(streamInfo.id, 0);

                expect(textController.getAllTracksAreDisabled()).toBe(false);
            });
        });

        describe('switching to a fragmented track', () => {
            const fragmentedTrack = { lang: 'ger', id: 'track1', isFragmented: true, isEmbedded: false };
            const otherFragmentedTrack = { lang: 'eng', id: 'track2', isFragmented: true, isEmbedded: false };
            const embeddedTrack = { lang: 'eng', id: 'CC1', isFragmented: true, isEmbedded: true };
            const sideloadedTrack = { lang: 'fre', id: 'side', isFragmented: false, isEmbedded: false };
            let deleteCuesFromTrackIdx;

            // Shows oldTrack (text track index 0) while otherFragmentedTrack is loaded; fragmentedTrack has index 1
            function createWithShownTrack(oldTrack) {
                const textTrackInfos = [oldTrack, fragmentedTrack];
                let currentTrackIdx = 0;
                FactoryMaker.extend('TextTracks', () => ({
                    initialize: vi.fn(),
                    addTextTrackInfo: vi.fn(),
                    createTracks: vi.fn(),
                    deleteAllTextTracks: vi.fn(),
                    disableManualTracks: vi.fn(),
                    invalidateCueWindow: vi.fn(),
                    setModeForTrackIdx: vi.fn(),
                    getTextTrackInfos: () => textTrackInfos,
                    getCurrentTrackIdx: () => currentTrackIdx,
                    setCurrentTrackIdx: (idx) => {
                        currentTrackIdx = idx;
                    },
                    getCurrentTextTrackInfo: () => textTrackInfos[currentTrackIdx],
                    deleteCuesFromTrackIdx
                }), false, context);
                mediaControllerMock.tracks = [fragmentedTrack, otherFragmentedTrack];
                // The fragmented track loaded before the switch
                mediaControllerMock.track = otherFragmentedTrack;

                const controller = createUnderTest();
                controller.addMediaInfosToBuffer(streamInfo, Constants.TEXT, [fragmentedTrack, otherFragmentedTrack]);
                return controller;
            }

            beforeEach(() => {
                deleteCuesFromTrackIdx = vi.fn();
            });

            it('deletes the cues of the previous fragmented track', () => {
                textController = createWithShownTrack(otherFragmentedTrack);

                textController.setTextTrack(streamInfo.id, 1);

                expect(deleteCuesFromTrackIdx.mock.calls).toEqual([[0]]);
            });

            it('deletes the cues of the previous fragmented track when text was disabled in between', () => {
                textController = createWithShownTrack(otherFragmentedTrack);

                textController.setTextTrack(streamInfo.id, -1);
                textController.setTextTrack(streamInfo.id, 1);

                expect(deleteCuesFromTrackIdx.mock.calls).toEqual([[0]]);
            });

            [
                { kind: 'embedded', oldTrack: embeddedTrack },
                { kind: 'non-fragmented', oldTrack: sideloadedTrack }
            ].forEach(({ kind, oldTrack }) => {
                it(`keeps the cues of a previous ${kind} track`, () => {
                    textController = createWithShownTrack(oldTrack);

                    textController.setTextTrack(streamInfo.id, 1);

                    expect(deleteCuesFromTrackIdx).not.toHaveBeenCalled();
                });
            });
        });

        describe('with stubbed text tracks', () => {
            const ger = textTrackInfo('ger', 'ger');
            const eng = textTrackInfo('eng', 'eng');

            describe('disabling', () => {
                it('reports an empty text buffer, saves the disabled setting and deselects the track', () => {
                    const onBufferLevelUpdated = listen(Events.BUFFER_LEVEL_UPDATED);
                    createWithStubs({ textTrackInfos: [ger], currentTrackIdx: 0 });

                    textController.setTextTrack(streamInfo.id, -1);

                    expect(onBufferLevelUpdated).toHaveBeenCalledWith(expect.objectContaining({
                        mediaType: Constants.TEXT,
                        bufferLevel: -1,
                        streamId: streamInfo.id
                    }));
                    expect(mediaController.saveTextSettingsDisabled).toHaveBeenCalledOnce();
                    expect(stubs.textTracks.setCurrentTrackIdx.mock.calls).toEqual([[-1]]);
                    expect(mediaController.setTrack).not.toHaveBeenCalled();
                    expect(textController.getAllTracksAreDisabled()).toBe(true);
                });

                it('reports an empty text buffer without a media controller', () => {
                    const onBufferLevelUpdated = listen(Events.BUFFER_LEVEL_UPDATED);
                    createWithStubs({ textTrackInfos: [ger], currentTrackIdx: -1, config: { mediaController: null } });

                    textController.setTextTrack(streamInfo.id, -1);

                    expect(onBufferLevelUpdated).toHaveBeenCalledOnce();
                    expect(textController.getAllTracksAreDisabled()).toBe(true);
                });

                it('selects the forced subtitle track in the language of the current audio track', () => {
                    const freForced = textTrackInfo('freForced', 'fre', { roles: [FORCED_ROLE] });
                    createWithStubs({
                        textTrackInfos: [ger, freForced],
                        currentTrackIdx: 0,
                        currentTracks: { audio: { lang: 'fre' } }
                    });

                    textController.setTextTrack(streamInfo.id, -1);

                    expect(stubs.textTracks.setCurrentTrackIdx.mock.calls).toEqual([[-1], [1]]);
                    expect(mediaController.setTrack.mock.calls).toEqual([[freForced]]);
                    expect(textController.getAllTracksAreDisabled()).toBe(false);
                });
            });

            it('does not change the tracks when the index is the current one', () => {
                createWithStubs({ textTrackInfos: [ger, eng], currentTrackIdx: 1 });

                textController.setTextTrack(streamInfo.id, 1);

                expect(stubs.textTracks.disableManualTracks).not.toHaveBeenCalled();
                expect(stubs.textTracks.setCurrentTrackIdx).not.toHaveBeenCalled();
                expect(mediaController.setTrack).not.toHaveBeenCalled();
                expect(textController.getAllTracksAreDisabled()).toBe(false);
            });

            it('disables the manual tracks and invalidates the cue window before switching', () => {
                createWithStubs({ textTrackInfos: [ger, eng], currentTrackIdx: 0 });

                textController.setTextTrack(streamInfo.id, 1);

                expect(stubs.textTracks.disableManualTracks).toHaveBeenCalledOnce();
                expect(stubs.textTracks.invalidateCueWindow).toHaveBeenCalledOnce();
                expect(stubs.textTracks.disableManualTracks.mock.invocationCallOrder[0])
                    .toBeLessThan(stubs.textTracks.setCurrentTrackIdx.mock.invocationCallOrder[0]);
            });

            it('hides the previous track and shows the new one', () => {
                createWithStubs({ textTrackInfos: [ger, eng], currentTrackIdx: 0 });
                videoModel.getTextTrack.mockReturnValue({ mode: Constants.TEXT_SHOWING });

                textController.setTextTrack(streamInfo.id, 1);

                expect(videoModel.getTextTrack)
                    .toHaveBeenCalledWith(ger.kind, ger.id, ger.lang, ger.isTTML, ger.isEmbedded);
                expect(stubs.textTracks.setModeForTrackIdx.mock.calls).toEqual([
                    [0, Constants.TEXT_HIDDEN],
                    [1, Constants.TEXT_SHOWING]
                ]);
                expect(textController.getCurrentTrackIdx(streamInfo.id)).toBe(1);
            });

            // One native TextTrack per track info; setModeForTrackIdx changes the mode of the addressed one
            function useNativeTracks(trackInfos, modes) {
                const nativeTracks = Object.fromEntries(trackInfos.map(({ id }, idx) => [id, { mode: modes[idx] }]));
                videoModel.getTextTrack.mockImplementation((kind, id) => nativeTracks[id]);
                stubs.textTracks.setModeForTrackIdx.mockImplementation((idx, mode) => {
                    nativeTracks[trackInfos[idx].id].mode = mode;
                });
                return nativeTracks;
            }

            it('keeps the previous track disabled when its native track is disabled', () => {
                createWithStubs({ textTrackInfos: [ger, eng], currentTrackIdx: 0 });
                const nativeTracks = useNativeTracks([ger, eng], [Constants.TEXT_DISABLED, Constants.TEXT_HIDDEN]);

                textController.setTextTrack(streamInfo.id, 1);

                expect(nativeTracks.ger.mode).toBe(Constants.TEXT_DISABLED);
                expect(nativeTracks.eng.mode).toBe(Constants.TEXT_SHOWING);
            });

            it('shows the new track when its native track is disabled', () => {
                createWithStubs({ textTrackInfos: [ger, eng], currentTrackIdx: 0 });
                const nativeTracks = useNativeTracks([ger, eng], [Constants.TEXT_SHOWING, Constants.TEXT_DISABLED]);

                textController.setTextTrack(streamInfo.id, 1);

                expect(nativeTracks.ger.mode).toBe(Constants.TEXT_HIDDEN);
                // Current behaviour, not the intended one (#5267): the new track is shown although its native track
                // is disabled, because the check reads the mode of the TextTrackInfo, which never has one
                expect(nativeTracks.eng.mode).toBe(Constants.TEXT_SHOWING);
            });

            it('does not look up a native track when no track was selected', () => {
                createWithStubs({ textTrackInfos: [ger, eng], currentTrackIdx: -1 });

                textController.setTextTrack(streamInfo.id, 1);

                expect(videoModel.getTextTrack).not.toHaveBeenCalled();
                expect(stubs.textTracks.setModeForTrackIdx.mock.calls).toEqual([[1, Constants.TEXT_SHOWING]]);
            });

            it('does not show the new track when its track info is disabled', () => {
                const disabledEng = { ...eng, mode: Constants.TEXT_DISABLED };
                createWithStubs({ textTrackInfos: [ger, disabledEng], currentTrackIdx: -1 });

                textController.setTextTrack(streamInfo.id, 1);

                expect(stubs.textTracks.setModeForTrackIdx).not.toHaveBeenCalled();
            });

            it('does not show the new track when the cues are dispatched for manual rendering', () => {
                settings.update({ streaming: { text: { dispatchForManualRendering: true } } });
                createWithStubs({ textTrackInfos: [ger, eng], currentTrackIdx: -1 });

                textController.setTextTrack(streamInfo.id, 1);

                expect(stubs.textTracks.setModeForTrackIdx).not.toHaveBeenCalled();
                expect(mediaController.setTrack).toHaveBeenCalledWith(eng);
            });

            it('passes no track to the media controller when the index has no track info', () => {
                createWithStubs({ textTrackInfos: [ger], currentTrackIdx: 0 });

                textController.setTextTrack(streamInfo.id, 5);

                expect(mediaController.setTrack).toHaveBeenCalledWith(undefined);
                expect(stubs.textTracks.setModeForTrackIdx).not.toHaveBeenCalledWith(5, Constants.TEXT_SHOWING);
            });

            describe('to a non-fragmented track', () => {
                it('requests the non-fragmented text and sets the track on the media controller', () => {
                    const onSetNonFragmentedText = listen(Events.SET_NON_FRAGMENTED_TEXT);
                    createWithStubs({ textTrackInfos: [ger, eng], currentTrackIdx: 0 });

                    textController.setTextTrack(streamInfo.id, 1);

                    expect(onSetNonFragmentedText).toHaveBeenCalledOnce();
                    expect(onSetNonFragmentedText).toHaveBeenCalledWith(expect.objectContaining({
                        currentTrackInfo: eng,
                        streamId: streamInfo.id,
                        mediaType: Constants.TEXT
                    }));
                    expect(mediaController.setTrack).toHaveBeenCalledWith(eng);
                });
            });

            describe('to a fragmented track', () => {
                const fragGer = textTrackInfo('fragGer', 'ger', { isFragmented: true });
                const fragEng = textTrackInfo('fragEng', 'eng', { isFragmented: true });
                const fragmentedTracks = [{ id: 'fragGer', lang: 'ger' }, { id: 'fragEng', lang: 'eng' }];
                let onAfterDisabled;
                let onSetNonFragmentedText;

                beforeEach(() => {
                    onAfterDisabled = listen(Events.SET_FRAGMENTED_TEXT_AFTER_DISABLED);
                    onSetNonFragmentedText = listen(Events.SET_NON_FRAGMENTED_TEXT);
                });

                it('switches the fragmented track of the text source buffer when another track is loaded', () => {
                    createWithStubs({
                        textTrackInfos: [fragGer, fragEng],
                        currentTrackIdx: 0,
                        fragmentedTracks,
                        currentTracks: { text: fragmentedTracks[0] }
                    });

                    textController.setTextTrack(streamInfo.id, 1);

                    expect(stubs.textSourceBuffer.setCurrentFragmentedTrackIdx.mock.calls).toEqual([[1]]);
                    expect(onAfterDisabled).not.toHaveBeenCalled();
                    expect(onSetNonFragmentedText).not.toHaveBeenCalled();
                    expect(mediaController.setTrack).toHaveBeenCalledWith(fragEng);
                });

                it('reactivates the loaded fragmented track when text was disabled', () => {
                    createWithStubs({
                        textTrackInfos: [fragGer, fragEng],
                        currentTrackIdx: -1,
                        fragmentedTracks,
                        currentTracks: { text: fragmentedTracks[1] }
                    });

                    textController.setTextTrack(streamInfo.id, 1);

                    expect(stubs.textSourceBuffer.setCurrentFragmentedTrackIdx).not.toHaveBeenCalled();
                    expect(onAfterDisabled).toHaveBeenCalledWith(expect.objectContaining({
                        streamId: streamInfo.id,
                        mediaType: Constants.TEXT
                    }));
                });

                it('does nothing more when the loaded fragmented track is selected again', () => {
                    createWithStubs({
                        textTrackInfos: [ger, fragEng],
                        currentTrackIdx: 0,
                        fragmentedTracks,
                        currentTracks: { text: fragmentedTracks[1] }
                    });

                    textController.setTextTrack(streamInfo.id, 1);

                    expect(stubs.textSourceBuffer.setCurrentFragmentedTrackIdx).not.toHaveBeenCalled();
                    expect(onAfterDisabled).not.toHaveBeenCalled();
                    expect(mediaController.setTrack).toHaveBeenCalledWith(fragEng);
                });

                it('compares the index when the fragmented media infos have no id', () => {
                    const fragEngByIndex = textTrackInfo(undefined, 'eng', { isFragmented: true, index: 1 });
                    const tracksByIndex = [{ lang: 'eng', index: 0 }, { lang: 'eng', index: 1 }];
                    createWithStubs({
                        textTrackInfos: [ger, fragEngByIndex],
                        currentTrackIdx: 0,
                        fragmentedTracks: tracksByIndex,
                        currentTracks: { text: tracksByIndex[0] }
                    });

                    textController.setTextTrack(streamInfo.id, 1);

                    expect(stubs.textSourceBuffer.setCurrentFragmentedTrackIdx.mock.calls).toEqual([[1]]);
                });

                it('ignores fragmented media infos in another language', () => {
                    const otherLanguage = [{ id: 'fragEng', lang: 'fre' }];
                    createWithStubs({
                        textTrackInfos: [fragGer, fragEng],
                        currentTrackIdx: 0,
                        fragmentedTracks: otherLanguage,
                        currentTracks: { text: fragmentedTracks[0] }
                    });

                    textController.setTextTrack(streamInfo.id, 1);

                    expect(stubs.textSourceBuffer.setCurrentFragmentedTrackIdx).not.toHaveBeenCalled();
                    expect(onAfterDisabled).not.toHaveBeenCalled();
                });

                it('only sets the track on the media controller for an embedded track', () => {
                    const embedded = textTrackInfo('CC1', 'eng', { isFragmented: true, isEmbedded: true });
                    createWithStubs({
                        textTrackInfos: [ger, embedded],
                        currentTrackIdx: 0,
                        fragmentedTracks: [{ id: 'CC1', lang: 'eng' }],
                        currentTracks: { text: { id: 'other' } }
                    });

                    textController.setTextTrack(streamInfo.id, 1);

                    expect(stubs.textSourceBuffer.setCurrentFragmentedTrackIdx).not.toHaveBeenCalled();
                    expect(onAfterDisabled).not.toHaveBeenCalled();
                    expect(onSetNonFragmentedText).not.toHaveBeenCalled();
                    expect(mediaController.setTrack).toHaveBeenCalledWith(embedded);
                });
            });
        });
    });
});
