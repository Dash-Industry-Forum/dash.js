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
});
