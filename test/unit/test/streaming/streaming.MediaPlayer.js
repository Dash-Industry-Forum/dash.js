import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import { fakeXhr } from 'nise';
import SpecHelper from '../../helpers/SpecHelper.js';
import VideoElementMock from '../../mocks/VideoElementMock.js';
import StreamControllerMock from '../../mocks/StreamControllerMock.js';
import CapabilitiesMock from '../../mocks/CapabilitiesMock.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import AbrControllerMock from '../../mocks/AbrControllerMock.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';
import MediaControllerMock from '../../mocks/MediaControllerMock.js';
import ThroughputControllerMock from '../../mocks/ThroughputControllerMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import MediaPlayer from '../../../../src/streaming/MediaPlayer.js';
import VideoModel from '../../../../src/streaming/models/VideoModel.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import ABRRulesCollection from '../../../../src/streaming/rules/abr/ABRRulesCollection.js';
import DashMetrics from '../../../../src/dash/DashMetrics.js';
import ThroughputController from '../../../../src/streaming/controllers/ThroughputController.js';
import Debug from '../../../../src/core/Debug.js';
import Settings from '../../../../src/core/Settings.js';
import EventBus from '../../../../src/core/EventBus.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Events from '../../../../src/core/events/Events.js';
import Errors from '../../../../src/core/errors/Errors.js';

// The error strings are part of the public API, so the tests compare them literally
const ELEMENT_NOT_ATTACHED_ERROR = 'You must first call attachView() to set the video element before calling this method';
const PLAYBACK_NOT_INITIALIZED_ERROR = 'You must first call initialize() and set a valid source and view before calling this method';
const STREAMING_NOT_INITIALIZED_ERROR = 'You must first call initialize() and set a source before calling this method';
const MEDIA_PLAYER_NOT_INITIALIZED_ERROR = 'MediaPlayer not initialized!';
const SOURCE_NOT_ATTACHED_ERROR = 'You must first call attachSource() with a valid source before calling this method';

describe('MediaPlayer', () => {
    const dummyUrl = new SpecHelper().getDummyUrl();

    let context;
    let settings;
    let customParametersModel;
    let eventBus;
    let videoElementMock;
    let capabilitiesMock;
    let streamControllerMock;
    let abrControllerMock;
    let throughputControllerMock;
    let playbackControllerMock;
    let mediaPlayerModelMock;
    let mediaControllerMock;
    let manifestLoaders;
    let player;

    function setDvrInfo(manifestInfo, range) {
        const dashMetricsMock = new DashMetricsMock();
        dashMetricsMock.addDVRInfo('video', 0, manifestInfo, range);
        player.setConfig({ dashMetrics: dashMetricsMock });
    }

    function createUnderTest(overrides = {}) {
        const mediaPlayer = MediaPlayer(context).create();
        mediaPlayer.setConfig({
            streamController: streamControllerMock,
            capabilities: capabilitiesMock,
            playbackController: playbackControllerMock,
            throughputController: throughputControllerMock,
            mediaPlayerModel: mediaPlayerModelMock,
            abrController: abrControllerMock,
            mediaController: mediaControllerMock,
            settings,
            customParametersModel,
            ...overrides
        });
        return mediaPlayer;
    }

    function setContext(newContext) {
        context = newContext;
        settings = Settings(context).getInstance();
        customParametersModel = CustomParametersModel(context).getInstance();
        eventBus = EventBus(context).getInstance();
        // Every ManifestLoader the player creates, in order, so a test can send an event in the name of a given loader
        manifestLoaders = [];
        FactoryMaker.extend('ManifestLoader', function () {
            manifestLoaders.push(this.parent);
            return {};
        }, true, context);
    }

    beforeEach(() => {
        setContext({});

        videoElementMock = new VideoElementMock();
        capabilitiesMock = new CapabilitiesMock();
        streamControllerMock = new StreamControllerMock();
        abrControllerMock = new AbrControllerMock();
        throughputControllerMock = new ThroughputControllerMock();
        playbackControllerMock = new PlaybackControllerMock();
        mediaPlayerModelMock = new MediaPlayerModelMock();
        mediaControllerMock = new MediaControllerMock();

        player = createUnderTest();
    });

    describe('events', () => {
        it('off removes a listener added with on', () => {
            const listener = vi.fn();
            player.on(Events.ERROR, listener);

            player.off(Events.ERROR, listener);
            eventBus.trigger(Events.ERROR, { error: {} });

            expect(listener).not.toHaveBeenCalled();
        });
    });

    it('getDebug returns the Debug instance of the player context', () => {
        expect(player.getDebug()).toBe(Debug(context).getInstance());
    });

    describe('initialize', () => {
        it('isReady returns false before initialize', () => {
            expect(player.isReady()).toBe(false);
        });

        it('does not make the player ready when MSE is not supported', () => {
            capabilitiesMock.setMediaSourceSupported(false);

            player.initialize(videoElementMock, dummyUrl, false);

            expect(player.isReady()).toBe(false);
        });

        it('dispatches the MediaSource capability error when MSE is not supported', () => {
            const onError = vi.fn();
            player.on(Events.ERROR, onError);
            capabilitiesMock.setMediaSourceSupported(false);

            player.initialize(videoElementMock, dummyUrl, false);

            expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                error: expect.objectContaining({ code: Errors.CAPABILITY_MEDIASOURCE_ERROR_CODE })
            }));
            expect(player.isReady()).toBe(false);
        });

        it('makes the player ready', () => {
            player.initialize(videoElementMock, dummyUrl, false);

            expect(player.isReady()).toBe(true);
        });

        it('uses the ThroughputController of the player context when none is configured', () => {
            setContext({});
            vi.spyOn(ThroughputController(context).getInstance(), 'getAverageThroughput').mockReturnValue(4200);
            player = createUnderTest({ throughputController: undefined });

            player.initialize(videoElementMock, dummyUrl, false);

            expect(player.getAverageThroughput(Constants.VIDEO)).toBe(4200);
        });
    });

    describe('playback functions', () => {
        describe('before initialize', () => {
            it.each([
                ['play', [], PLAYBACK_NOT_INITIALIZED_ERROR],
                ['pause', [], PLAYBACK_NOT_INITIALIZED_ERROR],
                ['isPaused', [], PLAYBACK_NOT_INITIALIZED_ERROR],
                ['seek', [], PLAYBACK_NOT_INITIALIZED_ERROR],
                ['isSeeking', [], PLAYBACK_NOT_INITIALIZED_ERROR],
                ['isDynamic', [], PLAYBACK_NOT_INITIALIZED_ERROR],
                ['setPlaybackRate', [], ELEMENT_NOT_ATTACHED_ERROR],
                ['getPlaybackRate', [], ELEMENT_NOT_ATTACHED_ERROR],
                ['setMute', [true], ELEMENT_NOT_ATTACHED_ERROR],
                ['isMuted', [], ELEMENT_NOT_ATTACHED_ERROR],
                ['setVolume', [0.6], ELEMENT_NOT_ATTACHED_ERROR],
                ['getVolume', [], ELEMENT_NOT_ATTACHED_ERROR],
                ['time', [], PLAYBACK_NOT_INITIALIZED_ERROR],
                ['duration', [], PLAYBACK_NOT_INITIALIZED_ERROR],
                ['timeAsUTC', [], PLAYBACK_NOT_INITIALIZED_ERROR],
                ['getDvrWindow', [], PLAYBACK_NOT_INITIALIZED_ERROR]
            ])('%s throws', (method, args, error) => {
                expect(() => player[method](...args)).toThrow(error);
            });
        });

        describe('after initialize', () => {
            beforeEach(() => {
                player.initialize(videoElementMock, dummyUrl, false);
            });

            it('getDvrWindow returns an empty object without DVR info', () => {
                expect(player.getDvrWindow()).toEqual({});
            });

            it('getDvrSeekOffset returns 0', () => {
                expect(player.getDvrSeekOffset()).toBe(0);
            });

            it('play starts playback', () => {
                expect(playbackControllerMock.isPlaying()).toBe(false);

                player.play();

                expect(playbackControllerMock.isPlaying()).toBe(true);
            });

            it('pause pauses playback', () => {
                expect(playbackControllerMock.isPaused()).toBe(false);

                player.pause();

                expect(playbackControllerMock.isPaused()).toBe(true);
            });

            it('isPaused returns the pause state', () => {
                player.play();
                expect(player.isPaused()).toBe(false);

                player.pause();
                expect(player.isPaused()).toBe(true);

                player.play();
                expect(player.isPaused()).toBe(false);
            });

            it('seek throws a bad argument error and does not seek when the time is missing or NaN', () => {
                expect(() => player.seek()).toThrow(Constants.BAD_ARGUMENT_ERROR);
                expect(() => player.seek(NaN)).toThrow(Constants.BAD_ARGUMENT_ERROR);

                expect(playbackControllerMock.isSeeking()).toBe(false);
            });

            it('setMute throws a bad argument error and keeps the mute state for a non-boolean value', () => {
                expect(() => player.setMute(1)).toThrow(Constants.BAD_ARGUMENT_ERROR);

                expect(player.isMuted()).toBe(false);
            });

            it('setVolume throws a bad argument error for a non-number value', () => {
                expect(() => player.setVolume(true)).toThrow(Constants.BAD_ARGUMENT_ERROR);
            });

            it('setAutoPlay throws a bad argument error for a non-boolean value', () => {
                expect(() => player.setAutoPlay('string')).toThrow(Constants.BAD_ARGUMENT_ERROR);
                expect(() => player.setAutoPlay(12)).toThrow(Constants.BAD_ARGUMENT_ERROR);
            });

            it('isDynamic returns the dynamic state of the playback controller', () => {
                expect(player.isDynamic()).toBe(false);

                playbackControllerMock.setIsDynamic(true);

                expect(player.isDynamic()).toBe(true);
            });

            it('setPlaybackRate sets the playback rate of the video element', () => {
                player.setPlaybackRate(5);

                expect(videoElementMock.playbackRate).toBe(5);
            });

            it('getPlaybackRate returns the playback rate of the video element', () => {
                videoElementMock.playbackRate = 1.5;

                expect(player.getPlaybackRate()).toBe(1.5);
            });

            it('setMute sets the muted state of the video element', () => {
                player.setMute(true);
                expect(videoElementMock.muted).toBe(true);

                player.setMute(false);
                expect(videoElementMock.muted).toBe(false);
            });

            it('isMuted returns the muted state', () => {
                expect(player.isMuted()).toBe(false);

                player.setMute(true);
                expect(player.isMuted()).toBe(true);

                player.setMute(false);
                expect(player.isMuted()).toBe(false);
            });

            it('setVolume sets the volume of the video element', () => {
                player.setVolume(0.5);
                expect(videoElementMock.volume).toBe(0.5);

                player.setVolume(0.4);
                expect(videoElementMock.volume).toBe(0.4);
            });

            it('getVolume returns the volume', () => {
                expect(player.getVolume()).toBe(0);

                player.setVolume(0.2);
                expect(player.getVolume()).toBe(0.2);

                player.setVolume(0.6);
                expect(player.getVolume()).toBe(0.6);
            });

            it('time returns the current time of the video element', () => {
                expect(player.time()).toBe(0);

                videoElementMock.currentTime = 15;
                expect(player.time()).toBe(15);

                videoElementMock.currentTime = 4;
                expect(player.time()).toBe(4);
            });

            it('time returns the time relative to the given period', () => {
                const getTimeRelativeToStreamId = vi.spyOn(streamControllerMock, 'getTimeRelativeToStreamId')
                    .mockReturnValue(10);
                videoElementMock.currentTime = 15;

                const time = player.time('id');

                expect(time).toBe(10);
                expect(getTimeRelativeToStreamId).toHaveBeenCalledWith(15, 'id');
            });

            describe('timeInDvrWindow', () => {
                it('returns the current time for VoD content', () => {
                    videoElementMock.currentTime = 15;

                    expect(player.timeInDvrWindow()).toBe(15);
                });

                it('returns the time relative to the DVR window start for live content', () => {
                    playbackControllerMock.setIsDynamic(true);
                    videoElementMock.currentTime = 15;
                    setDvrInfo(null, { start: 10, end: 60 });

                    expect(player.timeInDvrWindow()).toBe(5);
                });

                it('returns 0 for live content when the current time is outside of the DVR window', () => {
                    playbackControllerMock.setIsDynamic(true);
                    videoElementMock.currentTime = 15;
                    setDvrInfo(null, { start: 30, end: 60 });

                    expect(player.timeInDvrWindow()).toBe(0);
                });
            });

            describe('getDvrWindow', () => {
                it('returns the DVR range without UTC times for VoD content', () => {
                    setDvrInfo(null, { start: 10, end: 60 });

                    expect(player.getDvrWindow()).toEqual({
                        start: 10,
                        end: 60,
                        startAsUtc: NaN,
                        endAsUtc: NaN,
                        size: 50
                    });
                });

                it.each([
                    ['equal to the range for live content with availableFrom at 1970', 0, 800, 830],
                    ['offset by availableFrom for live content with availableFrom after 1970', 5000, 805, 835]
                ])('returns UTC times %s', (_, availableFrom, startAsUtc, endAsUtc) => {
                    playbackControllerMock.setIsDynamic(true);
                    setDvrInfo({ availableFrom: new Date(availableFrom) }, { start: 800, end: 830 });

                    expect(player.getDvrWindow()).toEqual({ start: 800, end: 830, startAsUtc, endAsUtc, size: 30 });
                });
            });

            it('timeAsUTC returns NaN for VoD content', () => {
                expect(player.timeAsUTC()).toBeNaN();
            });

            it('duration returns the duration of the video element for VoD content', () => {
                expect(player.duration()).toBe(0);

                videoElementMock.duration = 15;
                expect(player.duration()).toBe(15);

                videoElementMock.duration = 4;
                expect(player.duration()).toBe(4);
            });

            it('duration returns the DVR window size for live content', () => {
                playbackControllerMock.setIsDynamic(true);
                setDvrInfo({ availableFrom: new Date(5000) }, { start: 800, end: 830 });

                expect(player.duration()).toBe(30);
            });
        });
    });

    describe('settings', () => {
        function settingAt(path) {
            return path.split('.').reduce((node, key) => node[key], player.getSettings());
        }

        function updateAt(path, value) {
            const update = path.split('.').reduceRight((inner, key) => ({ [key]: inner }), value);
            player.updateSettings(update);
        }

        it.each([
            ['streaming.abr.maxBitrate.audio', -1, 5],
            ['streaming.abr.minBitrate.audio', -1, 5],
            ['streaming.abr.limitBitrateByPortal', false, true],
            ['streaming.abr.usePixelRatioInLimitBitrateByPortal', false, true],
            ['streaming.abr.autoSwitchBitrate.video', true, false],
            ['streaming.delay.liveDelayFragmentCount', NaN, 5],
            ['streaming.delay.liveDelay', NaN, 10],
            ['streaming.delay.useSuggestedPresentationDelay', true, false],
            ['streaming.scheduling.scheduleWhilePaused', true, false],
            ['streaming.utcSynchronization.useManifestDateHeaderTimeSource', true, false],
            ['streaming.buffer.bufferToKeep', 20, 50],
            ['streaming.buffer.bufferPruningInterval', 10, 50],
            ['streaming.buffer.bufferTimeDefault', 18, 12],
            ['streaming.buffer.bufferTimeAtTopQuality', 30, 50],
            ['streaming.buffer.bufferTimeAtTopQualityLongForm', 60, 50],
            ['streaming.buffer.longFormContentDurationThreshold', 600, 50],
            ['streaming.manifestUpdateRetryInterval', 100, 200],
            ['streaming.abr.throughput.bandwidthSafetyFactor', 0.9, 0.1],
            ['streaming.abandonLoadTimeout', 10000, 50]
        ])('updates %s from its default %s', (path, defaultValue, value) => {
            expect(settingAt(path)).toBe(defaultValue);

            updateAt(path, value);

            expect(settingAt(path)).toBe(value);
        });

        it('updates streaming.buffer.fastSwitchEnabled from its default null', () => {
            expect(settingAt('streaming.buffer.fastSwitchEnabled')).toBeNull();

            updateAt('streaming.buffer.fastSwitchEnabled', true);
            expect(settingAt('streaming.buffer.fastSwitchEnabled')).toBe(true);

            updateAt('streaming.buffer.fastSwitchEnabled', false);
            expect(settingAt('streaming.buffer.fastSwitchEnabled')).toBe(false);
        });

        it('updates the cacheLoadThresholds per media type', () => {
            expect(settingAt('streaming.cacheLoadThresholds.video')).toBe(10);
            expect(settingAt('streaming.cacheLoadThresholds.audio')).toBe(5);

            updateAt('streaming.cacheLoadThresholds.video', 20);
            updateAt('streaming.cacheLoadThresholds.audio', 2);

            expect(settingAt('streaming.cacheLoadThresholds.video')).toBe(20);
            expect(settingAt('streaming.cacheLoadThresholds.audio')).toBe(2);
        });

        it('updates the gap jumping settings', () => {
            expect(settingAt('streaming.gaps.jumpGaps')).toBe(true);
            expect(settingAt('streaming.gaps.smallGapLimit')).toBe(1.5);
            expect(settingAt('streaming.gaps.jumpLargeGaps')).toBe(true);

            player.updateSettings({
                streaming: { gaps: { jumpGaps: false, smallGapLimit: 0.5, jumpLargeGaps: false } }
            });

            expect(settingAt('streaming.gaps.jumpGaps')).toBe(false);
            expect(settingAt('streaming.gaps.smallGapLimit')).toBe(0.5);
            expect(settingAt('streaming.gaps.jumpLargeGaps')).toBe(false);
        });
    });

    describe('ABR and configuration functions', () => {
        it('getAverageThroughput returns the value of the ThroughputController', () => {
            throughputControllerMock.averageThroughput = 3500;

            expect(player.getAverageThroughput(Constants.VIDEO)).toBe(3500);
        });

        it('setAutoPlay changes the autoplay state', () => {
            expect(player.getAutoPlay()).toBe(true);

            player.setAutoPlay(false);

            expect(player.getAutoPlay()).toBe(false);
        });

        it('addABRCustomRule throws a bad argument error for an invalid rule type or name', () => {
            expect(() => player.addABRCustomRule('unknownRuleType', 'newRuleName')).toThrow(Constants.BAD_ARGUMENT_ERROR);
            expect(() => player.addABRCustomRule(true, 'newRuleName')).toThrow(Constants.BAD_ARGUMENT_ERROR);
            expect(() => player.addABRCustomRule(1, 'string')).toThrow(Constants.BAD_ARGUMENT_ERROR);
            expect(() => player.addABRCustomRule(ABRRulesCollection.ABANDON_FRAGMENT_RULES, 1))
                .toThrow(Constants.BAD_ARGUMENT_ERROR);
            expect(() => player.addABRCustomRule(ABRRulesCollection.ABANDON_FRAGMENT_RULES, true))
                .toThrow(Constants.BAD_ARGUMENT_ERROR);
        });

        it('adds and removes custom ABR rules', () => {
            expect(player.getABRCustomRules()).toHaveLength(0);

            player.addABRCustomRule('qualitySwitchRules', 'testRule', {});

            expect(player.getABRCustomRules()).toHaveLength(1);
            expect(player.getABRCustomRules()[0].rulename).toBe('testRule');

            player.addABRCustomRule('qualitySwitchRules', 'testRule2', {});
            player.addABRCustomRule('qualitySwitchRules', 'testRule3', {});
            expect(player.getABRCustomRules()).toHaveLength(3);

            player.removeABRCustomRule('testRule');
            expect(player.getABRCustomRules().map(({ rulename }) => rulename)).toEqual(['testRule2', 'testRule3']);

            player.removeABRCustomRule();
            expect(player.getABRCustomRules()).toHaveLength(0);
        });

        it('adds, removes, clears and restores UTC timing sources', () => {
            expect(customParametersModel.getUTCTimingSources()).toHaveLength(0);

            player.addUTCTimingSource('urn:mpeg:dash:utc:http-head:2014', 'http://time.akamai.com');
            player.addUTCTimingSource('urn:mpeg:dash:utc:http-iso:2014', 'http://time.akamai.com');
            expect(customParametersModel.getUTCTimingSources()).toHaveLength(2);

            player.removeUTCTimingSource('urn:mpeg:dash:utc:http-head:2014', 'http://time.akamai.com');
            expect(customParametersModel.getUTCTimingSources()).toEqual([
                expect.objectContaining({ schemeIdUri: 'urn:mpeg:dash:utc:http-iso:2014' })
            ]);

            player.clearDefaultUTCTimingSources();
            expect(customParametersModel.getUTCTimingSources()).toHaveLength(0);

            player.restoreDefaultUTCTimingSources();
            expect(customParametersModel.getUTCTimingSources()).toHaveLength(1);
        });

        it('setXHRWithCredentialsForType stores the value in the CustomParametersModel', () => {
            expect(customParametersModel.getXHRWithCredentialsForType('GET')).toBe(false);
            expect(player.getXHRWithCredentialsForType('GET')).toBe(false);

            player.setXHRWithCredentialsForType('GET', true);

            expect(customParametersModel.getXHRWithCredentialsForType('GET')).toBe(true);
            expect(player.getXHRWithCredentialsForType('GET')).toBe(true);
        });

        describe('before initialize', () => {
            it.each([
                ['setRepresentationForTypeByIndex', ['video', 0]],
                ['setRepresentationForTypeById', ['video', 'rep1']]
            ])('%s throws', (method, args) => {
                expect(() => player[method](...args)).toThrow(STREAMING_NOT_INITIALIZED_ERROR);
            });
        });
    });

    describe('text functions before initialize', () => {
        it('setTextTrack throws', () => {
            expect(() => player.setTextTrack()).toThrow(PLAYBACK_NOT_INITIALIZED_ERROR);
        });

        it.each(['enableText', 'isTextEnabled'])('%s returns false', (method) => {
            expect(player[method]()).toBe(false);
        });
    });

    describe('video element functions', () => {
        describe('before initialize', () => {
            it.each([
                ['attachView', [], MEDIA_PLAYER_NOT_INITIALIZED_ERROR],
                ['getVideoElement', [], ELEMENT_NOT_ATTACHED_ERROR],
                ['attachTTMLRenderingDiv', [{ style: {} }], ELEMENT_NOT_ATTACHED_ERROR]
            ])('%s throws', (method, args, error) => {
                expect(() => player[method](...args)).toThrow(error);
            });
        });

        describe('after initialize', () => {
            beforeEach(() => {
                player.initialize(videoElementMock, dummyUrl, false);
            });

            it('getVideoElement returns the attached video element', () => {
                expect(player.getVideoElement()).toBe(videoElementMock);
            });

            it('attachView replaces the video element', () => {
                const newView = new VideoElementMock();

                player.attachView(newView);

                expect(player.getVideoElement()).toBe(newView);
            });

            it('attachTTMLRenderingDiv sets the TTML rendering div', () => {
                const ttmlRenderingDiv = { style: {} };
                expect(player.getTTMLRenderingDiv()).toBeUndefined();

                player.attachTTMLRenderingDiv(ttmlRenderingDiv);

                expect(player.getTTMLRenderingDiv()).toBe(ttmlRenderingDiv);
            });

            it('attachView throws when the view is not a video or audio element', () => {
                player.attachView(null);

                expect(() => player.attachView({ view: 'view' })).toThrow(VideoModel.VIDEO_MODEL_WRONG_ELEMENT_TYPE);
            });
        });
    });

    describe('stream and track functions', () => {
        describe('before initialize', () => {
            it.each([
                ['getCurrentRepresentationForType', STREAMING_NOT_INITIALIZED_ERROR],
                ['getRepresentationsByType', STREAMING_NOT_INITIALIZED_ERROR],
                ['getRepresentationsByTypeUnfiltered', STREAMING_NOT_INITIALIZED_ERROR],
                ['getStreamsFromManifest', STREAMING_NOT_INITIALIZED_ERROR],
                ['getTracksFor', STREAMING_NOT_INITIALIZED_ERROR],
                ['getTracksForTypeFromManifest', STREAMING_NOT_INITIALIZED_ERROR],
                ['getCurrentTrackFor', STREAMING_NOT_INITIALIZED_ERROR],
                ['setCurrentTrack', STREAMING_NOT_INITIALIZED_ERROR],
                ['setInitialMediaSettingsFor', MEDIA_PLAYER_NOT_INITIALIZED_ERROR],
                ['getInitialMediaSettingsFor', MEDIA_PLAYER_NOT_INITIALIZED_ERROR],
                ['getCurrentLiveLatency', MEDIA_PLAYER_NOT_INITIALIZED_ERROR]
            ])('%s throws', (method, error) => {
                expect(() => player[method]()).toThrow(error);
            });
        });

        describe('after initialize', () => {
            beforeEach(() => {
                player.initialize(videoElementMock, dummyUrl, false);
                mediaControllerMock.addTrack('track1');
                mediaControllerMock.addTrack('track2');
                mediaControllerMock.setTrack('track1');
            });

            it('getTracksFor returns the tracks of the MediaController', () => {
                expect(player.getTracksFor()).toEqual(['track1', 'track2']);
            });

            it('getCurrentTrackFor returns the current track', () => {
                expect(player.getCurrentTrackFor()).toBe('track1');
            });

            it('setInitialMediaSettingsFor stores an empty object for a string and normalises the role scheme', () => {
                expect(player.getInitialMediaSettingsFor('audio')).toBeUndefined();

                player.setInitialMediaSettingsFor('audio', 'settings');

                expect(player.getInitialMediaSettingsFor('audio')).toEqual({});

                player.setInitialMediaSettingsFor('text', {
                    lang: 'en',
                    role: 'caption',
                    accessibility: { schemeIdUri: 'urn:mpeg:dash:role:2011', value: '' }
                });

                // dash.js assumes the MPEG role scheme when none is provided
                expect(player.getInitialMediaSettingsFor('text')).toEqual({
                    lang: 'en',
                    role: { schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'caption' },
                    accessibility: { schemeIdUri: 'urn:mpeg:dash:role:2011', value: '' }
                });
            });

            it('setInitialMediaSettingsFor assumes the default schemeIdUri when none is provided', () => {
                player.setInitialMediaSettingsFor('audio', {
                    role: 'val1',
                    accessibility: 'val2',
                    viewpoint: 'val3',
                    audioChannelConfiguration: 'val4'
                });

                const initialSettings = player.getInitialMediaSettingsFor('audio');

                expect(initialSettings.role.schemeIdUri).toBe('urn:mpeg:dash:role:2011');
                expect(initialSettings.accessibility.schemeIdUri).toBe('urn:mpeg:dash:role:2011');
                expect(initialSettings.viewpoint.schemeIdUri).toBe('');
                expect(initialSettings.audioChannelConfiguration.schemeIdUri)
                    .toBe('urn:mpeg:mpegB:cicp:ChannelConfiguration');
            });

            it('setInitialMediaSettingsFor keeps the provided schemeIdUri', () => {
                const audioSettings = {
                    role: { schemeIdUri: 'test.scheme.1', value: 'val1' },
                    accessibility: { schemeIdUri: 'test.scheme.2', value: 'val2' },
                    viewpoint: { schemeIdUri: 'test.scheme.3', value: 'val3' },
                    audioChannelConfiguration: { schemeIdUri: 'test.scheme.4', value: 'val4' }
                };

                player.setInitialMediaSettingsFor('audio', audioSettings);

                expect(player.getInitialMediaSettingsFor('audio')).toEqual(audioSettings);
            });

            it('setInitialMediaSettingsFor passes the codec through', () => {
                player.setInitialMediaSettingsFor('audio', {
                    lang: 'de',
                    codec: 'audio/mp4;codecs="ec-3"'
                });

                expect(player.getInitialMediaSettingsFor('audio')).toEqual({
                    lang: 'de',
                    codec: 'audio/mp4;codecs="ec-3"'
                });
            });

            it('setCurrentTrack sets the track on the MediaController', () => {
                expect(mediaControllerMock.isCurrentTrack('audio')).toBe(false);

                player.setCurrentTrack('audio');

                expect(mediaControllerMock.isCurrentTrack('audio')).toBe(true);
            });
        });
    });

    describe('getRepresentationsByType and getRepresentationsByTypeUnfiltered', () => {
        const filteredVideoReps = [
            { id: 'rep1', bandwidth: 500000 },
            { id: 'rep2', bandwidth: 1000000 }
        ];
        const unfilteredVideoReps = [
            { id: 'rep1', bandwidth: 500000 },
            { id: 'rep2', bandwidth: 1000000 },
            { id: 'rep3', bandwidth: 3000000 }
        ];
        const filteredAudioReps = [{ id: 'audioRep1', bandwidth: 128000 }];
        const unfilteredAudioReps = [
            { id: 'audioRep1', bandwidth: 128000 },
            { id: 'audioRep2', bandwidth: 256000 }
        ];

        beforeEach(() => {
            player.initialize(videoElementMock, dummyUrl, false);
            const activeStream = streamControllerMock.getActiveStream();
            activeStream.setRepresentationsByType('video', filteredVideoReps, unfilteredVideoReps);
            activeStream.setRepresentationsByType('audio', filteredAudioReps, unfilteredAudioReps);
        });

        describe.each([
            ['getRepresentationsByType', filteredVideoReps, filteredAudioReps],
            ['getRepresentationsByTypeUnfiltered', unfilteredVideoReps, unfilteredAudioReps]
        ])('%s', (method, videoReps, audioReps) => {
            it('returns the representations of the active stream when no streamId is provided', () => {
                expect(player[method]('video')).toEqual(videoReps);
            });

            it('returns the representations for a specific streamId', () => {
                expect(player[method]('video', 'DUMMY_STREAM-01')).toEqual(videoReps);
            });

            it('returns the audio representations', () => {
                expect(player[method]('audio')).toEqual(audioReps);
            });

            it('returns an empty array when no stream is available', () => {
                vi.spyOn(streamControllerMock, 'getActiveStreamInfo').mockReturnValue(null);

                expect(player[method]('video')).toEqual([]);
            });

            it('returns an empty array for a type without representations', () => {
                expect(player[method]('text')).toEqual([]);
            });
        });

        it('getRepresentationsByTypeUnfiltered returns more representations than getRepresentationsByType', () => {
            const filtered = player.getRepresentationsByType('video');
            const unfiltered = player.getRepresentationsByTypeUnfiltered('video');

            expect(unfiltered.length).toBeGreaterThan(filtered.length);
        });
    });

    describe('refreshManifest', () => {
        it('throws before initialize', () => {
            expect(() => player.refreshManifest()).toThrow(MEDIA_PLAYER_NOT_INITIALIZED_ERROR);
        });

        it('calls the callback with an error when no source is attached', () => {
            const callback = vi.fn();
            player.initialize(videoElementMock, null, false);

            player.refreshManifest(callback);

            expect(callback).toHaveBeenCalledExactlyOnceWith(null, SOURCE_NOT_ATTACHED_ERROR);
        });

        describe('when a source is attached', () => {
            let callback;

            beforeEach(() => {
                vi.spyOn(streamControllerMock, 'refreshManifest');
                callback = vi.fn();
                player.initialize(videoElementMock, dummyUrl, false);
            });

            it('refreshes the manifest and calls the callback with the loaded manifest', () => {
                player.refreshManifest(callback);

                expect(streamControllerMock.refreshManifest).toHaveBeenCalledOnce();
                expect(callback).not.toHaveBeenCalled();

                eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                    sender: manifestLoaders[0],
                    manifest: { __mocked: true }
                });

                expect(callback).toHaveBeenCalledExactlyOnceWith({ __mocked: true });
            });

            it('calls the callback with the error when the refresh failed', () => {
                player.refreshManifest(callback);

                expect(streamControllerMock.refreshManifest).toHaveBeenCalledOnce();

                eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: manifestLoaders[0], error: 'Mocked!' });

                expect(callback).toHaveBeenCalledExactlyOnceWith(null, 'Mocked!');
            });
        });
    });

    describe('attachSource', () => {
        it('throws before initialize', () => {
            expect(() => player.attachSource(dummyUrl)).toThrow(MEDIA_PLAYER_NOT_INITIALIZED_ERROR);
        });
    });

    describe('retrieveManifest', () => {
        // retrieveManifest starts a real manifest request. Fake XHR keeps it from reaching the network and
        // finishing at a random time after the test.
        beforeEach(() => {
            window.XMLHttpRequest = fakeXhr.useFakeXMLHttpRequest();
            player.initialize(videoElementMock, null, false);
        });

        afterEach(() => {
            window.XMLHttpRequest.restore();
        });

        it('calls the callback with the manifest when INTERNAL_MANIFEST_LOADED is triggered', () => {
            const callback = vi.fn();

            player.retrieveManifest(dummyUrl, callback);
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                sender: manifestLoaders.at(-1),
                manifest: { __mocked: true }
            });

            expect(callback).toHaveBeenCalledExactlyOnceWith({ __mocked: true });
        });

        it('does not call the callback for an INTERNAL_MANIFEST_LOADED after reset', () => {
            const callback = vi.fn();

            player.retrieveManifest(dummyUrl, callback);
            const sender = manifestLoaders.at(-1);
            player.reset();
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender });

            expect(callback).not.toHaveBeenCalled();
        });

        it('calls only the callback of the request made after reset', () => {
            const firstCallback = vi.fn();
            const secondCallback = vi.fn();

            player.retrieveManifest(dummyUrl, firstCallback);
            const firstLoader = manifestLoaders.at(-1);
            player.reset();
            player.retrieveManifest(dummyUrl + '2', secondCallback);
            const secondLoader = manifestLoaders.at(-1);
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: firstLoader });
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: secondLoader });

            expect(firstCallback).not.toHaveBeenCalled();
            expect(secondCallback).toHaveBeenCalledOnce();
        });

        describe('while a stream is playing', () => {
            beforeEach(() => {
                player.attachSource(dummyUrl);
            });

            it('does not call the callback with a manifest the loader of the stream has loaded', () => {
                const callback = vi.fn();
                player.retrieveManifest(dummyUrl + '2', callback);

                eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                    sender: manifestLoaders[0],
                    manifest: { type: 'dynamic' }
                });

                expect(callback).not.toHaveBeenCalled();

                eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                    sender: manifestLoaders.at(-1),
                    manifest: { type: 'static' }
                });

                expect(callback).toHaveBeenCalledExactlyOnceWith({ type: 'static' });
            });

            it('does not call the callback of refreshManifest with the retrieved manifest', () => {
                const callback = vi.fn();
                player.retrieveManifest(dummyUrl + '2', vi.fn());
                player.refreshManifest(callback);

                eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                    sender: manifestLoaders.at(-1),
                    manifest: { type: 'static' }
                });

                expect(callback).not.toHaveBeenCalled();

                eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                    sender: manifestLoaders[0],
                    manifest: { type: 'dynamic' }
                });

                expect(callback).toHaveBeenCalledExactlyOnceWith({ type: 'dynamic' });
            });
        });
    });

    describe('metrics functions after initialize', () => {
        beforeEach(() => {
            player.initialize(videoElementMock, dummyUrl, false);
        });

        it('getDashMetrics returns the DashMetrics of the player', () => {
            expect(player.getDashMetrics()).toBe(DashMetrics(context).getInstance());
        });

        it.each([
            ['no type is given', undefined],
            ['the type is muxed', Constants.MUXED],
            ['the type is video', Constants.VIDEO]
        ])('getBufferLength returns NaN when %s', (_, type) => {
            expect(player.getBufferLength(type)).toBeNaN();
        });
    });
});
