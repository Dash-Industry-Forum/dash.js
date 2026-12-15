import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import StreamController from '../../../../src/streaming/controllers/StreamController.js';
import Events from '../../../../src/core/events/Events.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import ObjectsHelper from '../../helpers/ObjectsHelper.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import BaseURLControllerMock from '../../mocks/BaseURLControllerMock.js';
import ManifestLoaderMock from '../../mocks/ManifestLoaderMock.js';
import ManifestModelMock from '../../mocks/ManifestModelMock.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import URIFragmentModelMock from '../../mocks/URIFragmentModelMock.js';
import CapabilitiesFilterMock from '../../mocks/CapabilitiesFilterMock.js';
import ContentSteeringControllerMock from '../../mocks/ContentSteeringControllerMock.js';
import TextControllerMock from '../../mocks/TextControllerMock.js';
import ManifestUpdaterMock from '../../mocks/ManifestUpdaterMock.js';
import ServiceDescriptionController from '../../../../src/dash/controllers/ServiceDescriptionController.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import Errors from '../../../../src/core/errors/Errors.js';
import ProtectionErrors from '../../../../src/streaming/protection/errors/ProtectionErrors.js';
import ConformanceViolationConstants from '../../../../src/streaming/constants/ConformanceViolationConstants.js';
import { PlayList } from '../../../../src/streaming/vo/metrics/PlayList.js';

Events.extend(ProtectionEvents);

describe('StreamController', () => {
    let context;
    let eventBus;
    let settings;
    let streamController;

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        settings = Settings(context).getInstance();
        streamController = StreamController(context).getInstance();
    });

    describe('without setConfig', () => {
        it('getTimeRelativeToStreamId returns null when called without arguments', () => {
            expect(streamController.getTimeRelativeToStreamId()).toBeNull();
        });

        it('getStreamById returns null when called without arguments', () => {
            expect(streamController.getStreamById()).toBeNull();
        });

        it('getStreamById returns null when no stream has been composed', () => {
            expect(streamController.getStreamById('idx')).toBeNull();
        });

        it('getActiveStreamInfo returns null when there is no active stream', () => {
            expect(streamController.getActiveStreamInfo()).toBeNull();
        });

        [
            { method: 'initialize', error: Constants.MISSING_CONFIG_ERROR },
            { method: 'load', error: Constants.MISSING_CONFIG_ERROR },
            { method: 'loadWithManifest', error: 'initialize function has to be called previously' },
            { method: 'reset', error: Constants.MISSING_CONFIG_ERROR }
        ].forEach(({ method, error }) => {
            it(`${method} throws "${error}"`, () => {
                expect(() => streamController[method]()).toThrow(error);
            });
        });

        it('load throws when the manifestLoader has no load function', () => {
            streamController.setConfig({ manifestLoader: {} });

            expect(() => streamController.load()).toThrow(Constants.MISSING_CONFIG_ERROR);
        });

        it('getActiveStreamProcessors returns an empty array when there is no active stream', () => {
            expect(streamController.getActiveStreamProcessors()).toEqual([]);
        });

        it('hasAudioTrack returns false when there is no active stream', () => {
            expect(streamController.hasAudioTrack()).toBe(false);
        });

        it('hasVideoTrack returns false when there is no active stream', () => {
            expect(streamController.hasVideoTrack()).toBe(false);
        });

        it('getStreamForTime returns null when no stream has been composed', () => {
            expect(streamController.getStreamForTime(10)).toBeNull();
        });
    });

    describe('after initialize', () => {
        let adapterMock;
        let manifestLoaderMock;
        let errHandlerMock;
        let dashMetricsMock;
        let videoModelMock;
        let uriFragmentModelMock;
        let protectionController;

        function configureAndInitialize(overrides = {}) {
            streamController.setConfig({
                adapter: adapterMock,
                manifestLoader: manifestLoaderMock,
                timelineConverter: new ObjectsHelper().getDummyTimelineConverter(),
                manifestModel: new ManifestModelMock(),
                errHandler: errHandlerMock,
                dashMetrics: dashMetricsMock,
                protectionController,
                videoModel: videoModelMock,
                playbackController: new PlaybackControllerMock(),
                baseURLController: new BaseURLControllerMock(),
                capabilitiesFilter: new CapabilitiesFilterMock(),
                textController: new TextControllerMock(),
                contentSteeringController: new ContentSteeringControllerMock(),
                uriFragmentModel: uriFragmentModelMock,
                serviceDescriptionController: ServiceDescriptionController(context).getInstance(),
                settings,
                ...overrides
            });
            streamController.initialize(false);
        }

        beforeEach(() => {
            adapterMock = new AdapterMock();
            manifestLoaderMock = new ManifestLoaderMock();
            errHandlerMock = new ErrorHandlerMock();
            dashMetricsMock = new DashMetricsMock();
            videoModelMock = new VideoModelMock();
            uriFragmentModelMock = new URIFragmentModelMock();
            protectionController = {
                setMediaElement: vi.fn(),
                setProtectionData: vi.fn(),
                getProtectionData: vi.fn(),
                updateKeyStatusesMap: vi.fn()
            };
        });

        afterEach(() => {
            streamController.reset();
        });

        describe('loading', () => {
            beforeEach(() => {
                configureAndInitialize();
            });

            it('loadWithManifest triggers MANIFEST_UPDATED', () => {
                const onManifestUpdated = vi.fn();
                eventBus.on(Events.MANIFEST_UPDATED, onManifestUpdated);

                streamController.loadWithManifest({
                    loadedTime: new Date(),
                    url: 'http://localhost:8080/manifest.mpd',
                    Period: []
                });

                expect(onManifestUpdated).toHaveBeenCalledOnce();
            });

            it('load calls load on the ManifestLoader', () => {
                streamController.load('http://localhost:8080');

                expect(manifestLoaderMock.loadManifest).toBe(true);
            });
        });

        describe('error handling', () => {
            beforeEach(() => {
                configureAndInitialize();
            });

            it('reports an error when streams are composed without any period', () => {
                eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);

                expect(errHandlerMock.errorValue).toContain('There are no periods in the MPD');
            });

            [
                { code: 1, name: 'MEDIA_ERR_ABORTED' },
                { code: 2, name: 'MEDIA_ERR_NETWORK' },
                { code: 3, name: 'MEDIA_ERR_DECODE' },
                { code: 4, name: 'MEDIA_ERR_SRC_NOT_SUPPORTED' },
                { code: 5, name: 'MEDIA_ERR_ENCRYPTED' },
                { code: 6, name: 'UNKNOWN' }
            ].forEach(({ code, name }) => {
                it(`reports ${name} for a playback error with code ${code}`, () => {
                    // Without recovery attempts, MEDIA_ERR_DECODE is reported right away
                    settings.update({ errors: { recoverAttempts: { mediaErrorDecode: 0 } } });

                    eventBus.trigger(Events.PLAYBACK_ERROR, { error: { code } });

                    expect(errHandlerMock.errorValue).toContain(name);
                });
            });

            it('keeps a source that the application attaches from the error callback of a playback error', () => {
                const fallbackLoader = new ManifestLoaderMock();
                const fallbackLoaderResetSpy = vi.spyOn(fallbackLoader, 'reset');
                // Like MediaPlayer.attachSource called from an ERROR listener
                errHandlerMock.error = (error) => {
                    errHandlerMock.errorCode = error.code;
                    streamController.reset();
                    streamController.setConfig({ manifestLoader: fallbackLoader });
                    streamController.initialize(false);
                    streamController.load('https://example.com/fallback.mpd');
                };

                eventBus.trigger(Events.PLAYBACK_ERROR, { error: { code: 4 } });

                expect(errHandlerMock.errorCode).toBe(4);
                expect(fallbackLoader.loadManifest).toBe(true);
                expect(fallbackLoaderResetSpy).not.toHaveBeenCalled();
            });

            it('tears the streams down after a playback error if the application did not attach another source', () => {
                const onTeardownComplete = vi.fn();
                eventBus.on(Events.STREAM_TEARDOWN_COMPLETE, onTeardownComplete);

                eventBus.trigger(Events.PLAYBACK_ERROR, { error: { code: 4 } });

                expect(onTeardownComplete).toHaveBeenCalledOnce();
            });

            it('tears the streams down when MANIFEST_UPDATED carries an error', () => {
                const onTeardownComplete = vi.fn();
                eventBus.on(Events.STREAM_TEARDOWN_COMPLETE, onTeardownComplete);

                eventBus.trigger(Events.MANIFEST_UPDATED, { error: {} });

                expect(onTeardownComplete).toHaveBeenCalledOnce();
            });
        });

        describe('start time', () => {
            const STATIC_STREAM_INFO = { manifestInfo: { isDynamic: false }, start: 10, duration: 600, id: '1' };
            const DYNAMIC_STREAM_INFO = {
                manifestInfo: { isDynamic: true, dvrWindowSize: 30, minBufferTime: 4 },
                start: 10,
                duration: Infinity,
                id: '1'
            };
            const DVR_WINDOW_RANGE = { start: 70, end: 100 };
            const LIVE_START_TIME = 85;

            // Composes the streams for the given stream infos and resolves with the start time of the initial
            // stream switch
            async function getInitialStartTime(streamsInfo) {
                vi.spyOn(adapterMock, 'getStreamsInfo').mockReturnValue(streamsInfo);
                const initialStreamSwitch = new Promise((resolve) => {
                    eventBus.on(Events.INITIAL_STREAM_SWITCH, resolve);
                });

                eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);

                const { startTime } = await initialStreamSwitch;
                // activeStream is only assigned by _switchStream() right after INITIAL_STREAM_SWITCH is
                // triggered, so let that synchronous call complete first.
                await new Promise((resolve) => setTimeout(resolve, 0));
                return startTime;
            }

            function seek(seekTime) {
                const seekEvent = { seekTime };
                eventBus.trigger(Events.PLAYBACK_SEEKING, seekEvent);
                return seekEvent.seekTime;
            }

            beforeEach(() => {
                videoModelMock.time = -1;
                dashMetricsMock.addDVRInfo('video', Date.now(), null, DVR_WINDOW_RANGE);
            });

            describe('static streams', () => {
                // Latest time playback can start or seek to
                function getEndOfContent() {
                    return STATIC_STREAM_INFO.start + STATIC_STREAM_INFO.duration -
                        settings.get().streaming.seekDurationBackoff;
                }

                beforeEach(() => {
                    vi.spyOn(adapterMock, 'getIsDynamic').mockReturnValue(false);
                    configureAndInitialize();
                });

                it('starts at the period start', async () => {
                    expect(await getInitialStartTime([STATIC_STREAM_INFO])).toBe(STATIC_STREAM_INFO.start);
                });

                it('clamps a seek time far beyond the last period to the end of content minus the seekDurationBackoff', async () => {
                    await getInitialStartTime([STATIC_STREAM_INFO]);

                    const seekTime = seek(999999999);

                    expect(seekTime).toBe(getEndOfContent());
                });

                [
                    { t: '10', description: 'at period start + #t', expected: STATIC_STREAM_INFO.start + 10 },
                    {
                        t: '10.555',
                        description: 'at period start + #t with milliseconds',
                        expected: STATIC_STREAM_INFO.start + 10.555
                    },
                    { t: '-20', description: 'at the period start when #t is before it', expected: STATIC_STREAM_INFO.start },
                    {
                        t: 'posix:10',
                        description: 'at the period start when #t=posix: is used',
                        expected: STATIC_STREAM_INFO.start
                    },
                    { t: 'abcd', description: 'at the period start when #t is not valid', expected: STATIC_STREAM_INFO.start }
                ].forEach(({ t, description, expected }) => {
                    it(`starts ${description} (#t=${t})`, async () => {
                        uriFragmentModelMock.setURIFragmentData({ t });

                        expect(await getInitialStartTime([STATIC_STREAM_INFO])).toBe(expected);
                    });
                });

                it('clamps the start time when #t is beyond the end of the content', async () => {
                    uriFragmentModelMock.setURIFragmentData({ t: '999999999' });

                    expect(await getInitialStartTime([STATIC_STREAM_INFO])).toBe(getEndOfContent());
                });
            });

            describe('dynamic streams', () => {
                beforeEach(() => {
                    adapterMock.setRegularPeriods([{ mpd: { availabilityStartTime: new Date(0) } }]);
                    vi.spyOn(adapterMock, 'getIsDynamic').mockReturnValue(true);
                    configureAndInitialize();
                });

                it('starts at the live start time', async () => {
                    expect(await getInitialStartTime([DYNAMIC_STREAM_INFO])).toBe(LIVE_START_TIME);
                });

                it('does not clamp a seek time beyond the announced end of a dynamic stream with finite duration', async () => {
                    // Planned-end live event: dynamic manifest with a finite announced duration
                    await getInitialStartTime([{ ...DYNAMIC_STREAM_INFO, duration: 600 }]);

                    expect(seek(999999999)).toBe(999999999);
                });

                [
                    { t: '70', description: 'at period start + #t', expected: DYNAMIC_STREAM_INFO.start + 70 },
                    { t: '-10', description: 'at the DVR window start when #t is before it', expected: DVR_WINDOW_RANGE.start },
                    { t: 'abcd', description: 'at the live start time when #t is not valid', expected: LIVE_START_TIME },
                    {
                        t: `posix:${DVR_WINDOW_RANGE.start + 10}`,
                        description: 'at #t=posix',
                        expected: DVR_WINDOW_RANGE.start + 10
                    },
                    {
                        t: `posix:${DVR_WINDOW_RANGE.start + 10.555}`,
                        description: 'at #t=posix with milliseconds',
                        expected: DVR_WINDOW_RANGE.start + 10.555
                    },
                    { t: 'posix:0', description: 'at the DVR window start when #t=posix is before it', expected: DVR_WINDOW_RANGE.start },
                    {
                        t: `posix:${DVR_WINDOW_RANGE.end + 10}`,
                        description: 'at the live start time when #t=posix is beyond the DVR window',
                        expected: LIVE_START_TIME
                    },
                    { t: 'posix:abcd', description: 'at the live start time when #t=posix is not valid', expected: LIVE_START_TIME }
                ].forEach(({ t, description, expected }) => {
                    it(`starts ${description} (#t=${t})`, async () => {
                        uriFragmentModelMock.setURIFragmentData({ t });

                        expect(await getInitialStartTime([DYNAMIC_STREAM_INFO])).toBe(expected);
                    });
                });

                describe('content pending', () => {
                    const PENDING_MANIFEST = { type: 'dynamic', url: 'https://example.com/live.mpd' };
                    let capabilitiesFilterMock;
                    let filterSpy;
                    let getIsContentPendingSpy;
                    let onContentPending;

                    // The content is checked once the capabilities have been filtered, which resolves asynchronously
                    async function updateManifest(manifest) {
                        eventBus.trigger(Events.MANIFEST_UPDATED, { manifest });
                        for (let i = 0; i < 10; i++) {
                            await Promise.resolve();
                        }
                    }

                    // Capability filtering of the next MPD update stays pending until the returned function is called
                    function holdNextFiltering() {
                        let resolveFilter;
                        filterSpy.mockReturnValueOnce(new Promise((resolve) => {
                            resolveFilter = resolve;
                        }));
                        return () => resolveFilter();
                    }

                    beforeEach(() => {
                        vi.useFakeTimers({ now: Date.now(), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
                        capabilitiesFilterMock = new CapabilitiesFilterMock();
                        // An MPD update that lists content reaches the UTC timing sources
                        streamController.setConfig({
                            capabilitiesFilter: capabilitiesFilterMock,
                            customParametersModel: { getUTCTimingSources: () => [] }
                        });
                        vi.spyOn(adapterMock, 'getStreamsInfo').mockReturnValue([DYNAMIC_STREAM_INFO]);
                        getIsContentPendingSpy = vi.spyOn(adapterMock, 'getIsContentPending').mockReturnValue(true);
                        filterSpy = vi.spyOn(capabilitiesFilterMock, 'filterUnsupportedFeatures');
                        onContentPending = vi.fn();
                        eventBus.on(Events.MANIFEST_CONTENT_PENDING, onContentPending);
                    });

                    afterEach(() => {
                        vi.useRealTimers();
                    });

                    it('reports the content as pending after filtering and without composing streams', async () => {
                        await updateManifest(PENDING_MANIFEST);

                        expect(filterSpy).toHaveBeenCalledBefore(getIsContentPendingSpy);
                        expect(getIsContentPendingSpy).toHaveBeenCalledWith(PENDING_MANIFEST, expect.any(Number));
                        expect(onContentPending).toHaveBeenCalledOnce();
                        expect(streamController.getStreams()).toEqual([]);
                        expect(errHandlerMock.errorCode).toBeUndefined();
                    });

                    it('checks the content with the wall-clock time synchronized with the server', async () => {
                        const timelineConverter = new ObjectsHelper().getDummyTimelineConverter();
                        timelineConverter.getClientTimeOffset = () => 2;
                        streamController.setConfig({ timelineConverter });

                        await updateManifest(PENDING_MANIFEST);

                        expect(getIsContentPendingSpy).toHaveBeenCalledWith(PENDING_MANIFEST, Date.now() + 2000);
                    });

                    it('keeps waiting while the timeout has not expired', async () => {
                        settings.update({ streaming: { liveContentPendingTimeoutInSeconds: 10 } });
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(9000);
                        await updateManifest(PENDING_MANIFEST);

                        expect(onContentPending).toHaveBeenCalledTimes(2);
                        expect(errHandlerMock.errorCode).toBeUndefined();
                    });

                    it('raises an error once the timeout expired, also without further MPD updates', async () => {
                        settings.update({ streaming: { liveContentPendingTimeoutInSeconds: 10 } });
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(9999);
                        expect(errHandlerMock.errorCode).toBeUndefined();

                        vi.advanceTimersByTime(1);
                        expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                        expect(errHandlerMock.errorValue).toContain('10 seconds');
                    });

                    it('keeps a source that the application attaches from the error callback of the timeout', async () => {
                        settings.update({ streaming: { liveContentPendingTimeoutInSeconds: 10 } });
                        const fallbackLoader = new ManifestLoaderMock();
                        const fallbackLoaderResetSpy = vi.spyOn(fallbackLoader, 'reset');
                        // Like MediaPlayer.attachSource called from an ERROR listener
                        errHandlerMock.error = (error) => {
                            errHandlerMock.errorCode = error.code;
                            streamController.reset();
                            streamController.setConfig({ manifestLoader: fallbackLoader });
                            streamController.initialize(false);
                            streamController.load('https://example.com/fallback.mpd');
                        };
                        await updateManifest(PENDING_MANIFEST);

                        vi.advanceTimersByTime(10000);

                        expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                        expect(fallbackLoader.loadManifest).toBe(true);
                        expect(fallbackLoaderResetSpy).not.toHaveBeenCalled();
                    });

                    it('counts the timeout from the first pending MPD', async () => {
                        settings.update({ streaming: { liveContentPendingTimeoutInSeconds: 10 } });
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(8000);
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(2000);

                        expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                    });

                    it('does not raise the error before a timeout longer than the maximum timer delay expired', async () => {
                        const timeoutInSeconds = 30 * 24 * 3600;
                        settings.update({ streaming: { liveContentPendingTimeoutInSeconds: timeoutInSeconds } });
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(1000);
                        expect(errHandlerMock.errorCode).toBeUndefined();

                        vi.advanceTimersByTime(timeoutInSeconds * 1000 - 2000);
                        expect(errHandlerMock.errorCode).toBeUndefined();

                        vi.advanceTimersByTime(1000);
                        expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                    });

                    it('waits without limit by default', async () => {
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(24 * 3600 * 1000);
                        await updateManifest(PENDING_MANIFEST);

                        expect(onContentPending).toHaveBeenCalledTimes(2);
                        expect(errHandlerMock.errorCode).toBeUndefined();
                    });

                    it('does not raise the timeout error once the streams are composed', async () => {
                        settings.update({ streaming: { liveContentPendingTimeoutInSeconds: 10 } });
                        await updateManifest(PENDING_MANIFEST);
                        getIsContentPendingSpy.mockReturnValue(false);
                        // Starts the time synchronization and with it the composition of the streams
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(10000);

                        // Without UTC timing sources the time synchronization reports TIME_SYNC_FAILED_ERROR_CODE
                        expect(errHandlerMock.errorCode).not.toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                    });

                    it('does not raise the timeout error while an MPD update is still filtered at the deadline', async () => {
                        settings.update({ streaming: { liveContentPendingTimeoutInSeconds: 60 } });
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(59000);

                        // Content arrives, but capability filtering is still running at 60 s
                        const releaseFiltering = holdNextFiltering();
                        getIsContentPendingSpy.mockReturnValue(false);
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(2000);
                        releaseFiltering();
                        await updateManifest(PENDING_MANIFEST);

                        expect(errHandlerMock.errorCode).toBeUndefined();
                    });

                    it('raises the timeout error at once if the MPD is still pending once filtered after the deadline', async () => {
                        settings.update({ streaming: { liveContentPendingTimeoutInSeconds: 10 } });
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(9000);

                        const releaseFiltering = holdNextFiltering();
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(2000);
                        expect(errHandlerMock.errorCode).toBeUndefined();

                        releaseFiltering();
                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(0);

                        expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                    });

                    [null, -1].forEach((timeoutInSeconds) => {
                        it(`waits without limit if the timeout is set to ${timeoutInSeconds}`, async () => {
                            settings.update({ streaming: { liveContentPendingTimeoutInSeconds: timeoutInSeconds } });
                            await updateManifest(PENDING_MANIFEST);
                            vi.advanceTimersByTime(3600 * 1000);

                            expect(errHandlerMock.errorCode).toBeUndefined();
                        });
                    });

                    it('raises an error at once if the MPD has no minimumUpdatePeriod', async () => {
                        vi.spyOn(adapterMock, 'getManifestUpdatePeriod').mockReturnValue(NaN);

                        await updateManifest(PENDING_MANIFEST);

                        expect(onContentPending).not.toHaveBeenCalled();
                        expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                        expect(errHandlerMock.errorValue).toContain('minimumUpdatePeriod');
                    });

                    it('raises an error at once if the MPD has no URL to update it from', async () => {
                        await updateManifest({ type: 'dynamic' });

                        expect(onContentPending).not.toHaveBeenCalled();
                        expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                        expect(errHandlerMock.errorValue).toContain('no URL');
                    });

                    it('waits for an MPD without URL that has a Location', async () => {
                        vi.spyOn(adapterMock, 'getLocation').mockReturnValue([{ url: 'https://example.com/live.mpd' }]);

                        await updateManifest({ type: 'dynamic' });

                        expect(onContentPending).toHaveBeenCalledOnce();
                        expect(errHandlerMock.errorCode).toBeUndefined();
                    });

                    it('raises an error if the presentation ended before its MPD listed content', async () => {
                        await updateManifest(PENDING_MANIFEST);
                        getIsContentPendingSpy.mockReturnValue(false);
                        vi.spyOn(adapterMock, 'getListsContent').mockReturnValue(false);

                        await updateManifest({ type: 'static', url: PENDING_MANIFEST.url });

                        expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                        expect(errHandlerMock.errorValue).toContain('ended');
                    });

                    it('does not wait for content that the capability filtering removed completely', async () => {
                        // Media Representations before filtering, none after: the platform does not support them
                        vi.spyOn(adapterMock, 'getHasMediaRepresentations')
                            .mockReturnValueOnce(true)
                            .mockReturnValue(false);

                        await updateManifest(PENDING_MANIFEST);

                        expect(onContentPending).not.toHaveBeenCalled();
                    });

                    it('waits for content of an MPD that had no media Representation before filtering either', async () => {
                        vi.spyOn(adapterMock, 'getHasMediaRepresentations').mockReturnValue(false);

                        await updateManifest(PENDING_MANIFEST);

                        expect(onContentPending).toHaveBeenCalledOnce();
                    });

                    it('stops waiting for content once an MPD update lists only unsupported content', async () => {
                        settings.update({ streaming: { liveContentPendingTimeoutInSeconds: 10 } });
                        await updateManifest(PENDING_MANIFEST);
                        vi.spyOn(adapterMock, 'getHasMediaRepresentations')
                            .mockReturnValueOnce(true)
                            .mockReturnValue(false);

                        await updateManifest(PENDING_MANIFEST);
                        vi.advanceTimersByTime(10000);

                        expect(onContentPending).toHaveBeenCalledOnce();
                        expect(errHandlerMock.errorValue ?? '').not.toContain('ended');
                        expect(errHandlerMock.errorValue ?? '').not.toContain('within 10 seconds');
                    });

                    it('raises an error if the presentation ended while content was pending and its final static MPD is ignored', async () => {
                        settings.update({ streaming: { ignoreFinalStaticManifestOnDynamicToStaticTransition: true } });
                        await updateManifest(PENDING_MANIFEST);

                        // The ManifestUpdater stops refreshing and does not trigger MANIFEST_UPDATED for the static MPD
                        eventBus.trigger(MediaPlayerEvents.DYNAMIC_TO_STATIC);

                        expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                        expect(errHandlerMock.errorValue).toContain('ended');
                    });

                    it('leaves the end of a presentation whose content was pending to its final static MPD if it is applied', async () => {
                        await updateManifest(PENDING_MANIFEST);

                        eventBus.trigger(MediaPlayerEvents.DYNAMIC_TO_STATIC);

                        expect(errHandlerMock.errorCode).toBeUndefined();
                    });

                    it('starts the stream once the content is no longer pending', async () => {
                        vi.useRealTimers();
                        await updateManifest(PENDING_MANIFEST);
                        expect(onContentPending).toHaveBeenCalledOnce();

                        getIsContentPendingSpy.mockReturnValue(false);

                        expect(await getInitialStartTime([DYNAMIC_STREAM_INFO])).toBe(LIVE_START_TIME);
                    });

                    it('does not check for pending content once a stream is active', async () => {
                        vi.useRealTimers();
                        getIsContentPendingSpy.mockReturnValue(false);
                        await getInitialStartTime([DYNAMIC_STREAM_INFO]);
                        getIsContentPendingSpy.mockClear();
                        filterSpy.mockClear();
                        getIsContentPendingSpy.mockReturnValue(true);

                        await updateManifest(PENDING_MANIFEST);

                        expect(filterSpy).toHaveBeenCalledOnce();
                        expect(getIsContentPendingSpy).not.toHaveBeenCalled();
                        expect(onContentPending).not.toHaveBeenCalled();
                    });
                });

                describe('startup failures', () => {
                    // Lets the asynchronous composition of the streams settle
                    function settle() {
                        return new Promise((resolve) => setTimeout(resolve, 0));
                    }

                    beforeEach(() => {
                        vi.spyOn(adapterMock, 'getStreamsInfo').mockReturnValue([DYNAMIC_STREAM_INFO]);
                    });

                    it('raises an error event instead of rejecting if the first stream can not be initialized', async () => {
                        vi.spyOn(dashMetricsMock, 'getCurrentDVRInfo').mockReturnValue(null);

                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        await settle();

                        expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                    });

                    it('raises an error event if the switch to the first stream fails twice', async () => {
                        const onInitialStreamSwitch = vi.fn(() => {
                            throw new Error('initial stream switch failed');
                        });
                        eventBus.on(Events.INITIAL_STREAM_SWITCH, onInitialStreamSwitch);

                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        await settle();

                        expect(onInitialStreamSwitch).toHaveBeenCalledTimes(2);
                        expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
                    });

                    it('starts the first stream if only the first switch to it fails', async () => {
                        const onInitialStreamSwitch = vi.fn()
                            .mockImplementationOnce(() => {
                                throw new Error('initial stream switch failed');
                            });
                        const onStreamsComposed = vi.fn();
                        eventBus.on(Events.INITIAL_STREAM_SWITCH, onInitialStreamSwitch);
                        eventBus.on(Events.STREAMS_COMPOSED, onStreamsComposed);

                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        await settle();

                        expect(onInitialStreamSwitch).toHaveBeenCalledTimes(2);
                        expect(onStreamsComposed).toHaveBeenCalledOnce();
                        expect(errHandlerMock.errorCode).toBeUndefined();
                    });

                    it('does not start the first stream of a session that has been reset while its streams were initialized', async () => {
                        const onInitialStreamSwitch = vi.fn();
                        const onStreamsComposed = vi.fn();
                        eventBus.on(Events.INITIAL_STREAM_SWITCH, onInitialStreamSwitch);
                        eventBus.on(Events.STREAMS_COMPOSED, onStreamsComposed);

                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        streamController.reset();
                        errHandlerMock.reset();
                        await settle();

                        expect(onInitialStreamSwitch).not.toHaveBeenCalled();
                        expect(onStreamsComposed).not.toHaveBeenCalled();
                        expect(errHandlerMock.errorCode).toBeUndefined();
                    });

                    it('does not raise an error for the first composition once the stream is active', async () => {
                        // Failures once the stream is active are rethrown and end up as an unhandled rejection
                        const onUnhandledRejection = (event) => event.preventDefault();
                        window.addEventListener('unhandledrejection', onUnhandledRejection);
                        eventBus.on(Events.STREAMS_COMPOSED, () => {
                            throw new Error('STREAMS_COMPOSED listener failed');
                        });

                        try {
                            expect(await getInitialStartTime([DYNAMIC_STREAM_INFO])).toBe(LIVE_START_TIME);
                            await new Promise((resolve) => setTimeout(resolve, 10));

                            expect(errHandlerMock.errorCode).toBeUndefined();
                        } finally {
                            window.removeEventListener('unhandledrejection', onUnhandledRejection);
                        }
                    });

                    it('ignores a failed first composition of a session that has been reset', async () => {
                        vi.spyOn(dashMetricsMock, 'getCurrentDVRInfo').mockReturnValue(null);

                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        streamController.reset();
                        errHandlerMock.reset();
                        await settle();

                        expect(errHandlerMock.errorCode).toBeUndefined();
                    });

                    it('does not start a reset session once the waiting time of a start time in the future expired', async () => {
                        vi.useFakeTimers({ now: Date.now(), toFake: ['setTimeout', 'clearTimeout'] });
                        try {
                            const getCurrentDVRInfoSpy = vi.spyOn(dashMetricsMock, 'getCurrentDVRInfo')
                                .mockReturnValue({ range: { start: 0, end: -10 } });
                            const onInitialStreamSwitch = vi.fn();
                            eventBus.on(Events.INITIAL_STREAM_SWITCH, onInitialStreamSwitch);
                            const astInFuture = new Promise((resolve) => {
                                eventBus.on(Events.AST_IN_FUTURE, resolve);
                            });

                            eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                            vi.runOnlyPendingTimers();
                            await astInFuture;

                            streamController.reset();
                            errHandlerMock.reset();
                            getCurrentDVRInfoSpy.mockReturnValue({ range: DVR_WINDOW_RANGE });
                            vi.advanceTimersByTime(3600 * 1000);
                            await Promise.resolve();

                            expect(onInitialStreamSwitch).not.toHaveBeenCalled();
                            expect(errHandlerMock.errorCode).toBeUndefined();
                            expect(vi.getTimerCount()).toBe(0);
                        } finally {
                            vi.useRealTimers();
                        }
                    });
                });
            });
        });

        describe('period switch from an unencrypted to an encrypted period', () => {
            const CLEAR_STREAM_INFO = {
                manifestInfo: { isDynamic: false }, start: 0, duration: 10, id: 'clear', isEncrypted: false
            };
            const ENCRYPTED_STREAM_INFO = {
                manifestInfo: { isDynamic: false }, start: 10, duration: 10, id: 'encrypted', isEncrypted: true
            };

            /**
             * Starts playback in the unencrypted period and reports it as completely buffered. The encrypted period is
             * only preloaded into the existing SourceBuffers if the period switch can be seamless.
             * @return {Promise<boolean>} true if the SourceBuffers are kept for the encrypted period
             */
            async function areSourceBuffersKeptForEncryptedPeriod() {
                let startPreloading;
                const streamsComposed = new Promise((resolve) => {
                    eventBus.on(Events.STREAMS_COMPOSED, () => {
                        const [clearStream, encryptedStream] = streamController.getStreams();
                        startPreloading = vi.spyOn(encryptedStream, 'startPreloading').mockResolvedValue();
                        vi.spyOn(clearStream, 'getHasFinishedBuffering').mockReturnValue(true);
                        resolve();
                    });
                });

                eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                await streamsComposed;
                // The StreamController checks if prebuffering can start right after triggering STREAMS_COMPOSED
                await new Promise((resolve) => setTimeout(resolve, 0));

                return startPreloading.mock.calls.length > 0;
            }

            beforeEach(() => {
                videoModelMock.time = -1;
                dashMetricsMock.addDVRInfo('video', Date.now(), null, { start: 0, end: 20 });
                vi.spyOn(adapterMock, 'getStreamsInfo').mockReturnValue([CLEAR_STREAM_INFO, ENCRYPTED_STREAM_INFO]);
                vi.spyOn(adapterMock, 'getIsDynamic').mockReturnValue(false);
            });

            [
                { description: 'does not keep the SourceBuffers when no license has been applied', hasLicenseBeenApplied: () => false, expected: false },
                { description: 'does not keep the SourceBuffers when the ProtectionController can not report an applied license', hasLicenseBeenApplied: undefined, expected: false },
                { description: 'keeps the SourceBuffers when a license has been applied', hasLicenseBeenApplied: () => true, expected: true }
            ].forEach(({ description, hasLicenseBeenApplied, expected }) => {
                it(description, async () => {
                    if (hasLicenseBeenApplied) {
                        protectionController.hasLicenseBeenApplied = hasLicenseBeenApplied;
                    }
                    configureAndInitialize({
                        capabilities: {
                            isProtectionCompatible: (previousStreamInfo, newStreamInfo) =>
                                !(!previousStreamInfo.isEncrypted && newStreamInfo.isEncrypted),
                            supportsChangeType: () => true
                        }
                    });

                    expect(await areSourceBuffersKeptForEncryptedPeriod()).toBe(expected);
                });
            });
        });
    });

    describe('refreshManifest', () => {
        let manifestUpdaterMock;

        beforeEach(() => {
            manifestUpdaterMock = new ManifestUpdaterMock();
            vi.spyOn(manifestUpdaterMock, 'refreshManifest');
            streamController.setConfig({ manifestUpdater: manifestUpdaterMock });
        });

        it('calls refreshManifest on the ManifestUpdater', () => {
            streamController.refreshManifest();

            expect(manifestUpdaterMock.refreshManifest).toHaveBeenCalledOnce();
        });

        it('does not call refreshManifest on the ManifestUpdater while it is already updating', () => {
            vi.spyOn(manifestUpdaterMock, 'getIsUpdating').mockReturnValue(true);

            streamController.refreshManifest();

            expect(manifestUpdaterMock.refreshManifest).not.toHaveBeenCalled();
        });
    });
    describe('with stubbed streams', () => {
        let streamsInfo;
        let streamStubs;
        let mediaSource;
        let mediaSourceController;
        let timeSyncController;
        let eventController;
        let manifestUpdater;
        let extUrlQueryInfoController;
        let adapter;
        let dashMetrics;
        let dvrRange;
        let playbackController;
        let time;
        let videoModel;
        let timelineConverter;
        let manifest;
        let errHandler;
        let baseURLController;
        let capabilities;
        let capabilitiesFilter;
        let contentSteeringController;
        let serviceDescriptionController;
        let mediaPlayerModel;
        let uriFragmentModel;
        let mediaController;
        let protectionController;

        function createProcessorStub(type, streamId) {
            const mediaInfo = { id: `${streamId}-${type}`, type, codec: `${type}/mp4;codecs="x"` };
            return {
                getType: () => type,
                getStreamId: () => streamId,
                getMediaInfo: vi.fn().mockReturnValue(mediaInfo),
                getAllMediaInfos: vi.fn().mockReturnValue([mediaInfo]),
                getRepresentation: vi.fn().mockReturnValue({ id: `${streamId}-${type}-rep` }),
                getBuffer: vi.fn().mockReturnValue({ getType: () => type }),
                prepareInnerPeriodPlaybackSeeking: vi.fn().mockResolvedValue(undefined),
                prepareOuterPeriodPlaybackSeeking: vi.fn().mockResolvedValue(undefined),
                finalisePlayList: vi.fn()
            };
        }

        // One stub per Stream that StreamController creates, see streamFor()
        function createStreamStub({ streamInfo }) {
            let active = false;
            let preloaded = false;
            let ended = false;
            const processors = [createProcessorStub('video', streamInfo.id), createProcessorStub('audio', streamInfo.id)];
            return {
                getId: () => streamInfo.id,
                getStreamInfo: () => streamInfo,
                getStartTime: () => streamInfo.start,
                getDuration: () => streamInfo.duration,
                initialize: vi.fn(),
                updateData: vi.fn().mockResolvedValue(undefined),
                getIsActive: () => active,
                activate: vi.fn(() => {
                    active = true;
                    return Promise.resolve();
                }),
                deactivate: vi.fn(() => {
                    active = false;
                    preloaded = false;
                }),
                getPreloaded: () => preloaded,
                startPreloading: vi.fn(() => {
                    preloaded = true;
                    return Promise.resolve();
                }),
                getStreamProcessors: () => processors,
                startScheduleControllers: vi.fn(),
                setMediaSource: vi.fn().mockResolvedValue(undefined),
                initializeForTextWithMediaSource: vi.fn(),
                getHasFinishedBuffering: vi.fn().mockReturnValue(false),
                checkAndHandleCompletedBuffering: vi.fn(),
                getIsEndedEventSignaled: () => ended,
                setIsEndedEventSignaled: vi.fn((value) => {
                    ended = value;
                }),
                prepareQualityChange: vi.fn(),
                prepareTrackChange: vi.fn(),
                getHasAudioTrack: () => true,
                getHasVideoTrack: () => true,
                triggerProtectionError: vi.fn(),
                reset: vi.fn()
            };
        }

        function streamFor(id) {
            return streamStubs.find((stream) => stream.getId() === id);
        }

        function createStreamInfo(id, start, duration, overrides = {}) {
            return {
                id,
                start,
                duration,
                isLast: false,
                manifestInfo: { isDynamic: false, duration: 30 },
                ...overrides
            };
        }

        function stubFactories() {
            streamStubs = [];
            mediaSource = {
                readyState: 'open',
                listeners: {},
                addEventListener(name, listener) {
                    this.listeners[name] = listener;
                },
                removeEventListener: vi.fn()
            };
            mediaSourceController = {
                setConfig: vi.fn(),
                createMediaSource: vi.fn(() => mediaSource),
                attachMediaSource: vi.fn().mockReturnValue('blob:media-source'),
                detachMediaSource: vi.fn(),
                setDuration: vi.fn(),
                setSeekable: vi.fn(),
                clearSeekableRange: vi.fn(),
                signalEndOfStream: vi.fn()
            };
            timeSyncController = { setConfig: vi.fn(), initialize: vi.fn(), reset: vi.fn(), attemptSync: vi.fn() };
            eventController = { setConfig: vi.fn(), start: vi.fn(), reset: vi.fn() };
            manifestUpdater = {
                setConfig: vi.fn(),
                initialize: vi.fn(),
                setManifest: vi.fn(),
                reset: vi.fn(),
                getIsUpdating: vi.fn().mockReturnValue(false),
                refreshManifest: vi.fn()
            };
            extUrlQueryInfoController = { createFinalQueryStrings: vi.fn() };
            FactoryMaker.extend('Stream', (config) => {
                const stream = createStreamStub(config);
                streamStubs.push(stream);
                return stream;
            }, false, context);
            FactoryMaker.extend('MediaSourceController', () => mediaSourceController, false, context);
            FactoryMaker.extend('TimeSyncController', () => timeSyncController, false, context);
            FactoryMaker.extend('EventController', () => eventController, false, context);
            FactoryMaker.extend('ManifestUpdater', () => manifestUpdater, false, context);
            FactoryMaker.extend('ExtUrlQueryInfoController', () => extUrlQueryInfoController, false, context);
        }

        function configure(overrides = {}) {
            streamController.setConfig({
                adapter,
                manifestLoader: { load: vi.fn(), reset: vi.fn() },
                timelineConverter,
                manifestModel: { getValue: () => manifest, setValue: vi.fn() },
                errHandler,
                dashMetrics,
                videoModel,
                playbackController,
                baseURLController,
                capabilities,
                capabilitiesFilter,
                contentSteeringController,
                serviceDescriptionController,
                mediaPlayerModel,
                customParametersModel: { getUTCTimingSources: () => [{ scheme: 'custom' }] },
                uriFragmentModel,
                mediaController,
                textController: new TextControllerMock(),
                settings,
                ...overrides
            });
        }

        function flush() {
            return new Promise((resolve) => setTimeout(resolve, 0));
        }

        function onEvent(event) {
            const listener = vi.fn();
            eventBus.on(event, listener);
            return listener;
        }

        async function openMediaSource() {
            mediaSource.listeners.sourceopen();
            await flush();
        }

        // Composes the streams and starts playback of the first one, the way TIME_SYNCHRONIZATION_COMPLETED does
        async function start() {
            eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
            await flush();
            await openMediaSource();
        }

        beforeEach(() => {
            context = {};
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            stubFactories();
            streamController = StreamController(context).getInstance();

            streamsInfo = [createStreamInfo('p0', 0, 10), createStreamInfo('p1', 10, 20, { isLast: true })];
            adapter = {
                getStreamsInfo: vi.fn(() => streamsInfo),
                getIsDynamic: vi.fn().mockReturnValue(false),
                getRegularPeriods: vi.fn().mockReturnValue([{}]),
                getFragmentDurationForLiveDelayCalculation: vi.fn().mockReturnValue(2),
                updatePeriods: vi.fn(),
                getUTCTimingSources: vi.fn().mockReturnValue([{ scheme: 'manifest' }]),
                getIsContentPending: vi.fn().mockReturnValue(false),
                getHasMediaRepresentations: vi.fn().mockReturnValue(true)
            };
            dvrRange = { start: 0, end: 30 };
            dashMetrics = {
                addDVRInfo: vi.fn(),
                getCurrentDVRInfo: vi.fn(() => ({ range: dvrRange })),
                updateManifestUpdateInfo: vi.fn(),
                addManifestUpdateStreamInfo: vi.fn(),
                addBufferLevel: vi.fn(),
                addDroppedFrames: vi.fn(),
                createPlaylistMetrics: vi.fn(),
                addPlayList: vi.fn(),
                clearAllCurrentMetrics: vi.fn()
            };
            time = 0;
            playbackController = {
                initialize: vi.fn(),
                seek: vi.fn(),
                play: vi.fn(),
                getTime: vi.fn(() => time),
                getTimeToStreamEnd: vi.fn().mockReturnValue(10),
                isSeeking: vi.fn().mockReturnValue(false),
                getBufferLevel: vi.fn().mockReturnValue(0),
                getLiveDelay: vi.fn().mockReturnValue(10),
                getOriginalLiveDelay: vi.fn().mockReturnValue(10),
                computeAndSetLiveDelay: vi.fn(),
                getPlaybackRate: vi.fn().mockReturnValue(1),
                isProgressing: vi.fn().mockResolvedValue(true)
            };
            videoModel = new VideoModelMock();
            vi.spyOn(videoModel, 'getPlaybackQuality').mockReturnValue({ droppedVideoFrames: 3 });
            videoModel.getBufferRange = vi.fn().mockReturnValue(null);
            timelineConverter = {
                initialize: vi.fn(),
                reset: vi.fn(),
                getClientTimeOffset: vi.fn().mockReturnValue(0),
                calcTimeShiftBufferWindow: vi.fn(() => dvrRange),
                calcPresentationTimeFromWallTime: vi.fn((date) => date.getTime() / 1000 - 1000)
            };
            manifest = { url: 'https://cdn.example.com/manifest.mpd' };
            errHandler = new ErrorHandlerMock();
            baseURLController = { initialize: vi.fn(), update: vi.fn(), reset: vi.fn() };
            capabilities = {
                isProtectionCompatible: vi.fn().mockReturnValue(true),
                supportsChangeType: vi.fn().mockReturnValue(true),
                areKeyIdsUsable: vi.fn().mockReturnValue(true),
                areKeyIdsExpired: vi.fn().mockReturnValue(false)
            };
            capabilitiesFilter = { filterUnsupportedFeatures: vi.fn().mockResolvedValue(undefined) };
            contentSteeringController = {
                shouldQueryBeforeStart: vi.fn().mockReturnValue(false),
                loadSteeringData: vi.fn().mockResolvedValue(undefined),
                stopSteeringRequestTimer: vi.fn()
            };
            serviceDescriptionController = {
                applyServiceDescription: vi.fn(),
                calculateProducerReferenceTimeOffsets: vi.fn()
            };
            mediaPlayerModel = { getInitialBufferLevel: vi.fn().mockReturnValue(NaN) };
            uriFragmentModel = new URIFragmentModelMock();
            mediaController = { setTrack: vi.fn() };
            protectionController = {
                setMediaElement: vi.fn(),
                setProtectionData: vi.fn(),
                getProtectionData: vi.fn().mockReturnValue({ 'com.widevine.alpha': {} }),
                updateKeyStatusesMap: vi.fn()
            };
            configure();
        });

        afterEach(() => {
            vi.useRealTimers();
            streamController.reset();
        });

        describe('initialize', () => {
            it('passes the protection data and the media element to the protection controller', () => {
                const onProtectionCreated = onEvent(Events.PROTECTION_CREATED);
                configure({ protectionController });
                const protectionData = { 'com.widevine.alpha': { serverURL: 'https://license.example.com' } };

                streamController.initialize(true, protectionData);

                expect(onProtectionCreated)
                    .toHaveBeenCalledWith(expect.objectContaining({ controller: protectionController }));
                expect(protectionController.setMediaElement).toHaveBeenCalledWith(videoModel.getElement());
                expect(protectionController.setProtectionData).toHaveBeenCalledWith(protectionData);
                expect(streamController.getAutoPlay()).toBe(true);
            });

            it('starts the time sync, the event controller and the manifest updater', () => {
                streamController.initialize(false);

                expect(timeSyncController.initialize).toHaveBeenCalled();
                expect(eventController.start).toHaveBeenCalled();
                expect(manifestUpdater.initialize).toHaveBeenCalled();
                expect(streamController.getAutoPlay()).toBe(false);
            });

            it('setProtectionData and getProtectionData go through the protection controller', () => {
                streamController.initialize(false);
                configure({ protectionController });
                const protectionData = { 'com.microsoft.playready': {} };

                streamController.setProtectionData(protectionData);

                expect(protectionController.setProtectionData).toHaveBeenCalledWith(protectionData);
                expect(streamController.getProtectionData()).toEqual({ 'com.widevine.alpha': {} });
            });

            it('getProtectionData returns null without a protection controller', () => {
                streamController.initialize(false);

                expect(streamController.getProtectionData()).toBeNull();
            });
        });

        describe('after initialize', () => {
            beforeEach(() => {
                streamController.initialize(true);
            });

            describe('starting playback', () => {
                it('creates a Stream per period and activates the first one once the MediaSource is open', async () => {
                    const onSwitchStarted = onEvent(Events.PERIOD_SWITCH_STARTED);
                    const onSwitchCompleted = onEvent(Events.PERIOD_SWITCH_COMPLETED);
                    const onSeekTarget = onEvent(Events.SEEK_TARGET);

                    await start();

                    expect(streamStubs.map((stream) => stream.getId())).toEqual(['p0', 'p1']);
                    expect(streamFor('p0').initialize).toHaveBeenCalled();
                    expect(mediaSourceController.attachMediaSource).toHaveBeenCalledWith(videoModel);
                    expect(mediaSourceController.setDuration).toHaveBeenCalledWith(30);
                    expect(mediaSourceController.setSeekable).toHaveBeenCalledWith(0, 30);
                    expect(streamFor('p0').activate).toHaveBeenCalledWith(mediaSource, new Map(), []);
                    expect(playbackController.seek).toHaveBeenCalledWith(0, false, true);
                    expect(onSeekTarget).toHaveBeenCalledWith(expect.objectContaining({ time: 0 }));
                    expect(streamFor('p0').startScheduleControllers).toHaveBeenCalled();
                    expect(onSwitchStarted).toHaveBeenCalledWith(expect.objectContaining({ fromStreamInfo: null }));
                    expect(onSwitchCompleted).toHaveBeenCalledOnce();
                    expect(streamController.getActiveStream()).toBe(streamFor('p0'));
                    expect(streamController.getIsStreamSwitchInProgress()).toBe(false);
                });

                it('starts in the period that contains the start time provided by the application', async () => {
                    streamController.loadWithManifest({}, 15);

                    await start();

                    expect(streamFor('p1').activate).toHaveBeenCalled();
                    expect(playbackController.seek).toHaveBeenCalledWith(15, false, true);
                });

                it('activates the stream without a MediaSource when there is no video element', async () => {
                    vi.spyOn(videoModel, 'getElement').mockReturnValue(null);

                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                    await flush();

                    expect(mediaSourceController.createMediaSource).not.toHaveBeenCalled();
                    expect(streamFor('p0').activate).toHaveBeenCalledWith(undefined, new Map(), []);
                });

                it('computes the live delay and applies the service description of a dynamic manifest', async () => {
                    adapter.getIsDynamic.mockReturnValue(true);
                    settings.update({ streaming: { applyProducerReferenceTime: true, applyServiceDescription: true } });

                    await start();

                    expect(adapter.getFragmentDurationForLiveDelayCalculation).toHaveBeenCalledWith(streamsInfo[1]);
                    expect(playbackController.computeAndSetLiveDelay)
                        .toHaveBeenCalledWith(2, streamsInfo[0].manifestInfo);
                    expect(serviceDescriptionController.calculateProducerReferenceTimeOffsets)
                        .toHaveBeenCalledWith(streamsInfo);
                    expect(serviceDescriptionController.applyServiceDescription)
                        .toHaveBeenCalledWith(streamsInfo[0].manifestInfo);
                });

                it('starts a dynamic stream at the provided posix time', async () => {
                    adapter.getIsDynamic.mockReturnValue(true);
                    streamController.loadWithManifest({}, 'posix:1012');

                    await start();

                    // calcPresentationTimeFromWallTime maps posix 1012 to presentation time 12
                    expect(playbackController.seek).toHaveBeenCalledWith(12, false, true);
                });

                it('waits for an availability start time in the future', async () => {
                    vi.useFakeTimers();
                    dvrRange = { start: 10, end: 7 };
                    const onAstInFuture = onEvent(Events.AST_IN_FUTURE);

                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                    await vi.advanceTimersByTimeAsync(0);

                    // (10 - 7 + 2 s offset) * 1000
                    expect(onAstInFuture).toHaveBeenCalledWith(expect.objectContaining({ delay: 5000 }));
                    expect(mediaSourceController.createMediaSource).not.toHaveBeenCalled();

                    dvrRange = { start: 10, end: 20 };
                    await vi.advanceTimersByTimeAsync(5000);

                    expect(mediaSourceController.createMediaSource).toHaveBeenCalled();
                });

                it('loads the steering data before the start when required', async () => {
                    settings.update({ streaming: { applyContentSteering: true } });
                    contentSteeringController.shouldQueryBeforeStart.mockReturnValue(true);

                    await start();

                    expect(contentSteeringController.loadSteeringData).toHaveBeenCalled();
                    expect(baseURLController.update).toHaveBeenCalledWith(manifest);
                });

                it('starts anyway when loading the steering data fails', async () => {
                    settings.update({ streaming: { applyContentSteering: true } });
                    contentSteeringController.shouldQueryBeforeStart.mockReturnValue(true);
                    contentSteeringController.loadSteeringData.mockRejectedValue(new Error('steering server down'));

                    await start();

                    expect(streamFor('p0').activate).toHaveBeenCalled();
                });
            });

            describe('with an active stream', () => {
                beforeEach(async () => {
                    await start();
                    playbackController.seek.mockClear();
                });

                describe('manifest update', () => {
                    it('updates the existing streams and removes the ones that are no longer in the MPD', async () => {
                        const onComposed = onEvent(Events.STREAMS_COMPOSED);
                        streamsInfo = [streamsInfo[0], createStreamInfo('p2', 30, 10)];

                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        await flush();

                        expect(streamFor('p0').updateData).toHaveBeenCalledWith(streamsInfo[0]);
                        expect(streamFor('p1').reset).toHaveBeenCalledWith(true);
                        expect(streamController.getStreams().map((stream) => stream.getId())).toEqual(['p0', 'p2']);
                        expect(dashMetrics.updateManifestUpdateInfo).toHaveBeenCalledWith(expect.objectContaining({
                            currentTime: 0,
                            presentationStartTime: 0
                        }));
                        expect(onComposed).toHaveBeenCalledOnce();
                    });

                    it('keeps the streams when the updated MPD has no periods', async () => {
                        streamsInfo = [];

                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        await flush();

                        expect(streamController.getStreams()).toHaveLength(2);
                    });

                    it('updates duration and seekable range once a dynamic stream has become static', async () => {
                        const staticRange = { start: 0, end: 30 };
                        timelineConverter.calcTimeShiftBufferWindow.mockReturnValue(staticRange);
                        eventBus.trigger(MediaPlayerEvents.DYNAMIC_TO_STATIC);
                        mediaSourceController.setDuration.mockClear();
                        dashMetrics.addDVRInfo.mockClear();

                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        await flush();

                        expect(mediaSourceController.setDuration).toHaveBeenCalledWith(30);
                        // The DVR window is recalculated from the final static manifest, per active media type
                        expect(dashMetrics.addDVRInfo.mock.calls).toEqual([
                            ['video', 0, streamsInfo[0].manifestInfo, staticRange],
                            ['audio', 0, streamsInfo[0].manifestInfo, staticRange]
                        ]);
                        expect(mediaSourceController.clearSeekableRange).toHaveBeenCalled();
                    });

                    it('keeps duration and seekable range when the final static manifest is ignored', async () => {
                        settings.update({ streaming: { ignoreFinalStaticManifestOnDynamicToStaticTransition: true } });
                        eventBus.trigger(MediaPlayerEvents.DYNAMIC_TO_STATIC);
                        dashMetrics.addDVRInfo.mockClear();

                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        await flush();

                        expect(mediaSourceController.clearSeekableRange).not.toHaveBeenCalled();
                        expect(dashMetrics.addDVRInfo).not.toHaveBeenCalled();
                    });
                });

                describe('seeking', () => {
                    it('prepares the processors of the active stream for a seek inside the period', () => {
                        eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 5 });

                        streamFor('p0').getStreamProcessors().forEach((processor) => {
                            expect(processor.prepareInnerPeriodPlaybackSeeking).toHaveBeenCalledWith(
                                expect.objectContaining({ seekTime: 5 })
                            );
                        });
                        expect(dashMetrics.createPlaylistMetrics).toHaveBeenCalledWith(0, PlayList.SEEK_START_REASON);
                    });

                    it('switches to the period of the seek target for a seek into another period', async () => {
                        settings.update({ streaming: { buffer: { reuseExistingSourceBuffers: false } } });

                        eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 15 });
                        await flush();

                        streamFor('p0').getStreamProcessors().forEach((processor) => {
                            expect(processor.prepareOuterPeriodPlaybackSeeking).toHaveBeenCalled();
                        });
                        expect(streamFor('p0').deactivate).toHaveBeenCalledWith(false);
                        expect(mediaSourceController.detachMediaSource).toHaveBeenCalledWith(videoModel);

                        await openMediaSource();

                        expect(streamFor('p1').activate).toHaveBeenCalled();
                        expect(playbackController.seek).toHaveBeenCalledWith(15, false, true);
                        expect(streamController.getActiveStream()).toBe(streamFor('p1'));
                    });

                    it('keeps the SourceBuffers for a seek into another period when they can be reused', async () => {
                        eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 15 });
                        await flush();

                        expect(streamFor('p0').deactivate).toHaveBeenCalledWith(true);
                        expect(mediaSourceController.detachMediaSource).not.toHaveBeenCalled();
                        const [, sinks, representations] = streamFor('p1').activate.mock.calls[0];
                        expect([...sinks.keys()]).toEqual(['video', 'audio']);
                        expect(representations.map((rep) => rep.id)).toEqual(['p0-video-rep', 'p0-audio-rep']);
                    });

                    it('clamps a seek beyond the end of the content to the last period', async () => {
                        const seekEvent = { seekTime: 100 };

                        eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, seekEvent);
                        await flush();

                        expect(seekEvent.seekTime).toBe(30 - settings.get().streaming.seekDurationBackoff);
                        expect(streamFor('p1').activate).toHaveBeenCalled();
                    });
                });

                describe('end of a period', () => {
                    it('signals the end of the stream when the last period is buffered', () => {
                        eventBus.trigger(Events.STREAM_BUFFERING_COMPLETED, { streamInfo: streamsInfo[1] });

                        expect(mediaSourceController.signalEndOfStream).toHaveBeenCalledWith(mediaSource);
                    });

                    it('preloads the next period once the active one is buffered', async () => {
                        streamFor('p0').getHasFinishedBuffering.mockReturnValue(true);

                        eventBus.trigger(Events.STREAM_BUFFERING_COMPLETED, { streamInfo: streamsInfo[0] });
                        await flush();

                        const [source, sinks] = streamFor('p1').startPreloading.mock.calls[0];
                        expect(source).toBe(mediaSource);
                        expect([...sinks.keys()]).toEqual(['video', 'audio']);
                    });

                    it('preloads a later period only once its predecessor is buffered', async () => {
                        streamsInfo = [streamsInfo[0], createStreamInfo('p1', 10, 20), createStreamInfo('p2', 30, 10)];
                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        await flush();
                        streamFor('p0').getHasFinishedBuffering.mockReturnValue(true);

                        eventBus.trigger(Events.STREAM_BUFFERING_COMPLETED, { streamInfo: streamsInfo[0] });
                        await flush();

                        expect(streamFor('p1').startPreloading).toHaveBeenCalled();
                        expect(streamFor('p2').startPreloading).not.toHaveBeenCalled();
                    });

                    it('asks the active stream to check its buffering state while it is not finished', () => {
                        eventBus.trigger(Events.STREAM_BUFFERING_COMPLETED, { streamInfo: streamsInfo[0] });

                        expect(streamFor('p0').checkAndHandleCompletedBuffering).toHaveBeenCalled();
                        expect(streamFor('p1').startPreloading).not.toHaveBeenCalled();
                    });

                    it('does not preload when the SourceBuffers can not be kept', () => {
                        capabilities.supportsChangeType.mockReturnValue(false);
                        streamFor('p0').getHasFinishedBuffering.mockReturnValue(true);

                        eventBus.trigger(Events.STREAM_BUFFERING_COMPLETED, { streamInfo: streamsInfo[0] });

                        expect(streamFor('p1').startPreloading).not.toHaveBeenCalled();
                    });

                    it('stops the preloading on a seek inside the active period', async () => {
                        streamFor('p0').getHasFinishedBuffering.mockReturnValue(true);
                        eventBus.trigger(Events.STREAM_BUFFERING_COMPLETED, { streamInfo: streamsInfo[0] });
                        await flush();

                        eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 5 });

                        expect(streamFor('p1').deactivate).toHaveBeenCalledWith(true);
                    });

                    it('switches to the next period when playback of the active one has ended', async () => {
                        eventBus.trigger(Events.PLAYBACK_ENDED, { isLast: false });
                        await flush();

                        expect(streamFor('p0').setIsEndedEventSignaled).toHaveBeenCalledWith(true);
                        expect(streamFor('p1').activate).toHaveBeenCalled();
                        expect(streamFor('p1').activate.mock.calls[0][2]).toHaveLength(2);
                    });

                    it('stops the content steering at the end of the last period', async () => {
                        eventBus.trigger(Events.PLAYBACK_ENDED, { isLast: false });
                        await flush();

                        eventBus.trigger(Events.PLAYBACK_ENDED, { isLast: true });

                        expect(streamFor('p1').setIsEndedEventSignaled).toHaveBeenLastCalledWith(false);
                        expect(contentSteeringController.stopSteeringRequestTimer).toHaveBeenCalled();
                        expect(dashMetrics.addPlayList).toHaveBeenCalled();
                    });

                    it('triggers PLAYBACK_ENDED when the playback reached the end of the period', async () => {
                        vi.useFakeTimers();
                        streamController.reset();
                        configure();
                        streamController.initialize(true);
                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        await vi.advanceTimersByTimeAsync(0);
                        mediaSource.listeners.sourceopen();
                        await vi.advanceTimersByTimeAsync(0);
                        const onEnded = onEvent(Events.PLAYBACK_ENDED);
                        playbackController.getTimeToStreamEnd.mockReturnValue(0);

                        await vi.advanceTimersByTimeAsync(200);

                        expect(onEnded).toHaveBeenCalledWith(expect.objectContaining({ isLast: false }));
                    });
                });

                describe('playback events', () => {
                    it('starts playback once the initial buffer level is reached', () => {
                        mediaPlayerModel.getInitialBufferLevel.mockReturnValue(4);
                        playbackController.getBufferLevel.mockReturnValue(2);
                        eventBus.trigger(MediaPlayerEvents.BUFFER_LEVEL_UPDATED, { mediaType: 'video', bufferLevel: 2 });
                        expect(playbackController.play).not.toHaveBeenCalled();

                        playbackController.getBufferLevel.mockReturnValue(5);
                        eventBus.trigger(MediaPlayerEvents.BUFFER_LEVEL_UPDATED, { mediaType: 'video', bufferLevel: 5 });

                        expect(playbackController.play).toHaveBeenCalledOnce();
                        expect(playbackController.getBufferLevel).toHaveBeenCalledWith(['text']);
                        expect(dashMetrics.addBufferLevel).toHaveBeenCalledWith('video', expect.any(Date), 5000);
                        expect(streamController.getInitialPlayback()).toBe(false);
                    });

                    it('starts a live stream when the initial buffer level exceeds the live delay', () => {
                        adapter.getIsDynamic.mockReturnValue(true);
                        mediaPlayerModel.getInitialBufferLevel.mockReturnValue(20);

                        eventBus.trigger(MediaPlayerEvents.BUFFER_LEVEL_UPDATED, {});

                        expect(playbackController.play).toHaveBeenCalledOnce();
                    });

                    it('records a resume after pause and loads the steering data after the initial start', () => {
                        settings.update({ streaming: { applyContentSteering: true } });
                        eventBus.trigger(MediaPlayerEvents.PLAYBACK_STARTED);
                        expect(contentSteeringController.loadSteeringData).toHaveBeenCalledOnce();

                        eventBus.trigger(MediaPlayerEvents.PLAYBACK_PAUSED, { ended: false });
                        eventBus.trigger(MediaPlayerEvents.PLAYBACK_STARTED);

                        expect(dashMetrics.addPlayList).toHaveBeenCalled();
                        expect(dashMetrics.createPlaylistMetrics)
                            .toHaveBeenCalledWith(0, PlayList.RESUME_FROM_PAUSE_START_REASON);
                        expect(contentSteeringController.loadSteeringData).toHaveBeenCalledOnce();
                    });

                    it('does not record a resume when playback was paused before it started for the first time', () => {
                        eventBus.trigger(MediaPlayerEvents.PLAYBACK_PAUSED, { ended: false });

                        eventBus.trigger(MediaPlayerEvents.PLAYBACK_STARTED);

                        expect(dashMetrics.createPlaylistMetrics)
                            .not.toHaveBeenCalledWith(expect.anything(), PlayList.RESUME_FROM_PAUSE_START_REASON);
                    });

                    it('adds the dropped frames on a time update', () => {
                        eventBus.trigger(MediaPlayerEvents.PLAYBACK_TIME_UPDATED);

                        expect(dashMetrics.addDroppedFrames).toHaveBeenCalledWith({ droppedVideoFrames: 3 });
                    });

                    it('recomputes the live delay when a live delay setting changes', () => {
                        adapter.getIsDynamic.mockReturnValue(true);

                        eventBus.trigger(Events.SETTING_UPDATED_LIVE_DELAY);

                        expect(playbackController.computeAndSetLiveDelay)
                            .toHaveBeenCalledWith(2, streamsInfo[0].manifestInfo);
                    });

                    it('passes a quality change to its stream', () => {
                        const e = { streamInfo: streamsInfo[0], mediaType: 'video' };

                        eventBus.trigger(MediaPlayerEvents.QUALITY_CHANGE_REQUESTED, e);

                        expect(streamFor('p0').prepareQualityChange)
                            .toHaveBeenCalledWith(expect.objectContaining({ mediaType: 'video' }));
                    });

                    it('sets the duration from a manifest validity change', () => {
                        eventBus.trigger(MediaPlayerEvents.MANIFEST_VALIDITY_CHANGED, { newDuration: 45 });

                        expect(mediaSourceController.setDuration).toHaveBeenLastCalledWith(45);
                    });

                    it('sets the seekable range from the DVR info of the main media type', () => {
                        mediaSourceController.setSeekable.mockClear();

                        eventBus.trigger(MediaPlayerEvents.METRIC_ADDED, {
                            metric: MetricsConstants.DVR_INFO,
                            mediaType: 'audio',
                            value: { range: { start: 3, end: 33 } }
                        });

                        expect(mediaSourceController.setSeekable).toHaveBeenCalledWith(3, 33);
                    });

                    it('reinitializes the base URLs after a steering manifest update', () => {
                        eventBus.trigger(MediaPlayerEvents.CONTENT_STEERING_REQUEST_COMPLETED);

                        expect(baseURLController.initialize).toHaveBeenCalledWith(manifest);
                    });
                });

                describe('track change', () => {
                    function changeTrack(overrides = {}) {
                        const e = {
                            newMediaInfo: { streamInfo: { id: 'p0' }, codec: 'audio/mp4;codecs="ec-3"' },
                            oldMediaInfo: { codec: 'audio/mp4;codecs="mp4a.40.2"' },
                            ...overrides
                        };
                        eventBus.trigger(Events.CURRENT_TRACK_CHANGED, e);
                        return e;
                    }

                    it('passes a track change in the active stream to the stream', () => {
                        changeTrack();

                        expect(streamFor('p0').prepareTrackChange).toHaveBeenCalled();
                    });

                    it('ignores a track change in another stream', () => {
                        changeTrack({ newMediaInfo: { streamInfo: { id: 'p1' } } });

                        expect(streamFor('p0').prepareTrackChange).not.toHaveBeenCalled();
                    });

                    it('recreates the MediaSource for a codec change when resetSourceBuffersForTrackSwitch is enabled', () => {
                        settings.update({ streaming: { buffer: { resetSourceBuffersForTrackSwitch: true } } });
                        time = 7;

                        changeTrack();

                        expect(streamFor('p0').deactivate).toHaveBeenCalledWith(false);
                        expect(mediaSourceController.detachMediaSource).toHaveBeenCalledWith(videoModel);
                        expect(streamFor('p0').prepareTrackChange).not.toHaveBeenCalled();
                    });
                });

                describe('key status changes', () => {
                    function changeKeyStatuses() {
                        eventBus.trigger(Events.INTERNAL_KEY_STATUSES_CHANGED, { status: 'changed' });
                    }

                    beforeEach(() => {
                        configure({ protectionController });
                    });

                    it('switches to a track with usable keys and seeks slightly ahead once a segment is loaded', () => {
                        const videoProcessor = streamFor('p0').getStreamProcessors()[0];
                        const usable = { id: 'usable', type: 'video' };
                        videoProcessor.getAllMediaInfos.mockReturnValue([videoProcessor.getMediaInfo(), usable]);
                        capabilities.areKeyIdsUsable.mockImplementation((mediaInfo) => mediaInfo.type !== 'video' || mediaInfo === usable);

                        changeKeyStatuses();

                        expect(protectionController.updateKeyStatusesMap).toHaveBeenCalled();
                        expect(mediaController.setTrack).toHaveBeenCalledWith(usable, { replaceBuffer: true });
                        expect(playbackController.seek).not.toHaveBeenCalled();

                        eventBus.trigger(MediaPlayerEvents.FRAGMENT_LOADING_COMPLETED);

                        expect(playbackController.seek).toHaveBeenCalledWith(0.01, false, false);
                    });

                    it('seeks slightly ahead when playback does not progress after the switch', async () => {
                        time = 20;
                        playbackController.isProgressing.mockResolvedValue(false);
                        capabilities.areKeyIdsUsable.mockReturnValue(false);

                        changeKeyStatuses();
                        await flush();

                        expect(playbackController.seek).toHaveBeenCalledWith(20.01, false, false);
                    });

                    it('reports an error when no track has usable keys', () => {
                        capabilities.areKeyIdsUsable.mockReturnValue(false);

                        changeKeyStatuses();

                        expect(errHandler.errorCode).toBe(Errors.NO_SUPPORTED_KEY_IDS);
                    });

                    it('reports a protection error for expired keys', () => {
                        capabilities.areKeyIdsExpired.mockReturnValue(true);

                        changeKeyStatuses();

                        expect(streamFor('p0').triggerProtectionError).toHaveBeenCalledWith({
                            error: expect.objectContaining({
                                code: ProtectionErrors.KEY_STATUS_CHANGED_EXPIRED_ERROR_CODE
                            })
                        });
                    });
                });

                it('recreates the MediaSource and continues at the current time for a recoverable MEDIA_ERR_DECODE', async () => {
                    time = 6;

                    eventBus.trigger(MediaPlayerEvents.PLAYBACK_ERROR, { error: { code: 3 } });

                    expect(errHandler.errorCode).toBeUndefined();
                    expect(streamFor('p0').deactivate).toHaveBeenCalledWith(false);
                    expect(mediaSourceController.detachMediaSource).toHaveBeenCalledWith(videoModel);

                    await openMediaSource();

                    expect(playbackController.seek).toHaveBeenCalledWith(6, false, true);
                });

                it('adds the message and the extended code to a playback error', () => {
                    eventBus.trigger(MediaPlayerEvents.PLAYBACK_ERROR, {
                        error: { code: 4, message: 'unsupported', msExtendedCode: -1072875851 }
                    });

                    expect(errHandler.errorValue).toBe('MEDIA_ERR_SRC_NOT_SUPPORTED (unsupported) (0xC00D36B5)');
                    expect(streamController.getHasMediaOrInitialisationError()).toBe(false);
                });

                it('switchToVideoElement attaches a MediaSource and hands it to the active stream', async () => {
                    streamController.switchToVideoElement(4);
                    await openMediaSource();

                    expect(playbackController.seek).toHaveBeenCalledWith(4, true, true);
                    expect(streamFor('p0').setMediaSource).toHaveBeenCalledWith(mediaSource);
                    expect(streamFor('p0').initializeForTextWithMediaSource).toHaveBeenCalledWith(mediaSource);
                });

                it('returns the time relative to the start of a period', () => {
                    expect(streamController.getTimeRelativeToStreamId(14, 'p1')).toBe(4);
                    expect(streamController.getTimeRelativeToStreamId(14, 'unknown')).toBeNull();
                });

                it('reset detaches the MediaSource and resets the streams', () => {
                    const onTeardown = onEvent(Events.STREAM_TEARDOWN_COMPLETE);

                    streamController.reset();
                    configure();

                    expect(mediaSourceController.detachMediaSource).toHaveBeenCalledWith(videoModel);
                    expect(streamFor('p0').reset).toHaveBeenCalledWith(false);
                    expect(dashMetrics.addPlayList).toHaveBeenCalled();
                    expect(onTeardown).toHaveBeenCalledOnce();
                    expect(streamController.getStreams()).toEqual([]);
                });
            });

            describe('MANIFEST_UPDATED', () => {
                it('updates the periods, filters unsupported features and starts the time sync', async () => {
                    const updated = { url: 'https://cdn.example.com/manifest.mpd' };

                    eventBus.trigger(Events.MANIFEST_UPDATED, { manifest: updated });
                    await flush();

                    expect(adapter.updatePeriods).toHaveBeenCalledWith(updated);
                    expect(capabilitiesFilter.filterUnsupportedFeatures).toHaveBeenCalledWith(updated);
                    expect(baseURLController.initialize).toHaveBeenCalledWith(updated);
                    expect(timeSyncController.attemptSync).toHaveBeenCalledWith([{ scheme: 'manifest' }], false);
                    expect(extUrlQueryInfoController.createFinalQueryStrings).toHaveBeenCalledWith(updated);
                });

                it('adds the custom UTC timing sources for a dynamic manifest', async () => {
                    adapter.getIsDynamic.mockReturnValue(true);

                    eventBus.trigger(Events.MANIFEST_UPDATED, { manifest: {} });
                    await flush();

                    expect(timeSyncController.attemptSync).toHaveBeenCalledWith(
                        [{ scheme: 'manifest' }, { scheme: 'custom' }], true
                    );
                });

                it('reports a conformance violation for a dynamic manifest without UTCTiming', async () => {
                    adapter.getIsDynamic.mockReturnValue(true);
                    adapter.getUTCTimingSources.mockReturnValue([]);
                    const onViolation = onEvent(MediaPlayerEvents.CONFORMANCE_VIOLATION);

                    eventBus.trigger(Events.MANIFEST_UPDATED, { manifest: {} });
                    await flush();

                    expect(onViolation).toHaveBeenCalledWith(expect.objectContaining({
                        event: ConformanceViolationConstants.EVENTS.NO_UTC_TIMING_ELEMENT
                    }));
                });
            });
        });
    });
});
