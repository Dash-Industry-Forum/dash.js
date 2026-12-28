import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import Stream from '../../../../src/streaming/Stream.js';
import Events from '../../../../src/core/events/Events.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import EventBus from '../../../../src/core/EventBus.js';
import DashJSError from '../../../../src/streaming/vo/DashJSError.js';
import ProtectionErrors from '../../../../src/streaming/protection/errors/ProtectionErrors.js';
import Errors from '../../../../src/core/errors/Errors.js';
import Settings from '../../../../src/core/Settings.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import ManifestModelMock from '../../mocks/ManifestModelMock.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import AbrControllerMock from '../../mocks/AbrControllerMock.js';
import ManifestUpdaterMock from '../../mocks/ManifestUpdaterMock.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import CapabilitiesMock from '../../mocks/CapabilitiesMock.js';
import MediaControllerMock from '../../mocks/MediaControllerMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import TextControllerMock from '../../mocks/TextControllerMock.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';
import ObjectsHelper from '../../helpers/ObjectsHelper.js';
import MediaSourceMock from '../../mocks/MediaSourceMock.js';
import VoHelper from '../../helpers/VOHelper.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';

Events.extend(ProtectionEvents);

describe('Stream', () => {
    let context;
    let eventBus;
    let errHandlerMock;
    let stream;

    function createUnderTest(overrides = {}) {
        return Stream(context).create({
            streamInfo: {
                id: 'id',
                index: 'index',
                manifestInfo: {
                    isDynamic: false
                }
            },
            errHandler: errHandlerMock,
            manifestModel: new ManifestModelMock(),
            adapter: new AdapterMock(),
            abrController: new AbrControllerMock(),
            manifestUpdater: new ManifestUpdaterMock(),
            playbackController: new PlaybackControllerMock(),
            capabilities: new CapabilitiesMock(),
            mediaController: new MediaControllerMock(),
            timelineConverter: new ObjectsHelper().getDummyTimelineConverter(),
            dashMetrics: new DashMetricsMock(),
            textController: new TextControllerMock(),
            protectionController: {
                clearMediaInfoArray: vi.fn(),
                initializeForMedia: vi.fn(),
                handleKeySystemFromManifest: vi.fn()
            },
            videoModel: new VideoModelMock(),
            settings: Settings(context).getInstance(),
            ...overrides
        });
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        errHandlerMock = new ErrorHandlerMock();
        stream = createUnderTest();
    });

    afterEach(() => {
        stream.reset();
        vi.useRealTimers();
    });

    describe('getIsActive', () => {
        it('returns false when the stream has not been activated', () => {
            expect(stream.getIsActive()).toBe(false);
        });
    });

    describe('getStreamProcessors', () => {
        it('returns an empty array when no stream processor has been created', () => {
            expect(stream.getStreamProcessors()).toEqual([]);
        });
    });

    describe('setMediaSource', () => {
        it('reports MANIFEST_ERROR_ID_NOSTREAMS_CODE when there is no stream processor', async () => {
            await stream.setMediaSource();

            expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_NOSTREAMS_CODE);
        });
    });

    describe('after reset', () => {
        beforeEach(() => {
            stream.reset();
        });

        it('getId returns null', () => {
            expect(stream.getId()).toBeNull();
        });

        it('getStartTime returns NaN', () => {
            expect(stream.getStartTime()).toBeNaN();
        });

        it('getDuration returns NaN', () => {
            expect(stream.getDuration()).toBeNaN();
        });
    });

    describe('protection errors', () => {
        [
            {
                event: 'LICENSE_REQUEST_COMPLETE',
                code: ProtectionErrors.MEDIA_KEY_MESSAGE_NO_LICENSE_SERVER_URL_ERROR_CODE,
                message: ProtectionErrors.MEDIA_KEY_MESSAGE_NO_LICENSE_SERVER_URL_ERROR_MESSAGE
            },
            {
                event: 'LICENSE_REQUEST_COMPLETE',
                code: ProtectionErrors.MEDIA_KEY_MESSAGE_LICENSER_ERROR_CODE,
                message: ProtectionErrors.MEDIA_KEY_MESSAGE_LICENSER_ERROR_MESSAGE
            },
            {
                event: 'KEY_SYSTEM_SELECTED',
                code: ProtectionErrors.KEY_SYSTEM_ACCESS_DENIED_ERROR_CODE,
                message: ProtectionErrors.KEY_SYSTEM_ACCESS_DENIED_ERROR_MESSAGE
            },
            {
                event: 'KEY_SESSION_CREATED',
                code: ProtectionErrors.KEY_SESSION_CREATED_ERROR_CODE,
                message: ProtectionErrors.KEY_SESSION_CREATED_ERROR_MESSAGE
            }
        ].forEach(({ event, code, message }) => {
            it(`reports error ${code} from ${event} to the error handler`, () => {
                stream.initialize();

                eventBus.trigger(Events[event], { data: null, error: new DashJSError(code, message) });

                expect(errHandlerMock.errorCode).toBe(code);
                expect(errHandlerMock.errorValue).toBe(message);
            });
        });
    });

    describe('startPreloading', () => {
        let adapter;
        let mediaController;
        let textController;
        let abrController;

        beforeEach(() => {
            adapter = new AdapterMock();
            abrController = new AbrControllerMock();
            mediaController = new MediaControllerMock();
            textController = new TextControllerMock();
            stream = createUnderTest({ adapter, mediaController, textController, abrController });
            stream.initialize();
        });

        it('marks the stream as preloaded when the media initialization completes', async () => {
            vi.spyOn(adapter, 'getAllMediaInfoForType').mockReturnValue([]);
            expect(stream.getPreloaded()).toBe(false);

            await stream.startPreloading();

            expect(stream.getPreloaded()).toBe(true);
        });

        it('creates a stream processor and a SourceBuffer per media type when preloading into a MediaSource', async () => {
            const voHelper = new VoHelper();
            const representations = {
                video: voHelper.createRepresentation('video', 0),
                audio: voHelper.createRepresentation('audio', 1)
            };
            const getMediaInfo = (type) => representations[type] ? representations[type].mediaInfo : undefined;
            vi.spyOn(adapter, 'getAllMediaInfoForType').mockImplementation((info, type) => {
                return representations[type] ? [getMediaInfo(type)] : [];
            });
            vi.spyOn(adapter, 'getVoRepresentations').mockImplementation((mediaInfo) => [representations[mediaInfo.type]]);
            vi.spyOn(mediaController, 'getCurrentTrackFor').mockImplementation(getMediaInfo);
            Object.assign(abrController, {
                getOptimalRepresentationForBitrate: (mediaInfo) => representations[mediaInfo.type],
                getPossibleVoRepresentations: (mediaInfo) => [representations[mediaInfo.type]]
            });
            const createTracks = vi.spyOn(textController, 'createTracks');
            const mediaSource = new MediaSourceMock();
            // Preloading starts the schedule timers; keep them from loading segments over the network.
            // afterEach resets the stream, which stops the timers, before the real timers are back.
            vi.useFakeTimers();

            await stream.startPreloading(mediaSource);

            expect(stream.getPreloaded()).toBe(true);
            expect(stream.getStreamProcessors().map((streamProcessor) => streamProcessor.getType()))
                .toEqual(['video', 'audio']);
            expect(mediaSource.buffers).toHaveLength(2);
            expect(stream.getHasVideoTrack()).toBe(true);
            expect(stream.getHasAudioTrack()).toBe(true);
            expect(createTracks).toHaveBeenCalledWith(expect.objectContaining({ id: 'id' }));
        });

        it('rejects when the stream is already preloaded', async () => {
            vi.spyOn(adapter, 'getAllMediaInfoForType').mockReturnValue([]);
            await stream.startPreloading();

            await expect(stream.startPreloading()).rejects.toBeUndefined();
        });

        it('resets the preloaded flag when the media initialization fails', async () => {
            vi.spyOn(adapter, 'getAllMediaInfoForType').mockImplementation(() => {
                throw new Error('no media');
            });

            await expect(stream.startPreloading()).rejects.toBeUndefined();

            expect(stream.getPreloaded()).toBe(false);
        });
    });

    describe('getThumbnailController', () => {
        it('returns undefined before the media has been initialized', () => {
            stream.initialize();

            expect(stream.getThumbnailController()).toBeUndefined();
        });
    });
    describe('with stubbed stream processors', () => {
        const STREAM_INFO = { id: 'stream-1', index: 0, start: 10, duration: 50, manifestInfo: { isDynamic: false } };

        let processors;
        let thumbnailController;
        let mediaInfos;
        let adapter;
        let abrController;
        let mediaController;
        let textController;
        let videoModel;
        let eventController;
        let manifestUpdater;
        let manifest;
        let protectionController;
        let capabilities;
        let playbackController;

        // One stub per StreamProcessor that Stream creates, see processorFor()
        function createProcessorStub(processorConfig) {
            let mediaInfo = null;
            let mediaInfoArray = [];
            const scheduleController = { startScheduleTimer: vi.fn() };
            const fragmentModel = { abortRequests: vi.fn(), resetInitialSettings: vi.fn() };
            return {
                config: processorConfig,
                getType: () => processorConfig.type,
                initialize: vi.fn(),
                setMediaInfoArray: vi.fn((value) => {
                    mediaInfoArray = value;
                }),
                getAllMediaInfos: () => mediaInfoArray,
                selectMediaInfo: vi.fn((input) => {
                    mediaInfo = input.newMediaInfo;
                    return Promise.resolve();
                }),
                getMediaInfo: () => mediaInfo,
                setEnhancementStreamProcessor: vi.fn(),
                getRepresentation: vi.fn(() => ({ id: `${processorConfig.type}-rep`, mediaInfo })),
                createBufferSinks: vi.fn(() => Promise.resolve({ getType: () => processorConfig.type })),
                setExplicitBufferingTime: vi.fn(),
                getScheduleController: () => scheduleController,
                getFragmentModel: () => fragmentModel,
                reset: vi.fn(),
                setMediaSource: vi.fn().mockResolvedValue(undefined),
                dischargePreBuffer: vi.fn(),
                isBufferingCompleted: vi.fn().mockReturnValue(false),
                getBuffer: vi.fn().mockReturnValue(null),
                getBufferingTime: vi.fn().mockReturnValue(NaN),
                clearScheduleTimer: vi.fn(),
                setTrackSwitchInProgress: vi.fn(),
                prepareTrackSwitch: vi.fn().mockResolvedValue(undefined),
                prepareQualityChange: vi.fn(),
                updateStreamInfo: vi.fn().mockResolvedValue(undefined),
                checkAndHandleCompletedBuffering: vi.fn()
            };
        }

        function processorFor(type) {
            return processors.find((processor) => processor.getType() === type);
        }

        function createWithStubs(overrides = {}) {
            return createUnderTest({
                streamInfo: { ...STREAM_INFO },
                adapter,
                abrController,
                mediaController,
                textController,
                videoModel,
                eventController,
                manifestUpdater,
                manifestModel: { getValue: () => manifest },
                protectionController,
                capabilities,
                playbackController,
                ...overrides
            });
        }

        function onEvent(event) {
            const listener = vi.fn();
            eventBus.on(event, listener);
            return listener;
        }

        function flush() {
            return new Promise((resolve) => setTimeout(resolve, 0));
        }

        beforeEach(() => {
            processors = [];
            thumbnailController = {
                initialize: vi.fn(),
                reset: vi.fn(),
                getPossibleVoRepresentations: vi.fn().mockReturnValue([{ id: 'thumbs' }])
            };
            FactoryMaker.extend('StreamProcessor', (processorConfig) => {
                const processor = createProcessorStub(processorConfig);
                processors.push(processor);
                return processor;
            }, false, context);
            FactoryMaker.extend('ThumbnailController', () => thumbnailController, false, context);

            mediaInfos = {
                video: [{ id: 'v1', type: 'video', isFragmented: true }],
                audio: [{ id: 'a1', type: 'audio', lang: 'eng', isFragmented: true }, { id: 'a2', type: 'audio', lang: 'deu', isFragmented: true }],
                text: [{ id: 't1', type: 'text', isFragmented: true, index: 0, lang: 'eng' }],
                image: []
            };
            adapter = new AdapterMock();
            vi.spyOn(adapter, 'getAllMediaInfoForType').mockImplementation((info, type) => mediaInfos[type] || []);
            adapter.areMediaInfosEqual = (a, b) => !!a && !!b && a.id === b.id;
            adapter.getEventsFor = vi.fn().mockReturnValue([]);
            abrController = new AbrControllerMock();
            mediaController = new MediaControllerMock();
            vi.spyOn(mediaController, 'getCurrentTrackFor').mockImplementation((type) => (mediaInfos[type] || [])[0]);
            textController = new TextControllerMock();
            vi.spyOn(textController, 'createTracks');
            videoModel = new VideoModelMock();
            eventController = { addInlineEvents: vi.fn(), addInbandEvents: vi.fn() };
            manifestUpdater = { getIsUpdating: vi.fn().mockReturnValue(false), refreshManifest: vi.fn() };
            manifest = {};
            protectionController = {
                clearMediaInfoArray: vi.fn(),
                initializeForMedia: vi.fn(),
                handleKeySystemFromManifest: vi.fn()
            };
            capabilities = new CapabilitiesMock();
            playbackController = new PlaybackControllerMock();
            stream.reset();
            stream = createWithStubs();
            stream.initialize();
        });

        describe('activate', () => {
            it('creates a stream processor per media type with the initial track and activates the stream', async () => {
                const onActivated = onEvent(Events.STREAM_ACTIVATED);

                await stream.activate(new MediaSourceMock(), new Map());

                expect(processors.map((processor) => processor.getType())).toEqual(['video', 'audio', 'text']);
                expect(processorFor('audio').setMediaInfoArray).toHaveBeenCalledWith(mediaInfos.audio);
                expect(processorFor('audio').getMediaInfo()).toBe(mediaInfos.audio[0]);
                expect(processorFor('video').createBufferSinks).toHaveBeenCalled();
                expect(textController.createTracks).toHaveBeenCalledWith(expect.objectContaining({ id: 'stream-1' }));
                expect(stream.getIsActive()).toBe(true);
                expect(onActivated).toHaveBeenCalledOnce();
            });

            it('initializes protection for the audio, video and fragmented text media', async () => {
                await stream.activate(new MediaSourceMock(), new Map());

                expect(protectionController.clearMediaInfoArray).toHaveBeenCalled();
                expect(protectionController.initializeForMedia.mock.calls.map(([info]) => info.id)).toEqual(['v1', 'a1', 't1']);
                expect(protectionController.handleKeySystemFromManifest).toHaveBeenCalled();
            });

            it('does not initialize protection for non-fragmented text', async () => {
                mediaInfos.text = [{ id: 't1', type: 'text', isFragmented: false }];

                await stream.activate(new MediaSourceMock(), new Map());

                expect(protectionController.initializeForMedia.mock.calls.map(([info]) => info.id)).toEqual(['v1', 'a1']);
            });

            it('triggers STREAM_INITIALIZED once the video element has loaded the metadata', async () => {
                const onInitialized = onEvent(Events.STREAM_INITIALIZED);
                await stream.activate(new MediaSourceMock(), new Map());
                expect(onInitialized).not.toHaveBeenCalled();

                videoModel.fireEvent('loadedmetadata');

                expect(onInitialized).toHaveBeenCalledOnce();
            });

            it('triggers STREAM_INITIALIZED for every stream that waits for the same video element', async () => {
                const onInitialized = onEvent(Events.STREAM_INITIALIZED);
                const nextStream = createWithStubs({ streamInfo: { ...STREAM_INFO, id: 'stream-2', start: 60 } });
                nextStream.initialize();
                await stream.activate(new MediaSourceMock(), new Map());
                await nextStream.startPreloading(new MediaSourceMock(), new Map());

                videoModel.fireEvent('loadedmetadata');

                expect(onInitialized.mock.calls.map(([e]) => e.streamInfo.id)).toEqual(['stream-1', 'stream-2']);
                nextStream.reset();
            });

            it('continues with the representations of the previous period and starts scheduling', async () => {
                const previous = [{ id: 'prev-video', mediaInfo: { type: 'video' } }];

                await stream.activate(new MediaSourceMock(), new Map(), previous);

                expect(processorFor('video').selectMediaInfo).toHaveBeenCalledWith(expect.objectContaining({
                    previouslySelectedRepresentation: previous[0]
                }));
                expect(processorFor('video').createBufferSinks).toHaveBeenCalledWith(new Map(), previous[0]);
                processors.forEach((processor) => {
                    expect(processor.getScheduleController().startScheduleTimer).toHaveBeenCalled();
                });
            });

            it('does not become active when it is deactivated before its initialization has settled', async () => {
                const onActivated = onEvent(Events.STREAM_ACTIVATED);
                const pendingActivation = stream.activate(new MediaSourceMock(), new Map());

                stream.deactivate(false);

                await expect(pendingActivation).resolves.toEqual({ cancelled: true });
                expect(stream.getIsActive()).toBe(false);
                expect(onActivated).not.toHaveBeenCalled();
                expect(textController.createTracks).not.toHaveBeenCalled();
                expect(errHandlerMock.errorCode).toBeUndefined();
            });

            it('initializes again when it is activated after a cancelled activation', async () => {
                const pendingActivation = stream.activate(new MediaSourceMock(), new Map());
                stream.deactivate(false);
                await pendingActivation;
                const created = processors.length;

                await stream.activate(new MediaSourceMock(), new Map());

                expect(processors).toHaveLength(created + 3);
                expect(stream.getIsActive()).toBe(true);
            });

            it('does not count as preloaded when it is deactivated before its preloading has settled', async () => {
                const pendingPreload = stream.startPreloading(new MediaSourceMock(), new Map());

                stream.deactivate(true);

                await expect(pendingPreload).resolves.toEqual({ cancelled: true });
                expect(stream.getPreloaded()).toBe(false);
            });

            it('reports a cancelled preloading when it is deactivated by a listener of STREAM_INITIALIZED', async () => {
                vi.spyOn(videoModel, 'getReadyState').mockReturnValue(1);
                const deactivate = () => stream.deactivate(true);
                eventBus.on(Events.STREAM_INITIALIZED, deactivate);

                const result = await stream.startPreloading(new MediaSourceMock(), new Map());
                eventBus.off(Events.STREAM_INITIALIZED, deactivate);

                expect(result).toEqual({ cancelled: true });
                expect(stream.getPreloaded()).toBe(false);
                expect(textController.createTracks).not.toHaveBeenCalled();
            });

            it('stays preloaded when a cancelled preloading settles after it was preloaded again', async () => {
                const cancelledPreload = stream.startPreloading(new MediaSourceMock(), new Map());
                stream.deactivate(true);
                const preload = stream.startPreloading(new MediaSourceMock(), new Map());

                await expect(cancelledPreload).resolves.toEqual({ cancelled: true });
                await preload;
                expect(stream.getPreloaded()).toBe(true);

                // Not initialized a second time on top of the preload
                await stream.activate(new MediaSourceMock(), new Map());
                expect(stream.getStreamProcessors()).toHaveLength(3);
            });

            it('does nothing when the stream is already active', async () => {
                await stream.activate(new MediaSourceMock(), new Map());

                await stream.activate(new MediaSourceMock(), new Map());

                expect(processors).toHaveLength(3);
            });

            it('only activates a preloaded stream', async () => {
                await stream.startPreloading(new MediaSourceMock(), new Map());
                const created = processors.length;
                const onActivated = onEvent(Events.STREAM_ACTIVATED);

                await stream.activate(new MediaSourceMock(), new Map());

                expect(processors).toHaveLength(created);
                expect(onActivated).toHaveBeenCalledOnce();
            });

            it('rejects when the media initialization fails', async () => {
                adapter.getAllMediaInfoForType.mockImplementation(() => {
                    throw new Error('broken manifest');
                });

                await expect(stream.activate(new MediaSourceMock(), new Map())).rejects.toThrow('broken manifest');
                expect(stream.getIsActive()).toBe(false);
            });

            it('starts the preloaded processors at the start of the period', async () => {
                await stream.startPreloading(new MediaSourceMock(), new Map());

                expect(processorFor('video').setExplicitBufferingTime).toHaveBeenCalledWith(10);
                expect(processorFor('video').getScheduleController().startScheduleTimer).toHaveBeenCalled();
            });

            it('ignores a track change while the stream is only preloaded', async () => {
                // Preloading creates the processors but leaves the stream inactive
                await stream.startPreloading(new MediaSourceMock(), new Map());
                const audio = processorFor('audio');

                stream.prepareTrackChange({ newMediaInfo: mediaInfos.audio[1] });

                expect(stream.getIsActive()).toBe(false);
                expect(audio.clearScheduleTimer).not.toHaveBeenCalled();
                expect(audio.setTrackSwitchInProgress).not.toHaveBeenCalled();
                expect(audio.getMediaInfo()).toBe(mediaInfos.audio[0]);
            });

            it('does not create a video processor when the media element is an audio element', async () => {
                videoModel.element = document.createElement('audio');

                await stream.activate(new MediaSourceMock(), new Map());

                expect(processorFor('video')).toBeUndefined();
                expect(stream.getHasVideoTrack()).toBe(false);
            });

            it('reports multiplexed representations as unsupported', async () => {
                mediaInfos.video = [{ id: 'm1', type: Constants.MUXED }];

                await stream.activate(new MediaSourceMock(), new Map());

                expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_MULTIPLEXED_CODE);
            });

            it('reports encrypted media when the platform does not support EME', async () => {
                vi.spyOn(capabilities, 'supportsEncryptedMedia').mockReturnValue(false);
                mediaInfos.audio = [{ id: 'a1', type: 'audio', contentProtection: [{}] }];

                await stream.activate(new MediaSourceMock(), new Map());

                expect(errHandlerMock.errorCode).toBe(Errors.CAPABILITY_MEDIAKEYS_ERROR_CODE);
            });

            it('adds embedded text tracks to the text controller instead of creating a processor for them', async () => {
                const embedded = { id: 'cc1', type: 'text', isEmbedded: true };
                mediaInfos.text = [embedded];
                vi.spyOn(textController, 'addEmbeddedTrack');
                vi.spyOn(textController, 'addMediaInfosToBuffer');

                await stream.activate(new MediaSourceMock(), new Map());

                expect(textController.addEmbeddedTrack).toHaveBeenCalledWith(expect.objectContaining({ id: 'stream-1' }), embedded);
                expect(textController.addMediaInfosToBuffer).toHaveBeenCalledWith(expect.anything(), 'text', [embedded]);
                expect(processorFor('text')).toBeUndefined();
            });

            it('creates a thumbnail controller for image media', async () => {
                mediaInfos.image = [{ id: 'i1', type: 'image' }];

                await stream.activate(new MediaSourceMock(), new Map());

                expect(thumbnailController.initialize).toHaveBeenCalled();
                expect(stream.getThumbnailController()).toBe(thumbnailController);
                expect(stream.getRepresentationsByType(Constants.IMAGE)).toEqual([{ id: 'thumbs' }]);
                expect(stream.getRepresentationForTypeById(Constants.IMAGE, 'thumbs')).toEqual({ id: 'thumbs' });
                expect(stream.getRepresentationForTypeByIndex(Constants.IMAGE, 5)).toEqual({ id: 'thumbs' });
            });

            it('creates an enhancement processor next to the video processor', async () => {
                mediaInfos.video = [
                    { id: 'v1', type: 'video', isFragmented: true },
                    { id: 'e1', type: Constants.ENHANCEMENT, isFragmented: true }
                ];

                await stream.activate(new MediaSourceMock(), new Map());

                const enhancement = processorFor(Constants.ENHANCEMENT);
                expect(enhancement.selectMediaInfo).toHaveBeenCalledWith(expect.objectContaining({
                    newMediaInfo: mediaInfos.video[1]
                }));
                expect(processorFor('video').setEnhancementStreamProcessor).toHaveBeenCalledWith(enhancement);
            });

            it('adds the inline events of the period to the event controller', async () => {
                const events = [{ id: 'ev' }];
                adapter.getEventsFor.mockReturnValue(events);

                await stream.activate(new MediaSourceMock(), new Map());

                expect(eventController.addInlineEvents).toHaveBeenCalledWith(events, 'stream-1');
            });
        });

        describe('with an active stream', () => {
            beforeEach(async () => {
                await stream.activate(new MediaSourceMock(), new Map());
            });

            it('deactivate aborts the requests and resets the processors', () => {
                const onDeactivated = onEvent(Events.STREAM_DEACTIVATED);
                vi.spyOn(textController, 'deactivateStream');
                const video = processorFor('video');

                stream.deactivate(true);

                expect(video.getFragmentModel().abortRequests).toHaveBeenCalled();
                expect(video.reset).toHaveBeenCalledWith(false, true);
                expect(textController.deactivateStream).toHaveBeenCalled();
                expect(stream.getStreamProcessors()).toEqual([]);
                expect(stream.getIsActive()).toBe(false);
                expect(onDeactivated).toHaveBeenCalledOnce();
            });

            it('setMediaSource hands the MediaSource to the processors and discharges their prebuffers', async () => {
                const mediaSource = new MediaSourceMock();

                await stream.setMediaSource(mediaSource);

                processors.forEach((processor) => {
                    expect(processor.setMediaSource).toHaveBeenCalledWith(mediaSource);
                    expect(processor.dischargePreBuffer).toHaveBeenCalled();
                });
            });

            describe('representations', () => {
                const REPRESENTATIONS = [{ id: 'r0' }, { id: 'r1' }, { id: 'r2' }];

                beforeEach(() => {
                    abrController.getPossibleVoRepresentationsFilteredBySettings =
                        vi.fn().mockReturnValue(REPRESENTATIONS);
                    abrController.getPossibleVoRepresentations = vi.fn().mockReturnValue([REPRESENTATIONS[0]]);
                });

                it('getRepresentationsByType filters by settings unless asked not to', () => {
                    expect(stream.getRepresentationsByType('video')).toBe(REPRESENTATIONS);
                    expect(stream.getRepresentationsByType('video', false)).toEqual([REPRESENTATIONS[0]]);
                    expect(abrController.getPossibleVoRepresentations).toHaveBeenCalledWith(mediaInfos.video[0], true);
                });

                it('getRepresentationForTypeById searches all media infos of the type', () => {
                    processorFor('audio').setMediaInfoArray(mediaInfos.audio);

                    expect(stream.getRepresentationForTypeById('audio', 'r2')).toBe(REPRESENTATIONS[2]);
                    expect(stream.getRepresentationForTypeById('audio', 'unknown')).toBeNull();
                    expect(abrController.getPossibleVoRepresentationsFilteredBySettings).toHaveBeenCalledTimes(4);
                });

                it.each([
                    [1, 'r1'],
                    [-3, 'r0'],
                    [10, 'r2']
                ])('getRepresentationForTypeByIndex(%s) returns %s', (index, id) => {
                    expect(stream.getRepresentationForTypeByIndex('video', index).id).toBe(id);
                });

                it('returns null for thumbnails when there is no thumbnail controller', () => {
                    expect(stream.getRepresentationsByType(Constants.IMAGE)).toEqual([]);
                    expect(stream.getRepresentationForTypeById(Constants.IMAGE, 'x')).toBeNull();
                    expect(stream.getRepresentationForTypeByIndex(Constants.IMAGE, 0)).toBeNull();
                });
            });

            describe('prepareTrackChange', () => {
                it('selects the new media info and prepares the processor for the track switch', async () => {
                    const audio = processorFor('audio');

                    stream.prepareTrackChange({ newMediaInfo: mediaInfos.audio[1], options: { replaceBuffer: true } });
                    await flush();

                    expect(audio.clearScheduleTimer).toHaveBeenCalled();
                    expect(audio.setTrackSwitchInProgress).toHaveBeenNthCalledWith(1, true);
                    expect(audio.getMediaInfo()).toBe(mediaInfos.audio[1]);
                    expect(audio.prepareTrackSwitch).toHaveBeenCalledWith(expect.objectContaining({ id: 'audio-rep' }), true);
                    expect(audio.setTrackSwitchInProgress).toHaveBeenLastCalledWith(false);
                });

                it('refreshes the manifest first when the manifest asks for it (MSS)', async () => {
                    manifest.refreshManifestOnSwitchTrack = true;
                    const audio = processorFor('audio');

                    stream.prepareTrackChange({ newMediaInfo: mediaInfos.audio[1], oldMediaInfo: mediaInfos.audio[0] });

                    expect(manifestUpdater.refreshManifest).toHaveBeenCalled();
                    expect(audio.prepareTrackSwitch).not.toHaveBeenCalled();

                    await stream.updateData({ ...STREAM_INFO });

                    expect(audio.prepareTrackSwitch).toHaveBeenCalled();
                    expect(audio.getMediaInfo()).toBe(mediaInfos.audio[1]);
                });

                it('ignores media without a processor', () => {
                    stream.prepareTrackChange({ newMediaInfo: { type: 'image' } });

                    processors.forEach((processor) => expect(processor.clearScheduleTimer).not.toHaveBeenCalled());
                });
            });

            it('prepareQualityChange passes the change to the processor of the media type', () => {
                const e = { mediaType: 'video', newRepresentation: {} };

                stream.prepareQualityChange(e);

                expect(processorFor('video').prepareQualityChange).toHaveBeenCalledWith(e);
            });

            describe('BUFFERING_COMPLETED', () => {
                it('triggers STREAM_BUFFERING_COMPLETED once audio and video have completed', () => {
                    const onCompleted = onEvent(Events.STREAM_BUFFERING_COMPLETED);
                    processorFor('video').isBufferingCompleted.mockReturnValue(true);
                    eventBus.trigger(Events.BUFFERING_COMPLETED);
                    expect(onCompleted).not.toHaveBeenCalled();

                    processorFor('audio').isBufferingCompleted.mockReturnValue(true);
                    eventBus.trigger(Events.BUFFERING_COMPLETED);

                    expect(onCompleted).toHaveBeenCalledOnce();
                    expect(stream.getHasFinishedBuffering()).toBe(true);
                });

                it('stops checking for completed buffering once it has finished', () => {
                    processors.forEach((processor) => processor.isBufferingCompleted.mockReturnValue(true));
                    eventBus.trigger(Events.BUFFERING_COMPLETED);

                    stream.checkAndHandleCompletedBuffering();

                    expect(processorFor('video').checkAndHandleCompletedBuffering).not.toHaveBeenCalled();
                });
            });

            it('checkAndHandleCompletedBuffering asks every processor while buffering', () => {
                stream.checkAndHandleCompletedBuffering();

                processors.forEach((processor) => {
                    expect(processor.checkAndHandleCompletedBuffering).toHaveBeenCalled();
                });
            });

            it('passes inband events to the event controller', () => {
                const events = [{ id: 'emsg' }];

                eventBus.trigger(Events.INBAND_EVENTS, { events }, { streamId: 'stream-1' });

                expect(eventController.addInbandEvents).toHaveBeenCalledWith(events, 'stream-1');
            });

            it('adds the inline events again after a seek', () => {
                adapter.getEventsFor.mockReturnValue([{ id: 'ev' }]);

                eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKED);

                expect(eventController.addInlineEvents).toHaveBeenCalledWith([{ id: 'ev' }], 'stream-1');
            });

            it('updateData updates the processors and keeps their media info', async () => {
                const onUpdated = onEvent(Events.STREAM_UPDATED);
                const updatedInfo = { ...STREAM_INFO, duration: 80 };
                const video = processorFor('video');
                video.selectMediaInfo.mockClear();

                await stream.updateData(updatedInfo);

                expect(video.updateStreamInfo).toHaveBeenCalledWith(updatedInfo);
                expect(video.selectMediaInfo)
                    .toHaveBeenCalledWith(expect.objectContaining({ newMediaInfo: mediaInfos.video[0] }));
                expect(stream.getDuration()).toBe(80);
                expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ streamInfo: updatedInfo }));
            });

            it('returns the current representation and media info per type', () => {
                expect(stream.getCurrentRepresentationForType('video').id).toBe('video-rep');
                expect(stream.getCurrentMediaInfoForType('audio')).toBe(mediaInfos.audio[0]);
                expect(stream.getCurrentRepresentationForType('image')).toBeNull();
                expect(stream.getCurrentMediaInfoForType()).toBeNull();
            });

            it('gives the processors the buffered end before their buffering time', () => {
                const video = processorFor('video');
                const ranges = [{ start: 0, end: 8 }, { start: 20, end: 30 }];
                video.getBuffer.mockReturnValue({
                    getAllBufferRanges: () => ({
                        length: ranges.length,
                        start: (i) => ranges[i].start,
                        end: (i) => ranges[i].end
                    })
                });
                video.getBufferingTime.mockReturnValue(10);

                expect(video.config.getBufferedEndForType('video')).toBe(8);
            });
        });

        it('initializeForTextWithMediaSource creates the text processor and its buffer', async () => {
            await stream.initializeForTextWithMediaSource(new MediaSourceMock());

            expect(processorFor('text').createBufferSinks).toHaveBeenCalled();
            expect(textController.createTracks).toHaveBeenCalled();
        });

        it('triggerProtectionError reports the error', () => {
            const error = new DashJSError(1, 'protection');

            stream.triggerProtectionError({ error });

            expect(errHandlerMock.errorCode).toBe(1);
        });

        it('reset clears the data of the stream in the controllers', () => {
            vi.spyOn(abrController, 'clearDataForStream');
            vi.spyOn(textController, 'clearDataForStream');
            vi.spyOn(mediaController, 'clearDataForStream');

            stream.reset();

            expect(abrController.clearDataForStream).toHaveBeenCalledWith('stream-1');
            expect(textController.clearDataForStream).toHaveBeenCalledWith('stream-1');
            expect(mediaController.clearDataForStream).toHaveBeenCalledWith('stream-1');
        });

        it('keeps the ended flag and the adapter', () => {
            stream.setIsEndedEventSignaled(true);

            expect(stream.getIsEndedEventSignaled()).toBe(true);
            expect(stream.getAdapter()).toBe(adapter);
        });
    });
});
