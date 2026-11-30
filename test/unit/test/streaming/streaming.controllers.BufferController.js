import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import BufferController from '../../../../src/streaming/controllers/BufferController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import InitCache from '../../../../src/streaming/utils/InitCache.js';
import Settings from '../../../../src/core/Settings.js';

import StreamControllerMock from '../../mocks/StreamControllerMock.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import MediaSourceMock from '../../mocks/MediaSourceMock.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import MediaControllerMock from '../../mocks/MediaControllerMock.js';
import AbrControllerMock from '../../mocks/AbrControllerMock.js';
import TextControllerMock from '../../mocks/TextControllerMock.js';
import RepresentationControllerMock from '../../mocks/RepresentationControllerMock.js';

describe('BufferController', () => {
    const TEST_TYPE = 'video';
    const STREAM_ID = 'DUMMY_STREAM-01';
    const MEDIA_INFO = { codec: 'video/webm; codecs="vp8, vorbis"' };

    let context;
    let eventBus;
    let settings;
    let initCache;
    let streamInfo;
    let mediaSourceMock;
    let currentTimeRequest;
    let bufferController;

    function createChunk(bytes) {
        return {
            streamId: STREAM_ID,
            bytes,
            quality: 2,
            representation: {
                id: 'representationId',
                mediaInfo: {
                    type: 'video'
                }
            }
        };
    }

    function createUnderTest(overrides = {}) {
        return BufferController(context).create({
            streamInfo,
            type: TEST_TYPE,
            dashMetrics: new DashMetricsMock(),
            errHandler: new ErrorHandlerMock(),
            streamController: new StreamControllerMock(),
            mediaController: new MediaControllerMock(),
            adapter: new AdapterMock(),
            textController: new TextControllerMock(),
            abrController: new AbrControllerMock(),
            representationController: new RepresentationControllerMock(),
            fragmentModel: {
                getRequests: () => currentTimeRequest ? [currentTimeRequest] : []
            },
            playbackController: new PlaybackControllerMock(),
            mediaPlayerModel: new MediaPlayerModelMock(),
            settings,
            ...overrides
        });
    }

    // Initializes the controller with the MediaSource mock and creates its SourceBufferSink
    async function createWithBufferSink() {
        bufferController.initialize(mediaSourceMock);
        await bufferController.createBufferSink(MEDIA_INFO);
        return bufferController.getBuffer().getBuffer();
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        settings = Settings(context).getInstance();
        initCache = InitCache(context).getInstance();
        streamInfo = {
            id: STREAM_ID,
            manifestInfo: {
                duration: 300
            }
        };
        currentTimeRequest = null;
        mediaSourceMock = new MediaSourceMock();
        bufferController = createUnderTest();
    });

    afterEach(() => {
        bufferController.reset();
    });

    describe('getType', () => {
        it('returns the type the controller was created with', () => {
            bufferController.initialize({});

            expect(bufferController.getType()).toBe(TEST_TYPE);
        });
    });

    describe('createBufferSink', () => {
        it('resolves with null when no mediaInfo is given', async () => {
            await expect(bufferController.createBufferSink()).resolves.toBeNull();
        });

        it('creates a SourceBufferSink on the MediaSource it was initialized with', async () => {
            bufferController.initialize(mediaSourceMock);

            const sink = await bufferController.createBufferSink(MEDIA_INFO);

            expect(sink.getBuffer()).toBe(mediaSourceMock.buffers[0]);
        });
    });

    describe('setMediaSource', () => {
        it('replaces the MediaSource returned by getMediaSource', () => {
            bufferController.setMediaSource(mediaSourceMock);

            expect(bufferController.getMediaSource()).toBe(mediaSourceMock);
        });
    });

    describe('appendInitSegmentFromCache', () => {
        beforeEach(async () => {
            await createWithBufferSink();
        });

        it('appends the cached init segment to the source buffer', () => {
            const chunk = createChunk('initData');
            initCache.save(chunk);

            bufferController.appendInitSegmentFromCache('representationId');

            expect(mediaSourceMock.buffers[0].chunk).toBe(chunk.bytes);
        });

        it('returns false when no init segment is cached', () => {
            expect(bufferController.appendInitSegmentFromCache('representationId')).toBe(false);
        });
    });

    describe('reset', () => {
        it('aborts the source buffer', async () => {
            const buffer = await createWithBufferSink();

            bufferController.reset(false, false);

            expect(buffer.aborted).toBe(true);
        });
    });

    describe('INIT_FRAGMENT_LOADED', () => {
        beforeEach(async () => {
            await createWithBufferSink();
        });

        it('appends the init segment to the source buffer', () => {
            const chunk = createChunk('initData');
            expect(mediaSourceMock.buffers[0].chunk).toBeNull();

            eventBus.trigger(Events.INIT_FRAGMENT_LOADED, { chunk });

            expect(mediaSourceMock.buffers[0].chunk).toBe(chunk.bytes);
        });

        it('saves the init segment in the cache when cacheInitSegments is enabled', () => {
            const chunk = createChunk('initData');
            settings.update({ streaming: { cacheInitSegments: true } });
            expect(initCache.extract(chunk.streamId, chunk.representation.id)).toBeNull();

            eventBus.trigger(Events.INIT_FRAGMENT_LOADED, { chunk });

            expect(initCache.extract(chunk.streamId, chunk.representation.id).bytes).toBe(chunk.bytes);
        });
    });

    describe('MEDIA_FRAGMENT_LOADED', () => {
        beforeEach(async () => {
            await createWithBufferSink();
        });

        it('appends the media segment to the source buffer', () => {
            const chunk = createChunk('data');
            expect(mediaSourceMock.buffers[0].chunk).toBeNull();

            eventBus.trigger(Events.MEDIA_FRAGMENT_LOADED, { chunk });

            expect(mediaSourceMock.buffers[0].chunk).toBe(chunk.bytes);
        });

        it('triggers VIDEO_CHUNK_RECEIVED for a video segment', () => {
            const onVideoChunk = vi.fn();
            eventBus.on(Events.VIDEO_CHUNK_RECEIVED, onVideoChunk);

            eventBus.trigger(Events.MEDIA_FRAGMENT_LOADED, { chunk: createChunk('data') });

            expect(onVideoChunk).toHaveBeenCalledOnce();
        });
    });

    describe('updateBufferTimestampOffset', () => {
        beforeEach(async () => {
            await createWithBufferSink();
        });

        it('keeps the timestamp offset when no representation is given', async () => {
            expect(mediaSourceMock.buffers[0].timestampOffset).toBe(1);

            await bufferController.updateBufferTimestampOffset();

            expect(mediaSourceMock.buffers[0].timestampOffset).toBe(1);
        });

        it('sets the timestamp offset to the mseTimeOffset of the representation', async () => {
            expect(mediaSourceMock.buffers[0].timestampOffset).toBe(1);

            await bufferController.updateBufferTimestampOffset({ mseTimeOffset: 2 });

            expect(mediaSourceMock.buffers[0].timestampOffset).toBe(2);
        });
    });

    describe('getAllRangesWithSafetyFactor', () => {
        let buffer;

        beforeEach(async () => {
            settings.update({
                streaming: {
                    buffer: {
                        bufferToKeep: 20,
                        bufferTimeAtTopQuality: 30,
                        bufferTimeAtTopQualityLongForm: 60,
                        longFormContentDurationThreshold: 600
                    }
                }
            });
            buffer = await createWithBufferSink();
        });

        it('preserves the current fragment while pruning around the seek target', () => {
            currentTimeRequest = { startTime: 25, duration: 60 };
            buffer.addRange({ start: 0, end: 100 });

            expect(bufferController.getAllRangesWithSafetyFactor(50)).toEqual([
                { start: 0, end: 25 },
                { start: 85, end: 100.5 }
            ]);
        });

        it('preserves the buffered range containing the seek target when configured', () => {
            settings.update({ streaming: { buffer: { avoidCurrentTimeRangePruning: true } } });
            buffer.addRange({ start: 0, end: 60 });
            buffer.addRange({ start: 70, end: 120 });

            expect(bufferController.getAllRangesWithSafetyFactor(50)).toEqual([
                { start: 0, end: 30 },
                { start: 70, end: 120.5 }
            ]);
        });

        [
            { buffer: { bufferToKeep: Infinity }, expected: [{ start: 80, end: 100.5 }] },
            { buffer: { bufferTimeAtTopQuality: Infinity }, expected: [{ start: 0, end: 30 }] }
        ].forEach(({ buffer: bufferSettings, expected }) => {
            it(`prunes only the other side when ${Object.keys(bufferSettings)[0]} is infinite`, () => {
                buffer.addRange({ start: 0, end: 100 });
                settings.update({ streaming: { buffer: bufferSettings } });

                expect(bufferController.getAllRangesWithSafetyFactor(50)).toEqual(expected);
            });
        });

        [
            { duration: 599, aheadStart: 80 },
            { duration: 600, aheadStart: 110 }
        ].forEach(({ duration, aheadStart }) => {
            it(`selects the ahead retention for a content duration of ${duration}`, () => {
                buffer.addRange({ start: 0, end: 150 });
                streamInfo.manifestInfo.duration = duration;

                expect(bufferController.getAllRangesWithSafetyFactor(50)).toEqual([
                    { start: 0, end: 30 },
                    { start: aheadStart, end: 150.5 }
                ]);
            });
        });
    });

    describe('getRangeAt', () => {
        let buffer;

        beforeEach(async () => {
            buffer = await createWithBufferSink();
        });

        [
            {
                description: 'returns the buffered range containing the time',
                ranges: [[2, 5], [8, 9], [9, 11]],
                expected: { start: 9, end: 11 }
            },
            {
                description: 'merges ranges across a small discontinuity',
                ranges: [[2, 5], [8, 9], [9, 10.05], [10.1, 11]],
                expected: { start: 9, end: 11 }
            },
            {
                description: 'returns null when the time is not buffered',
                ranges: [[2, 5], [8, 9], [9, 9.5], [10.5, 11]],
                expected: null
            },
            {
                description: 'returns the next range when the time is in a small gap before it',
                ranges: [[2, 5], [8, 9], [9, 9.9], [10.1, 11]],
                expected: { start: 10.1, end: 11 }
            }
        ].forEach(({ description, ranges, expected }) => {
            it(description, () => {
                ranges.forEach(([start, end]) => buffer.addRange({ start, end }));

                const range = bufferController.getRangeAt(10);

                expect(range === null ? null : { start: range.start, end: range.end }).toEqual(expected);
            });
        });
    });
});
