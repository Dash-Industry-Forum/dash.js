import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import OfflineStream from '../../../../src/offline/OfflineStream.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Errors from '../../../../src/core/errors/Errors.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import OfflineEvents from '../../../../src/offline/events/OfflineEvents.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('OfflineStream', () => {
    const MANIFEST_ID = 'manifest-1';
    const events = { ...Events, ...OfflineEvents };

    let context;
    let eventBus;
    let streamInfo;
    let mediaInfosByType;
    let adapter;
    let callbacks;
    let processors;
    let processorConfigs;

    function createUnderTest(overrides = {}) {
        return OfflineStream(context).create({
            id: MANIFEST_ID,
            eventBus,
            events,
            errors: Errors,
            constants: Constants,
            dashConstants: DashConstants,
            settings: {},
            debug: new DebugMock(),
            errHandler: {},
            mediaPlayerModel: {},
            abrController: {},
            playbackController: {},
            adapter,
            dashMetrics: {},
            baseURLController: {},
            timelineConverter: {},
            segmentBaseController: {},
            offlineStoreController: {},
            callbacks,
            ...overrides
        });
    }

    function createAndInitialize(overrides) {
        const stream = createUnderTest(overrides);
        stream.initialize(streamInfo);
        return stream;
    }

    // Creates the stream with one processor per selected representation id
    function createWithProcessors(selection, overrides) {
        const stream = createAndInitialize(overrides);
        stream.initializeAllMediasInfoList(selection);
        return stream;
    }

    function createProcessorStub(config) {
        return {
            config,
            initialize: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
            reset: vi.fn(),
            removeExecutedRequestsBeforeTime: vi.fn(),
            getRepresentationId: () => config.bitrate.id,
            getRepresentationController: () => ({ getType: () => config.type })
        };
    }

    function triggerDataUpdateCompleted(mediaType, currentRepresentation = {}, streamId = streamInfo.id) {
        eventBus.trigger(events.DATA_UPDATE_COMPLETED, { currentRepresentation }, { streamId, mediaType });
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        streamInfo = { id: 'period-0', start: 10, duration: 30 };
        mediaInfosByType = {
            video: [{ type: 'video', mimeType: 'video/mp4', bitrateList: [{ id: 'v0' }, { id: 'v1' }] }],
            audio: [
                { type: 'audio', mimeType: 'audio/mp4', bitrateList: [{ id: 'a0' }] },
                { type: 'audio', mimeType: 'audio/mp4', bitrateList: [{ id: 'a1' }] }
            ],
            text: [{ type: 'text', mimeType: 'application/mp4', bitrateList: [{ id: 't0' }] }],
            muxed: [{ type: 'muxed', mimeType: 'video/mp4', bitrateList: [{ id: 'm0' }] }],
            image: [{ type: 'image', mimeType: 'image/jpeg', bitrateList: [{ id: 'i0' }] }]
        };
        adapter = {
            // a fresh copy per call, like DashAdapter, because the stream filters the bitrate lists in place
            getAllMediaInfoForType: vi.fn((info, type) => structuredClone(mediaInfosByType[type] || []))
        };
        callbacks = { started: vi.fn(), progression: vi.fn(), finished: vi.fn(), updateManifestNeeded: vi.fn() };
        processors = [];
        processorConfigs = [];
        FactoryMaker.extend('OfflineStreamProcessor', (config) => {
            const processor = createProcessorStub(config);
            processorConfigs.push(config);
            processors.push(processor);
            return processor;
        }, false, context);
    });

    describe('initialize', () => {
        it('keeps the stream info', () => {
            const stream = createAndInitialize();

            expect(stream.getStreamInfo()).toBe(streamInfo);
            expect(stream.getStreamId()).toBe('period-0');
        });
    });

    describe('getMediaInfos', () => {
        it('triggers OFFLINE_RECORD_LOADEDMETADATA with the video, audio and text media infos', () => {
            const onLoadedMetadata = vi.fn();
            eventBus.on(events.OFFLINE_RECORD_LOADEDMETADATA, onLoadedMetadata);
            const stream = createAndInitialize();

            stream.getMediaInfos();

            expect(adapter.getAllMediaInfoForType.mock.calls).toEqual([
                [streamInfo, Constants.VIDEO],
                [streamInfo, Constants.AUDIO],
                [streamInfo, Constants.TEXT]
            ]);
            expect(onLoadedMetadata).toHaveBeenCalledWith(expect.objectContaining({
                id: MANIFEST_ID,
                mediaInfos: [...mediaInfosByType.video, ...mediaInfosByType.audio, ...mediaInfosByType.text]
            }));
        });
    });

    describe('initializeAllMediasInfoList', () => {
        it('queries the media infos of every media type', () => {
            createWithProcessors({});

            expect(adapter.getAllMediaInfoForType.mock.calls.map((call) => call[1])).toEqual([
                Constants.VIDEO, Constants.AUDIO, Constants.TEXT, Constants.MUXED, Constants.IMAGE
            ]);
        });

        it('creates one processor per selected representation', () => {
            createWithProcessors({ video: ['v1'], audio: ['a0', 'a1'], muxed: ['m0'], image: ['i0'] });

            expect(processorConfigs.map((config) => config.bitrate.id)).toEqual(['v1', 'a0', 'a1', 'm0', 'i0']);
        });

        it('creates no processor for a media type without a selection', () => {
            createWithProcessors({ audio: ['a0'] });

            expect(processorConfigs.map((config) => config.type)).toEqual(['audio']);
        });

        it('creates no processor for an unknown representation id', () => {
            createWithProcessors({ video: ['unknown'] });

            expect(processors).toEqual([]);
        });

        it('initializes each processor with its media info, reduced to the selected representations', () => {
            createWithProcessors({ video: ['v1'] });

            expect(processors[0].initialize).toHaveBeenCalledWith({
                type: 'video',
                mimeType: 'video/mp4',
                bitrateList: [{ id: 'v1' }]
            });
        });

        it('passes the stream and media properties to the processor', () => {
            const offlineStoreController = { name: 'store' };
            createWithProcessors({ text: ['t0'] }, { offlineStoreController });

            expect(processorConfigs[0]).toEqual(expect.objectContaining({
                id: MANIFEST_ID,
                streamInfo,
                type: 'text',
                mimeType: 'application/mp4',
                bitrate: { id: 't0' },
                adapter,
                eventBus,
                offlineStoreController,
                callbacks: { completed: expect.any(Function), progression: expect.any(Function) }
            }));
        });
    });

    describe('on DATA_UPDATE_COMPLETED', () => {
        it('does not call the started callback before every processor is updated', () => {
            createWithProcessors({ video: ['v0'], audio: ['a0'] });

            triggerDataUpdateCompleted('video');

            expect(callbacks.started).not.toHaveBeenCalled();
            expect(processors[0].start).not.toHaveBeenCalled();
        });

        it('starts every processor when all are updated and no representation has segments', () => {
            createWithProcessors({ video: ['v0'], audio: ['a0'] });

            triggerDataUpdateCompleted('video');
            triggerDataUpdateCompleted('audio', { segments: [] });

            // Current behaviour, not the intended one (#5280): `sender` is `this` of a plain function call, so
            // undefined.
            expect(callbacks.started).toHaveBeenCalledWith({
                sender: undefined,
                id: MANIFEST_ID,
                message: 'Downloading started for this stream !'
            });
            expect(processors.every((processor) => processor.start.mock.calls.length === 1)).toBe(true);
            expect(callbacks.updateManifestNeeded).not.toHaveBeenCalled();
        });

        it('asks for a manifest update instead of starting when representations have segments', () => {
            createWithProcessors({ video: ['v0'], audio: ['a0'] });
            const videoRepresentation = { id: 'v0', segments: [{}] };

            triggerDataUpdateCompleted('video', videoRepresentation);
            triggerDataUpdateCompleted('audio');

            expect(callbacks.started).toHaveBeenCalledOnce();
            expect(callbacks.updateManifestNeeded).toHaveBeenCalledWith({
                sender: undefined,
                id: MANIFEST_ID,
                representations: [videoRepresentation]
            });
            expect(processors[0].start).not.toHaveBeenCalled();
        });

        it('does not count an update of a media type it has no processor for', () => {
            createWithProcessors({ video: ['v0'] });

            triggerDataUpdateCompleted('audio');

            expect(callbacks.started).not.toHaveBeenCalled();
        });

        it('ignores the update of a representation of another stream', () => {
            createWithProcessors({ video: ['v0'] });

            triggerDataUpdateCompleted('video', { segments: [{}] }, 'period-1');
            triggerDataUpdateCompleted('video');

            expect(callbacks.started).toHaveBeenCalledOnce();
            expect(callbacks.updateManifestNeeded).not.toHaveBeenCalled();
            expect(processors[0].start).toHaveBeenCalledOnce();
        });

        it('ignores updates before initializeAllMediasInfoList', () => {
            createAndInitialize();

            triggerDataUpdateCompleted('video');

            expect(callbacks.started).not.toHaveBeenCalled();
        });
    });

    describe('progression', () => {
        it('waits until every processor reported a progression', () => {
            createWithProcessors({ video: ['v0'], audio: ['a0'] });

            processorConfigs[0].callbacks.progression(processors[0], 1, 10);

            expect(callbacks.progression).not.toHaveBeenCalled();
        });

        it('reports the sum of the progression of all processors', () => {
            const stream = createWithProcessors({ video: ['v0'], audio: ['a0'] });

            processorConfigs[0].callbacks.progression(processors[0], 1, 10);
            processorConfigs[1].callbacks.progression(processors[1], 2, 5);
            processorConfigs[0].callbacks.progression(processors[0], 3, 10);

            expect(callbacks.progression.mock.calls).toEqual([[stream, 3, 15], [stream, 5, 15]]);
        });

        it('does not report a progression when no segment is available', () => {
            createWithProcessors({ video: ['v0'] });

            processorConfigs[0].callbacks.progression(processors[0], 0, 0);

            expect(callbacks.progression).not.toHaveBeenCalled();
        });

        it('does not fail without a progression callback', () => {
            createWithProcessors({ video: ['v0'] }, { callbacks: { ...callbacks, progression: undefined } });

            expect(() => processorConfigs[0].callbacks.progression(processors[0], 1, 10)).not.toThrow();
        });
    });

    describe('completion', () => {
        it('calls the finished callback once every processor completed', () => {
            createWithProcessors({ video: ['v0'], audio: ['a0'] });

            // OfflineStreamProcessor calls the callback as a plain function
            const [firstCompleted, secondCompleted] = processorConfigs.map((config) => config.callbacks.completed);

            firstCompleted();
            const afterFirst = callbacks.finished.mock.calls.length;
            secondCompleted();

            expect(afterFirst).toBe(0);
            // Current behaviour, not the intended one (#5280): `sender` is `this` of a plain function call, so
            // undefined.
            expect(callbacks.finished).toHaveBeenCalledWith({
                sender: undefined,
                id: MANIFEST_ID,
                message: 'Downloading has been successfully completed for this stream !'
            });
        });
    });

    describe('startOfflineStreamProcessors and stopOfflineStreamProcessors', () => {
        it('starts every processor', () => {
            const stream = createWithProcessors({ video: ['v0', 'v1'] });

            stream.startOfflineStreamProcessors();

            expect(processors.map((processor) => processor.start.mock.calls.length)).toEqual([1, 1]);
        });

        it('stops every processor', () => {
            const stream = createWithProcessors({ video: ['v0', 'v1'] });

            stream.stopOfflineStreamProcessors();

            expect(processors.map((processor) => processor.stop.mock.calls.length)).toEqual([1, 1]);
        });
    });

    describe('reset', () => {
        it('stops, cleans up and resets every processor', () => {
            const stream = createWithProcessors({ video: ['v0'], audio: ['a0'] });

            stream.reset();

            processors.forEach((processor) => {
                expect(processor.stop).toHaveBeenCalledOnce();
                expect(processor.removeExecutedRequestsBeforeTime).toHaveBeenCalledWith(40);
                expect(processor.reset).toHaveBeenCalledOnce();
            });
        });

        it('passes NaN as the end time when the stream was never initialized', () => {
            const stream = createUnderTest();
            stream.initializeAllMediasInfoList({ video: ['v0'] });

            stream.reset();

            expect(processors[0].removeExecutedRequestsBeforeTime).toHaveBeenCalledWith(NaN);
        });

        it('forgets the stream info and the processors', () => {
            const stream = createWithProcessors({ video: ['v0'] });

            stream.reset();
            stream.startOfflineStreamProcessors();

            expect(stream.getStreamInfo()).toBe(null);
            expect(processors[0].start).not.toHaveBeenCalled();
        });

        it('stops listening to DATA_UPDATE_COMPLETED', () => {
            const stream = createWithProcessors({ video: ['v0'] });
            stream.reset();
            stream.initializeAllMediasInfoList({ video: ['v0'] });

            triggerDataUpdateCompleted('video');

            expect(callbacks.started).not.toHaveBeenCalled();
        });
    });
});
