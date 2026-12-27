import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import MssHandler from '../../../../src/mss/MssHandler.js';
import MssErrors from '../../../../src/mss/errors/MssErrors.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DashJSError from '../../../../src/streaming/vo/DashJSError.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('MssHandler', () => {
    const STREAM_ID = 'stream_0';
    const START_OVER_MANIFEST_INFO = { isDynamic: false, dvrWindowSize: 3600 };
    let context;
    let eventBus;
    let errHandler;
    let debug;
    let baseURLController;
    let playbackController;
    let streamProcessors;
    let fragmentProcessor;
    let fragmentProcessorConfigs;
    let fragmentInfoControllers;
    let mssParser;
    let mssParserConfigs;

    function createStreamProcessor(type) {
        const representation = { id: `${type}_0`, bandwidth: 128000, range: null, adaptation: { type } };
        return {
            representation,
            getType: () => type,
            getRepresentationController: () => ({ getCurrentRepresentation: () => representation }),
            getMediaInfo: () => ({ streamInfo: { id: STREAM_ID } })
        };
    }

    function createFragmentInfoControllerStub(config) {
        const controller = {
            config,
            type: undefined,
            initialize: vi.fn(() => {
                controller.type = config.streamProcessor.getType();
            }),
            start: vi.fn(),
            reset: vi.fn(),
            fragmentInfoLoaded: vi.fn(),
            getType: () => controller.type
        };
        fragmentInfoControllers.push(controller);
        return controller;
    }

    function createUnderTest(overrides = {}) {
        FactoryMaker.extend('MssFragmentProcessor', (config) => {
            fragmentProcessorConfigs.push(config);
            return fragmentProcessor;
        }, false, context);
        FactoryMaker.extend('MssFragmentInfoController', createFragmentInfoControllerStub, false, context);
        FactoryMaker.extend('MssParser', (config) => {
            mssParserConfigs.push(config);
            return mssParser;
        }, false, context);

        const mssHandler = MssHandler(context).create({
            eventBus,
            events: Events,
            constants: Constants,
            initSegmentType: HTTPRequest.INIT_SEGMENT_TYPE,
            playbackController,
            streamController: { getActiveStreamProcessors: () => streamProcessors },
            baseURLController,
            errHandler,
            debug,
            ...overrides
        });
        mssHandler.createMssFragmentProcessor();
        mssHandler.registerEvents();
        return mssHandler;
    }

    function createLoadedEvent(type, mediaType, manifestInfo = { isDynamic: true, dvrWindowSize: 30 }) {
        return {
            request: {
                type,
                mediaType,
                representation: { mediaInfo: { streamInfo: { manifestInfo } } }
            },
            response: new ArrayBuffer(8),
            sender: {}
        };
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        errHandler = { error: vi.fn() };
        debug = new DebugMock();
        baseURLController = { resolve: vi.fn() };
        playbackController = { getIsDynamic: vi.fn(() => true), getTime: vi.fn(() => 10) };
        streamProcessors = [createStreamProcessor('video'), createStreamProcessor('audio')];
        fragmentProcessor = { generateMoov: vi.fn(() => new ArrayBuffer(16)), processFragment: vi.fn() };
        fragmentProcessorConfigs = [];
        fragmentInfoControllers = [];
        mssParser = { parse: vi.fn(), reset: vi.fn() };
        mssParserConfigs = [];
    });

    it('exposes the MSS errors on the factory', () => {
        expect(MssHandler.errors).toBe(MssErrors);
    });

    describe('createMssFragmentProcessor', () => {
        it('creates the fragment processor with the handler configuration', () => {
            createUnderTest();

            expect(fragmentProcessorConfigs).toHaveLength(1);
            expect(fragmentProcessorConfigs[0]).toMatchObject({ eventBus, errHandler, playbackController });
        });
    });

    describe('createMssParser', () => {
        it('creates and returns a parser built with the handler configuration', () => {
            const mssHandler = createUnderTest();

            const parser = mssHandler.createMssParser();

            expect(parser).toBe(mssParser);
            expect(mssParserConfigs).toHaveLength(1);
            expect(mssParserConfigs[0]).toMatchObject({ eventBus, errHandler, baseURLController });
        });
    });

    describe('on INIT_FRAGMENT_NEEDED', () => {
        it('generates the moov of the current representation and triggers INIT_FRAGMENT_LOADED', () => {
            const onInitFragmentLoaded = vi.fn();
            eventBus.on(Events.INIT_FRAGMENT_LOADED, onInitFragmentLoaded);
            createUnderTest();
            const moov = new ArrayBuffer(16);
            fragmentProcessor.generateMoov.mockReturnValue(moov);

            eventBus.trigger(Events.INIT_FRAGMENT_NEEDED, { sender: {} }, { streamId: STREAM_ID, mediaType: 'audio' });

            expect(fragmentProcessor.generateMoov).toHaveBeenCalledOnce();
            expect(fragmentProcessor.generateMoov).toHaveBeenCalledWith(streamProcessors[1].representation);
            expect(onInitFragmentLoaded).toHaveBeenCalledOnce();
            const { chunk, streamId, mediaType } = onInitFragmentLoaded.mock.calls[0][0];
            expect(streamId).toBe(STREAM_ID);
            expect(mediaType).toBe('audio');
            expect(chunk).toMatchObject({
                streamId: STREAM_ID,
                segmentType: HTTPRequest.INIT_SEGMENT_TYPE,
                bandwidth: 128000,
                representation: streamProcessors[1].representation,
                endFragment: true
            });
            expect(chunk.bytes).toBe(moov);
        });

        it('stops the propagation of the event to the listeners registered with the default priority', () => {
            const onDefaultPriority = vi.fn((e) => e.sender);
            eventBus.on(Events.INIT_FRAGMENT_NEEDED, onDefaultPriority);
            createUnderTest();
            const sender = {};

            eventBus.trigger(Events.INIT_FRAGMENT_NEEDED, { sender }, { streamId: STREAM_ID, mediaType: 'video' });

            expect(onDefaultPriority).toHaveBeenCalledOnce();
            expect(onDefaultPriority.mock.results[0].value).toBeNull();
        });

        it('ignores the event when no active stream processor has the media type', () => {
            const onInitFragmentLoaded = vi.fn();
            eventBus.on(Events.INIT_FRAGMENT_LOADED, onInitFragmentLoaded);
            createUnderTest();
            const sender = {};
            const payload = { sender };

            eventBus.trigger(Events.INIT_FRAGMENT_NEEDED, payload, { streamId: STREAM_ID, mediaType: 'text' });

            expect(fragmentProcessor.generateMoov).not.toHaveBeenCalled();
            expect(onInitFragmentLoaded).not.toHaveBeenCalled();
            expect(payload.sender).toBe(sender);
        });

        it('reports the error thrown by generateMoov and does not trigger INIT_FRAGMENT_LOADED', () => {
            const onInitFragmentLoaded = vi.fn();
            eventBus.on(Events.INIT_FRAGMENT_LOADED, onInitFragmentLoaded);
            createUnderTest();
            fragmentProcessor.generateMoov.mockImplementation(() => {
                throw {
                    code: MssErrors.MSS_UNSUPPORTED_CODEC_CODE,
                    message: MssErrors.MSS_UNSUPPORTED_CODEC_MESSAGE,
                    data: { codec: 'hev1' }
                };
            });
            const payload = { sender: {} };

            eventBus.trigger(Events.INIT_FRAGMENT_NEEDED, payload, { streamId: STREAM_ID, mediaType: 'video' });

            expect(onInitFragmentLoaded).not.toHaveBeenCalled();
            expect(errHandler.error).toHaveBeenCalledOnce();
            const error = errHandler.error.mock.calls[0][0];
            expect(error).toBeInstanceOf(DashJSError);
            expect(error).toMatchObject({
                code: MssErrors.MSS_UNSUPPORTED_CODEC_CODE,
                message: MssErrors.MSS_UNSUPPORTED_CODEC_MESSAGE,
                data: { codec: 'hev1' }
            });
            expect(payload.sender).toBeNull();
        });
    });

    describe('on FRAGMENT_LOADING_COMPLETED', () => {
        it('processes a media segment before the listeners registered with the default priority', () => {
            const calls = [];
            eventBus.on(Events.FRAGMENT_LOADING_COMPLETED, () => calls.push('default priority listener'));
            createUnderTest();
            fragmentProcessor.processFragment.mockImplementation(() => calls.push('processFragment'));
            const e = createLoadedEvent(HTTPRequest.MEDIA_SEGMENT_TYPE, 'video');

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, e);

            expect(fragmentProcessor.processFragment).toHaveBeenCalledWith(e, streamProcessors[0]);
            expect(calls).toEqual(['processFragment', 'default priority listener']);
        });

        it('ignores an event that carries an error', () => {
            createUnderTest();
            const e = { ...createLoadedEvent(HTTPRequest.MEDIA_SEGMENT_TYPE, 'video'), error: new Error('404') };

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, e);

            expect(fragmentProcessor.processFragment).not.toHaveBeenCalled();
        });

        it('ignores an event for a media type without an active stream processor', () => {
            createUnderTest();

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, createLoadedEvent(HTTPRequest.MEDIA_SEGMENT_TYPE, 'text'));

            expect(fragmentProcessor.processFragment).not.toHaveBeenCalled();
        });

        it('starts a fragment info controller per audio, video and text stream processor for a start-over stream', () => {
            streamProcessors = ['video', 'audio', 'text', 'image'].map(createStreamProcessor);
            createUnderTest();

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED,
                createLoadedEvent(HTTPRequest.MEDIA_SEGMENT_TYPE, 'video', START_OVER_MANIFEST_INFO));

            expect(fragmentInfoControllers.map((controller) => controller.type)).toEqual(['video', 'audio', 'text']);
            fragmentInfoControllers.forEach((controller, idx) => {
                expect(controller.config).toEqual({
                    streamProcessor: streamProcessors[idx],
                    baseURLController,
                    debug
                });
                expect(controller.initialize).toHaveBeenCalledOnce();
                expect(controller.start).toHaveBeenCalledOnce();
            });
        });

        it('reuses the started fragment info controllers on the next segment of a start-over stream', () => {
            createUnderTest();

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED,
                createLoadedEvent(HTTPRequest.MEDIA_SEGMENT_TYPE, 'video', START_OVER_MANIFEST_INFO));
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED,
                createLoadedEvent(HTTPRequest.MEDIA_SEGMENT_TYPE, 'audio', START_OVER_MANIFEST_INFO));

            expect(fragmentInfoControllers).toHaveLength(2);
            fragmentInfoControllers.forEach((controller) => {
                expect(controller.initialize).toHaveBeenCalledOnce();
                expect(controller.start).toHaveBeenCalledTimes(2);
            });
        });

        [
            { description: 'a dynamic stream', manifestInfo: { isDynamic: true, dvrWindowSize: 30 } },
            { description: 'a static stream without DVR window', manifestInfo: { isDynamic: false, dvrWindowSize: Infinity } }
        ].forEach(({ description, manifestInfo }) => {
            it(`does not start fragment info controllers for ${description}`, () => {
                createUnderTest();

                eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED,
                    createLoadedEvent(HTTPRequest.MEDIA_SEGMENT_TYPE, 'video', manifestInfo));

                expect(fragmentInfoControllers).toHaveLength(0);
            });
        });

        it('notifies the fragment info controller of the media type when a FragmentInfo segment is loaded', () => {
            createUnderTest();
            eventBus.trigger(Events.PLAYBACK_PAUSED, {});
            const e = createLoadedEvent(HTTPRequest.MSS_FRAGMENT_INFO_SEGMENT_TYPE, 'audio');

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, e);

            expect(fragmentProcessor.processFragment).toHaveBeenCalledWith(e, streamProcessors[1]);
            const [videoController, audioController] = fragmentInfoControllers;
            expect(audioController.fragmentInfoLoaded).toHaveBeenCalledOnce();
            expect(audioController.fragmentInfoLoaded).toHaveBeenCalledWith(e);
            expect(videoController.fragmentInfoLoaded).not.toHaveBeenCalled();
        });

        it('processes a FragmentInfo segment without a fragment info controller for its media type', () => {
            createUnderTest();
            const e = createLoadedEvent(HTTPRequest.MSS_FRAGMENT_INFO_SEGMENT_TYPE, 'audio');

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, e);

            expect(fragmentProcessor.processFragment).toHaveBeenCalledWith(e, streamProcessors[1]);
            expect(fragmentInfoControllers).toHaveLength(0);
        });

        it('does not notify the fragment info controllers for a media segment', () => {
            createUnderTest();
            eventBus.trigger(Events.PLAYBACK_PAUSED, {});

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, createLoadedEvent(HTTPRequest.MEDIA_SEGMENT_TYPE, 'audio'));

            fragmentInfoControllers.forEach((controller) => {
                expect(controller.fragmentInfoLoaded).not.toHaveBeenCalled();
            });
            expect(fragmentInfoControllers).toHaveLength(2);
        });
    });

    [Events.PLAYBACK_PAUSED, Events.PLAYBACK_SEEKING].forEach((event) => {
        describe(`on ${event}`, () => {
            it('starts the fragment info controllers of a dynamic stream', () => {
                createUnderTest();

                eventBus.trigger(event, {});

                expect(fragmentInfoControllers.map((controller) => controller.type)).toEqual(['video', 'audio']);
                fragmentInfoControllers.forEach((controller) => {
                    expect(controller.start).toHaveBeenCalledOnce();
                });
            });

            [
                { description: 'the stream is static', isDynamic: false, time: 10 },
                { description: 'the playback time is 0', isDynamic: true, time: 0 }
            ].forEach(({ description, isDynamic, time }) => {
                it(`does not start fragment info controllers when ${description}`, () => {
                    playbackController.getIsDynamic.mockReturnValue(isDynamic);
                    playbackController.getTime.mockReturnValue(time);
                    createUnderTest();

                    eventBus.trigger(event, {});

                    expect(fragmentInfoControllers).toHaveLength(0);
                });
            });
        });
    });

    describe('on TTML_TO_PARSE', () => {
        it('replaces every TTML 2006/10 namespace with the TTML namespace, ignoring case', () => {
            createUnderTest();
            const payload = {
                data: '<tt xmlns="http://www.w3.org/2006/10/ttaf1" xmlns:tts="HTTP://WWW.W3.ORG/2006/10/TTAF1#styling">'
            };

            eventBus.trigger(Events.TTML_TO_PARSE, payload);

            expect(payload.data).toBe('<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling">');
        });

        it('leaves a payload without data unchanged', () => {
            createUnderTest();
            const payload = { data: '' };

            eventBus.trigger(Events.TTML_TO_PARSE, payload);

            expect(payload.data).toBe('');
        });
    });

    describe('reset', () => {
        it('unregisters all event handlers', () => {
            const onInitFragmentLoaded = vi.fn();
            eventBus.on(Events.INIT_FRAGMENT_LOADED, onInitFragmentLoaded);
            const mssHandler = createUnderTest();
            const ttml = { data: 'http://www.w3.org/2006/10/ttaf1' };

            mssHandler.reset();
            eventBus.trigger(Events.INIT_FRAGMENT_NEEDED, { sender: {} }, { streamId: STREAM_ID, mediaType: 'video' });
            eventBus.trigger(Events.PLAYBACK_PAUSED, {});
            eventBus.trigger(Events.PLAYBACK_SEEKING, {});
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED,
                createLoadedEvent(HTTPRequest.MEDIA_SEGMENT_TYPE, 'video', START_OVER_MANIFEST_INFO));
            eventBus.trigger(Events.TTML_TO_PARSE, ttml);

            expect(fragmentProcessor.generateMoov).not.toHaveBeenCalled();
            expect(onInitFragmentLoaded).not.toHaveBeenCalled();
            expect(fragmentProcessor.processFragment).not.toHaveBeenCalled();
            expect(fragmentInfoControllers).toHaveLength(0);
            expect(ttml.data).toBe('http://www.w3.org/2006/10/ttaf1');
        });

        it('resets the fragment info controllers and creates new ones afterwards', () => {
            const mssHandler = createUnderTest();
            eventBus.trigger(Events.PLAYBACK_PAUSED, {});
            const startedControllers = [...fragmentInfoControllers];

            mssHandler.reset();
            mssHandler.registerEvents();
            eventBus.trigger(Events.PLAYBACK_PAUSED, {});

            startedControllers.forEach((controller) => {
                expect(controller.reset).toHaveBeenCalledOnce();
            });
            expect(fragmentInfoControllers).toHaveLength(4);
            fragmentInfoControllers.slice(2).forEach((controller) => {
                expect(controller.start).toHaveBeenCalledOnce();
            });
        });

        it('resets the parser once and drops it', () => {
            const mssHandler = createUnderTest();
            mssHandler.createMssParser();

            mssHandler.reset();
            mssHandler.reset();

            expect(mssParser.reset).toHaveBeenCalledOnce();
        });

        it('does not fail when no parser was created', () => {
            const mssHandler = createUnderTest();

            mssHandler.reset();

            expect(mssParser.reset).not.toHaveBeenCalled();
        });
    });
});
