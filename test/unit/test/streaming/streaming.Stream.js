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
});
