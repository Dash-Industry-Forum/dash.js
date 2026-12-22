import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import BufferController from '../../../../src/streaming/controllers/BufferController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import InitCache from '../../../../src/streaming/utils/InitCache.js';
import Settings from '../../../../src/core/Settings.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';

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
    let playbackControllerMock;
    let textControllerMock;
    let representationControllerMock;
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
            textController: textControllerMock,
            abrController: new AbrControllerMock(),
            representationController: representationControllerMock,
            fragmentModel: {
                getRequests: () => currentTimeRequest ? [currentTimeRequest] : []
            },
            playbackController: playbackControllerMock,
            capabilities: { supportsChangeType: () => true },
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
        playbackControllerMock = new PlaybackControllerMock();
        textControllerMock = new TextControllerMock();
        representationControllerMock = new RepresentationControllerMock();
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
    describe('getBufferControllerType', () => {
        it('returns BufferController', () => {
            expect(bufferController.getBufferControllerType()).toBe('BufferController');
        });
    });

    describe('getStreamId', () => {
        it('returns the id of the stream', () => {
            expect(bufferController.getStreamId()).toBe(STREAM_ID);
        });
    });

    describe('without a buffer sink', () => {
        [
            { method: 'getRangeAt', args: [10], expected: null },
            { method: 'getAllRangesWithSafetyFactor', args: [10], expected: [] },
            { method: 'hasBufferAtTime', args: [10], expected: false },
            { method: 'getContinuousBufferTimeForTargetTime', args: [10], expected: NaN }
        ].forEach(({ method, args, expected }) => {
            it(`${method} returns ${expected}`, () => {
                expect(bufferController[method](...args)).toEqual(expected);
            });
        });

        it('updateBufferTimestampOffset resolves without a sink', async () => {
            await expect(bufferController.updateBufferTimestampOffset({ mseTimeOffset: 2 })).resolves.toBeUndefined();
        });

        it('updateAppendWindow resolves without a sink', async () => {
            await expect(bufferController.updateAppendWindow()).resolves.toBeUndefined();
        });

        it('clearBuffers resolves and reports the buffer level', async () => {
            const onBufferLevelUpdated = vi.fn();
            eventBus.on(Events.BUFFER_LEVEL_UPDATED, onBufferLevelUpdated);

            await bufferController.clearBuffers([{ start: 0, end: 10 }]);

            expect(onBufferLevelUpdated).toHaveBeenCalledWith(expect.objectContaining({ bufferLevel: 0 }));
        });

        it('pruneBuffer does nothing', () => {
            expect(() => bufferController.pruneBuffer()).not.toThrow();
        });

        describe('seek and switch preparation', () => {
            const avc = { mimeType: 'video/mp4', codecFamily: 'avc1', codecs: 'avc1.64001f' };
            const vp9 = { mimeType: 'video/webm', codecFamily: 'vp09', codecs: 'vp09.00.10.08' };

            it('prepareForPlaybackSeek resolves', async () => {
                expect(bufferController.getBuffer()).toBeUndefined();
                await expect(bufferController.prepareForPlaybackSeek()).resolves.toBeUndefined();
            });

            it('prepareForForceReplacementQualitySwitch resolves', async () => {
                const promise = bufferController.prepareForForceReplacementQualitySwitch(vp9, avc);

                await expect(promise).resolves.toBeUndefined();
            });

            it('prepareForReplacementTrackSwitch resolves', async () => {
                await expect(bufferController.prepareForReplacementTrackSwitch(vp9, avc)).resolves.toBeUndefined();
            });

            it('prepareForDefaultQualitySwitch does not reject', async () => {
                const results = await bufferController.prepareForDefaultQualitySwitch(vp9, avc);

                results.forEach((result) => expect(result.status).toBe('fulfilled'));
            });
        });
    });

    describe('pruneBuffer', () => {
        let buffer;
        let remove;

        async function createWithType(type) {
            bufferController.reset();
            bufferController = createUnderTest({ type });
            buffer = await createWithBufferSink();
            buffer.addRange({ start: 0, end: 100 });
            remove = vi.spyOn(buffer, 'remove');
        }

        beforeEach(() => {
            settings.update({ streaming: { buffer: { bufferToKeep: 20 } } });
            playbackControllerMock.setTime(100);
        });

        it('prunes the text buffer behind bufferToKeep for a dynamic stream', async () => {
            playbackControllerMock.setIsDynamic(true);
            textControllerMock.enableText(true);
            await createWithType('text');

            bufferController.pruneBuffer();

            expect(remove).toHaveBeenCalledOnce();
            expect(remove).toHaveBeenCalledWith(0, 80);
        });

        it('does not prune the text buffer of a dynamic stream while text is disabled', async () => {
            playbackControllerMock.setIsDynamic(true);
            textControllerMock.enableText(false);
            await createWithType('text');
            const onBufferLevelUpdated = vi.fn();
            eventBus.on(Events.BUFFER_LEVEL_UPDATED, onBufferLevelUpdated);

            bufferController.pruneBuffer();
            eventBus.off(Events.BUFFER_LEVEL_UPDATED, onBufferLevelUpdated);

            expect(remove).not.toHaveBeenCalled();
            expect(onBufferLevelUpdated).not.toHaveBeenCalled();
        });

        it('does not prune the text buffer of a static stream', async () => {
            playbackControllerMock.setIsDynamic(false);
            textControllerMock.enableText(true);
            await createWithType('text');

            bufferController.pruneBuffer();

            expect(remove).not.toHaveBeenCalled();
        });

        it('prunes the video buffer behind bufferToKeep for a static stream', async () => {
            playbackControllerMock.setIsDynamic(false);
            await createWithType('video');

            bufferController.pruneBuffer();

            expect(remove).toHaveBeenCalledOnce();
            expect(remove).toHaveBeenCalledWith(0, 80);
        });
    });

    describe('with a SourceBuffer', () => {
        // MediaSourceBufferMock reports updating for 500 ms after appendBuffer and remove, and SourceBufferSink
        // polls for the end of the update every 50 ms
        const UPDATE_DURATION = 600;
        let buffer;

        function createMediaChunk(overrides = {}) {
            return {
                streamId: STREAM_ID,
                bytes: new ArrayBuffer(8),
                segmentType: HTTPRequest.MEDIA_SEGMENT_TYPE,
                index: 0,
                start: 0,
                end: 4,
                endFragment: true,
                representation: { id: 'representationId', mediaInfo: { type: 'video' } },
                ...overrides
            };
        }

        async function appendMediaSegment(overrides) {
            eventBus.trigger(Events.MEDIA_FRAGMENT_LOADED, { chunk: createMediaChunk(overrides) });
            await vi.advanceTimersByTimeAsync(UPDATE_DURATION);
        }

        function onEvent(event) {
            const listener = vi.fn();
            eventBus.on(event, listener);
            return listener;
        }

        beforeEach(async () => {
            vi.useFakeTimers();
            buffer = await createWithBufferSink();
        });

        afterEach(() => {
            bufferController.reset();
            vi.useRealTimers();
        });

        describe('appending a media segment', () => {
            it('triggers BYTES_APPENDED_END_FRAGMENT once the append has completed', async () => {
                const onBytesAppended = onEvent(Events.BYTES_APPENDED_END_FRAGMENT);
                buffer.addRange({ start: 0, end: 4 });

                await appendMediaSegment({ index: 3, start: 8 });

                expect(onBytesAppended).toHaveBeenCalledWith(expect.objectContaining({
                    startTime: 8,
                    index: 3,
                    segmentType: HTTPRequest.MEDIA_SEGMENT_TYPE,
                    mediaType: TEST_TYPE,
                    representationId: 'representationId'
                }));
            });

            it('does not trigger BYTES_APPENDED_END_FRAGMENT for a partial chunk', async () => {
                const onBytesAppended = onEvent(Events.BYTES_APPENDED_END_FRAGMENT);

                await appendMediaSegment({ endFragment: false });

                expect(onBytesAppended).not.toHaveBeenCalled();
            });

            it('updates the buffer level from the buffered range at the current time', async () => {
                const onBufferLevelUpdated = onEvent(Events.BUFFER_LEVEL_UPDATED);
                playbackControllerMock.setTime(1);
                buffer.addRange({ start: 0, end: 4 });

                await appendMediaSegment();

                expect(bufferController.getBufferLevel()).toBe(3);
                expect(onBufferLevelUpdated).toHaveBeenCalledWith(expect.objectContaining({
                    mediaType: TEST_TYPE,
                    bufferLevel: 3
                }));
            });

            it('completes buffering once the last segment has been appended', async () => {
                vi.spyOn(playbackControllerMock, 'getTimeToStreamEnd').mockReturnValue(100);
                const onBufferingCompleted = onEvent(Events.BUFFERING_COMPLETED);
                bufferController.segmentRequestingCompleted(5);

                await appendMediaSegment({ index: 4 });
                expect(onBufferingCompleted).not.toHaveBeenCalled();

                await appendMediaSegment({ index: 5 });

                expect(onBufferingCompleted).toHaveBeenCalledOnce();
                expect(bufferController.getIsBufferingCompleted()).toBe(true);
            });

            it('does not complete buffering while the last requested segment has not been appended', async () => {
                vi.spyOn(playbackControllerMock, 'getTimeToStreamEnd').mockReturnValue(100);
                const onBufferingCompleted = onEvent(Events.BUFFERING_COMPLETED);
                await appendMediaSegment({ index: 4 });

                bufferController.segmentRequestingCompleted(5);

                expect(onBufferingCompleted).not.toHaveBeenCalled();
                expect(bufferController.getIsBufferingCompleted()).toBe(false);
            });

            it('does not complete buffering of a single segment period before the segment has been appended', () => {
                vi.spyOn(playbackControllerMock, 'getTimeToStreamEnd').mockReturnValue(100);
                const onBufferingCompleted = onEvent(Events.BUFFERING_COMPLETED);

                bufferController.segmentRequestingCompleted(0);

                expect(onBufferingCompleted).not.toHaveBeenCalled();
            });

            it('completes buffering when the buffer reaches the end of the period', async () => {
                vi.spyOn(playbackControllerMock, 'getTimeToStreamEnd').mockReturnValue(4);
                buffer.addRange({ start: 0, end: 4 });

                await appendMediaSegment({ index: 0 });

                expect(bufferController.getIsBufferingCompleted()).toBe(true);
            });

            it('triggers VIDEO_CHUNK_RECEIVED only for video chunks', async () => {
                const onVideoChunk = onEvent(Events.VIDEO_CHUNK_RECEIVED);

                await appendMediaSegment({ representation: { id: 'audio', mediaInfo: { type: 'audio' } } });

                expect(onVideoChunk).not.toHaveBeenCalled();
            });
        });

        describe('seek target', () => {
            beforeEach(() => {
                vi.spyOn(playbackControllerMock, 'seek');
                vi.spyOn(playbackControllerMock, 'getTimeToStreamEnd').mockReturnValue(100);
            });

            function setSegmentDuration(segmentDuration) {
                representationControllerMock.getCurrentRepresentation = () => ({ segmentDuration });
            }

            it('seeks to the start of the appended range when it starts after the seek target', async () => {
                setSegmentDuration(2);
                buffer.addRange({ start: 10.5, end: 14 });
                bufferController.setSeekTarget(10);

                await appendMediaSegment({ start: 10.5 });

                expect(playbackControllerMock.seek).toHaveBeenCalledWith(10.5, false, true);
            });

            it('does not seek when the current time and the seek target are in the same range', async () => {
                setSegmentDuration(2);
                playbackControllerMock.setTime(10);
                buffer.addRange({ start: 9, end: 14 });
                bufferController.setSeekTarget(11);

                await appendMediaSegment();

                expect(playbackControllerMock.seek).not.toHaveBeenCalled();
            });

            it('seeks to the seek target when the current time is decorrelated and the fix is enabled', async () => {
                settings.update({ streaming: { buffer: { enableSeekDecorrelationFix: true } } });
                setSegmentDuration(2);
                playbackControllerMock.setTime(50);
                buffer.addRange({ start: 9.8, end: 14 });
                bufferController.setSeekTarget(10);

                await appendMediaSegment();

                expect(playbackControllerMock.seek).toHaveBeenCalledWith(10, false, true);
            });

            it('does not seek after playback has started', async () => {
                setSegmentDuration(2);
                buffer.addRange({ start: 10.5, end: 14 });
                bufferController.setSeekTarget(10);
                eventBus.trigger(MediaPlayerEvents.PLAYBACK_PLAYING);

                await appendMediaSegment();

                expect(playbackControllerMock.seek).not.toHaveBeenCalled();
            });
        });

        describe('QuotaExceededError', () => {
            function failNextAppendWithQuotaExceeded() {
                vi.spyOn(buffer, 'appendBuffer').mockImplementationOnce(() => {
                    throw Object.assign(new Error('QuotaExceededError'), { code: 22 });
                });
            }

            it('lowers the buffer targets to 80 % of the buffered time', async () => {
                buffer.addRange({ start: 0, end: 50 });
                failNextAppendWithQuotaExceeded();

                await appendMediaSegment();

                // criticalBufferLevel = 50 * 0.8 = 40, bufferToKeep = 0.2 * 40 = 8, ahead = (40 - 8) * 0.9
                expect(settings.get().streaming.buffer).toEqual(expect.objectContaining({
                    bufferToKeep: 8,
                    bufferTimeAtTopQuality: 28.8,
                    bufferTimeAtTopQualityLongForm: 28.8
                }));
            });

            it('triggers QUOTA_EXCEEDED and prunes the buffer behind the current time', async () => {
                const onQuotaExceeded = onEvent(Events.QUOTA_EXCEEDED);
                const remove = vi.spyOn(buffer, 'remove');
                playbackControllerMock.setTime(45);
                buffer.addRange({ start: 0, end: 50 });
                failNextAppendWithQuotaExceeded();

                await appendMediaSegment({ start: 50 });

                expect(onQuotaExceeded).toHaveBeenCalledWith(expect.objectContaining({
                    criticalBufferLevel: 40,
                    quotaExceededTime: 50
                }));
                // bufferToKeep has been lowered to 8
                expect(remove).toHaveBeenCalledWith(0, 37);
            });

            it('reports hasEnoughSpaceToAppend as false in BUFFER_CLEARED while the buffer is still too full', async () => {
                const onBufferCleared = onEvent(Events.BUFFER_CLEARED);
                playbackControllerMock.setTime(45);
                buffer.addRange({ start: 0, end: 50 });
                failNextAppendWithQuotaExceeded();

                await appendMediaSegment({ start: 50 });
                await vi.advanceTimersByTimeAsync(UPDATE_DURATION);

                // MediaSourceBufferMock does not drop the removed range, so the buffered time stays at 50 s
                expect(onBufferCleared).toHaveBeenCalledWith(expect.objectContaining({
                    from: 0,
                    to: 37,
                    hasEnoughSpaceToAppend: false,
                    quotaExceeded: true
                }));
            });

            it('does not trigger QUOTA_EXCEEDED for other append errors while there is space', async () => {
                const onQuotaExceeded = onEvent(Events.QUOTA_EXCEEDED);
                vi.spyOn(buffer, 'appendBuffer').mockImplementationOnce(() => {
                    throw Object.assign(new Error('other'), { code: 1 });
                });

                await appendMediaSegment();

                expect(onQuotaExceeded).not.toHaveBeenCalled();
            });
        });

        describe('buffer state', () => {
            beforeEach(() => {
                playbackControllerMock.setTime(10);
            });

            it('triggers BUFFER_EMPTY when playback stalls with less than stallThreshold buffered', () => {
                const onStateChanged = onEvent(Events.BUFFER_LEVEL_STATE_CHANGED);
                const onBufferEmpty = onEvent(Events.BUFFER_EMPTY);

                eventBus.trigger(MediaPlayerEvents.PLAYBACK_STALLED);

                expect(onStateChanged).toHaveBeenCalledWith(
                    expect.objectContaining({ state: MetricsConstants.BUFFER_EMPTY })
                );
                expect(onBufferEmpty).toHaveBeenCalledOnce();
            });

            it('triggers BUFFER_LOADED when more than stallThreshold is buffered', () => {
                const onBufferLoaded = onEvent(Events.BUFFER_LOADED);
                buffer.addRange({ start: 9, end: 20 });

                eventBus.trigger(MediaPlayerEvents.PLAYBACK_PROGRESS);

                expect(onBufferLoaded).toHaveBeenCalledOnce();
            });

            it('triggers a state only once while it does not change', () => {
                const onStateChanged = onEvent(Events.BUFFER_LEVEL_STATE_CHANGED);
                buffer.addRange({ start: 9, end: 20 });

                eventBus.trigger(MediaPlayerEvents.PLAYBACK_PROGRESS);
                eventBus.trigger(MediaPlayerEvents.PLAYBACK_TIME_UPDATED);
                eventBus.trigger(MediaPlayerEvents.PLAYBACK_RATE_CHANGED);

                expect(onStateChanged).toHaveBeenCalledOnce();
            });

            it('does not trigger BUFFER_EMPTY before playback has started', () => {
                const onBufferEmpty = onEvent(Events.BUFFER_EMPTY);
                playbackControllerMock.setTime(0);

                eventBus.trigger(MediaPlayerEvents.PLAYBACK_STALLED);

                expect(onBufferEmpty).not.toHaveBeenCalled();
            });

            it('reports BUFFER_LOADED with an empty buffer once buffering is completed', () => {
                const onBufferLoaded = onEvent(Events.BUFFER_LOADED);
                bufferController.setIsBufferingCompleted(true);

                eventBus.trigger(MediaPlayerEvents.PLAYBACK_STALLED);

                expect(onBufferLoaded).toHaveBeenCalledOnce();
            });

            it('uses the lowLatencyStallThreshold in low latency mode', () => {
                const onBufferEmpty = onEvent(Events.BUFFER_EMPTY);
                settings.update({ streaming: { buffer: { stallThreshold: 0.3, lowLatencyStallThreshold: 2 } } });
                playbackControllerMock.setLowLatencyModeEnabled(true);
                buffer.addRange({ start: 9, end: 11 });

                eventBus.trigger(MediaPlayerEvents.PLAYBACK_PROGRESS);

                expect(onBufferEmpty).toHaveBeenCalledOnce();
            });
        });

        describe('hasBufferAtTime', () => {
            it.each([
                [5, true],
                [15, false]
            ])('returns %s -> %s for the buffered range 0 - 10', (time, expected) => {
                buffer.addRange({ start: 0, end: 10 });

                expect(bufferController.hasBufferAtTime(time)).toBe(expected);
            });
        });

        describe('getContinuousBufferTimeForTargetTime', () => {
            it.each([
                [5, 20],
                [22, NaN]
            ])('returns %s -> %s for the buffered ranges 0 - 20 and 25 - 30', (targetTime, expected) => {
                buffer.addRange({ start: 0, end: 20 });
                buffer.addRange({ start: 25, end: 30 });

                expect(bufferController.getContinuousBufferTimeForTargetTime(targetTime)).toBe(expected);
            });
        });

        describe('background pruning', () => {
            let remove;

            function tickWallclock() {
                eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED);
            }

            beforeEach(() => {
                settings.update({
                    streaming: {
                        wallclockTimeUpdateInterval: 1000,
                        buffer: { bufferPruningInterval: 2, bufferToKeep: 20 }
                    }
                });
                remove = vi.spyOn(buffer, 'remove');
                buffer.addRange({ start: 0, end: 10 });
                buffer.addRange({ start: 10, end: 40 });
                playbackControllerMock.setTime(35);
            });

            it('removes the buffer behind currentTime - bufferToKeep once per bufferPruningInterval', () => {
                tickWallclock();
                expect(remove).not.toHaveBeenCalled();

                tickWallclock();

                expect(remove).toHaveBeenCalledWith(0, 10);
            });

            it('keeps the whole segment that is played at the current time', () => {
                currentTimeRequest = { startTime: 5 };

                tickWallclock();
                tickWallclock();

                expect(remove).toHaveBeenCalledWith(0, 5);
            });

            it('does not prune a live stream before playback has started', () => {
                playbackControllerMock.setTime(0);
                playbackControllerMock.setIsDynamic(true);

                tickWallclock();
                tickWallclock();

                expect(remove).not.toHaveBeenCalled();
            });

            it('does not prune once buffering is completed', () => {
                bufferController.setIsBufferingCompleted(true);

                tickWallclock();
                tickWallclock();

                expect(remove).not.toHaveBeenCalled();
            });
        });

        describe('clearBuffers', () => {
            it('removes the ranges one after the other and triggers BUFFER_CLEARED after the last one', async () => {
                const onBufferCleared = onEvent(Events.BUFFER_CLEARED);
                const remove = vi.spyOn(buffer, 'remove');
                buffer.addRange({ start: 0, end: 30 });

                const cleared = bufferController.clearBuffers([{ start: 0, end: 5 }, { start: 20, end: 30 }]);
                expect(bufferController.getIsPruningInProgress()).toBe(true);
                await vi.advanceTimersByTimeAsync(2 * UPDATE_DURATION);
                await cleared;

                expect(remove.mock.calls).toEqual([[0, 5], [20, 30]]);
                expect(onBufferCleared).toHaveBeenCalledOnce();
                expect(onBufferCleared).toHaveBeenCalledWith(expect.objectContaining({ from: 20, to: 30 }));
                expect(bufferController.getIsPruningInProgress()).toBe(false);
            });

            it('marks buffering as not completed when it removes buffer ahead of the current time', async () => {
                bufferController.setIsBufferingCompleted(true);
                buffer.addRange({ start: 0, end: 30 });

                bufferController.clearBuffers([{ start: 20, end: 30 }]);

                expect(bufferController.getIsBufferingCompleted()).toBe(false);
            });

            it('halts pruning when nothing is buffered', async () => {
                const remove = vi.spyOn(buffer, 'remove');

                bufferController.clearBuffers([{ start: 0, end: 5 }]);

                expect(remove).not.toHaveBeenCalled();
                expect(bufferController.getIsPruningInProgress()).toBe(false);
            });
        });

        describe('pruneAllSafely', () => {
            it('removes the ranges outside the buffer to keep around the current time', async () => {
                const remove = vi.spyOn(buffer, 'remove');
                settings.update({ streaming: { buffer: { bufferToKeep: 20, bufferTimeAtTopQuality: 30 } } });
                buffer.addRange({ start: 0, end: 100 });

                const pruned = bufferController.pruneAllSafely();
                await vi.advanceTimersByTimeAsync(2 * UPDATE_DURATION);
                await pruned;

                expect(remove).toHaveBeenCalledWith(0, expect.any(Number));
            });

            it('resolves and reports the buffer level when there is nothing to prune', async () => {
                const onBufferLevelUpdated = onEvent(Events.BUFFER_LEVEL_UPDATED);

                await bufferController.pruneAllSafely();

                expect(onBufferLevelUpdated).toHaveBeenCalledOnce();
            });
        });

        describe('switch preparation', () => {
            const OLD_REPRESENTATION = { mimeType: 'video/mp4', codecs: 'avc1.4d401f', codecFamily: 'avc1', mseTimeOffset: 1 };
            const NEW_REPRESENTATION = { mimeType: 'video/mp4', codecs: 'hvc1.1.6.L93.B0', codecFamily: 'hvc1', mseTimeOffset: 5 };

            async function settle(promise) {
                await vi.advanceTimersByTimeAsync(UPDATE_DURATION);
                return promise;
            }

            beforeEach(() => {
                buffer.changeType = vi.fn();
            });

            ['prepareForDefaultQualitySwitch', 'prepareForFastQualitySwitch', 'prepareForAbandonQualitySwitch']
                .forEach((method) => {
                    it(`${method} aborts the buffer, sets the timestamp offset and changes the codec`, async () => {
                        await settle(bufferController[method](NEW_REPRESENTATION, OLD_REPRESENTATION));

                        expect(buffer.aborted).toBe(true);
                        expect(buffer.timestampOffset).toBe(5);
                        expect(buffer.changeType).toHaveBeenCalledWith('video/mp4;codecs="hvc1.1.6.L93.B0"');
                    });
                });

            [
                {
                    description: 'the codec family stays the same',
                    newRepresentation: { ...NEW_REPRESENTATION, codecFamily: 'avc1' },
                    buffer: {}
                },
                { description: 'useChangeType is disabled', newRepresentation: NEW_REPRESENTATION, buffer: { useChangeType: false } },
                { description: 'a representation is missing', newRepresentation: undefined, buffer: {} }
            ].forEach(({ description, newRepresentation, buffer: bufferSettings }) => {
                it(`does not change the codec when ${description}`, async () => {
                    settings.update({ streaming: { buffer: bufferSettings } });

                    await settle(
                        bufferController.prepareForDefaultQualitySwitch(newRepresentation, OLD_REPRESENTATION)
                    );

                    expect(buffer.changeType).not.toHaveBeenCalled();
                });
            });

            it('does not change the codec when the platform does not support changeType', async () => {
                bufferController.reset();
                bufferController = createUnderTest({ capabilities: { supportsChangeType: () => false } });
                buffer = await createWithBufferSink();
                buffer.changeType = vi.fn();

                await settle(bufferController.prepareForDefaultQualitySwitch(NEW_REPRESENTATION, OLD_REPRESENTATION));

                expect(buffer.changeType).not.toHaveBeenCalled();
            });

            it('changes the codec to the one of the dependent representation of an enhancement representation', async () => {
                const enhancement = {
                    ...NEW_REPRESENTATION,
                    dependentRepresentation: { mimeType: 'video/mp4', codecs: 'avc1.640028' }
                };

                await settle(bufferController.prepareForDefaultQualitySwitch(enhancement, { ...OLD_REPRESENTATION, codecFamily: 'lvc1' }));

                expect(buffer.changeType).toHaveBeenCalledWith('video/mp4;codecs="avc1.640028"');
            });

            [
                'prepareForForceReplacementQualitySwitch',
                'prepareForReplacementTrackSwitch'
            ].forEach((method) => {
                it(`${method} prunes the buffer and marks buffering as not completed`, async () => {
                    const remove = vi.spyOn(buffer, 'remove');
                    buffer.addRange({ start: 0, end: 100 });
                    bufferController.setIsBufferingCompleted(true);

                    const prepared = bufferController[method](NEW_REPRESENTATION, OLD_REPRESENTATION);
                    await vi.advanceTimersByTimeAsync(3 * UPDATE_DURATION);
                    await prepared;

                    expect(buffer.aborted).toBe(true);
                    expect(remove).toHaveBeenCalled();
                    expect(buffer.changeType).toHaveBeenCalledOnce();
                    expect(bufferController.getIsBufferingCompleted()).toBe(false);
                });
            });

            it('prepareForNonReplacementTrackSwitch changes the codec without aborting or pruning', async () => {
                const remove = vi.spyOn(buffer, 'remove');
                buffer.addRange({ start: 0, end: 100 });

                await settle(
                    bufferController.prepareForNonReplacementTrackSwitch(NEW_REPRESENTATION, OLD_REPRESENTATION)
                );

                expect(buffer.changeType).toHaveBeenCalledOnce();
                expect(buffer.aborted).toBe(false);
                expect(remove).not.toHaveBeenCalled();
            });

            it('prepareForPlaybackSeek aborts the buffer and marks buffering as not completed', async () => {
                bufferController.setIsBufferingCompleted(true);

                await settle(bufferController.prepareForPlaybackSeek());

                expect(buffer.aborted).toBe(true);
                expect(bufferController.getIsBufferingCompleted()).toBe(false);
            });
        });

        describe('updateAppendWindow', () => {
            it('sets the append window to the period boundaries', async () => {
                streamInfo.start = 10;
                streamInfo.duration = 20;

                await bufferController.updateAppendWindow();

                expect(buffer.appendWindowStart).toBeCloseTo(9.9);
                expect(buffer.appendWindowEnd).toBeCloseTo(30.01);
            });

            it('keeps the append window once buffering is completed', async () => {
                streamInfo.start = 10;
                streamInfo.duration = 20;
                bufferController.setIsBufferingCompleted(true);

                await bufferController.updateAppendWindow();

                expect(buffer.appendWindowEnd).not.toBeCloseTo(30.01);
            });
        });

        describe('reusing the SourceBuffer of the previous period', () => {
            async function createForNextPeriod(oldRepresentation) {
                const previousSink = bufferController.getBuffer();
                const nextController = createUnderTest({ streamInfo: { id: 'NEXT_STREAM', manifestInfo: { duration: 300 } } });
                nextController.initialize(mediaSourceMock);
                representationControllerMock.getCurrentRepresentation = () => ({
                    mimeType: 'video/mp4',
                    codecs: 'hvc1.1.6.L93.B0',
                    codecFamily: 'hvc1',
                    mseTimeOffset: 7
                });
                const created = nextController.createBufferSink(
                    { ...MEDIA_INFO, type: 'video' },
                    new Map([['video', previousSink]]),
                    oldRepresentation
                );
                await vi.advanceTimersByTimeAsync(UPDATE_DURATION);
                await created;
                return nextController;
            }

            it('appends to the existing SourceBuffer instead of creating a new one', async () => {
                const nextController = await createForNextPeriod();

                expect(mediaSourceMock.buffers).toEqual([buffer]);
                expect(nextController.getBuffer().getBuffer()).toBe(buffer);
                nextController.reset(false, true);
            });

            it('aborts the buffer, sets the timestamp offset and changes the codec of the new period', async () => {
                buffer.changeType = vi.fn();

                const nextController = await createForNextPeriod({
                    mimeType: 'video/mp4',
                    codecs: 'avc1.4d401f',
                    codecFamily: 'avc1'
                });

                expect(buffer.aborted).toBe(true);
                expect(buffer.timestampOffset).toBe(7);
                expect(buffer.changeType).toHaveBeenCalledWith('video/mp4;codecs="hvc1.1.6.L93.B0"');
                nextController.reset(false, true);
            });
        });

        describe('seek target of a text buffer', () => {
            it('is dropped without seeking', async () => {
                bufferController.reset();
                bufferController = createUnderTest({ type: 'text' });
                buffer = await createWithBufferSink();
                vi.spyOn(playbackControllerMock, 'seek');
                vi.spyOn(playbackControllerMock, 'getTimeToStreamEnd').mockReturnValue(100);
                representationControllerMock.getCurrentRepresentation = () => ({ segmentDuration: 2 });
                buffer.addRange({ start: 10.5, end: 14 });
                bufferController.setSeekTarget(10);

                await appendMediaSegment({ start: 10.5 });

                expect(playbackControllerMock.seek).not.toHaveBeenCalled();
            });
        });

        describe('unintended removal', () => {
            it('triggers SEEK_TARGET with the start of the removed range', async () => {
                const onSeekTarget = onEvent(Events.SEEK_TARGET);
                buffer.addRange({ start: 0, end: 30 });
                vi.spyOn(bufferController.getBuffer(), 'remove').mockResolvedValueOnce({ from: 5, to: 10, unintended: true });

                bufferController.clearBuffers([{ start: 5, end: 10 }]);
                await vi.advanceTimersByTimeAsync(0);

                expect(onSeekTarget).toHaveBeenCalledWith(expect.objectContaining({ time: 5 }));
            });
        });

        describe('reset', () => {
            it('keeps the SourceBuffer when keepBuffers is set', () => {
                bufferController.reset(false, true);

                expect(buffer.aborted).toBe(false);
                expect(mediaSourceMock.buffers).toContain(buffer);
            });

            it('removes the SourceBuffer from the MediaSource', async () => {
                bufferController.reset(false, false);
                await vi.advanceTimersByTimeAsync(0);

                expect(mediaSourceMock.buffers).not.toContain(buffer);
            });
        });
    });

    describe('prebuffering', () => {
        function createChunk(segmentType, start) {
            return {
                streamId: STREAM_ID,
                bytes: new ArrayBuffer(8),
                segmentType,
                start,
                end: start + 4,
                endFragment: true,
                index: start / 4,
                representation: { id: 'representationId', mediaInfo: { type: 'video' } }
            };
        }

        beforeEach(async () => {
            bufferController.initialize(null);
            await bufferController.createBufferSink(MEDIA_INFO);
        });

        it('buffers into a PreBufferSink when there is no MediaSource', () => {
            expect(typeof bufferController.getBuffer().discharge).toBe('function');
        });

        it('reports the buffer level relative to the seek target', async () => {
            vi.useFakeTimers();
            bufferController.setSeekTarget(4);

            eventBus.trigger(Events.MEDIA_FRAGMENT_LOADED, { chunk: createChunk(HTTPRequest.MEDIA_SEGMENT_TYPE, 4) });
            await vi.advanceTimersByTimeAsync(0);
            vi.useRealTimers();

            expect(bufferController.getBufferLevel()).toBe(4);
        });

        it('updates the buffer level once per appended chunk', async () => {
            vi.useFakeTimers();
            const onBufferLevelUpdated = vi.fn();
            eventBus.on(Events.BUFFER_LEVEL_UPDATED, onBufferLevelUpdated);

            eventBus.trigger(Events.MEDIA_FRAGMENT_LOADED, {
                chunk: { ...createChunk(HTTPRequest.MEDIA_SEGMENT_TYPE, 0), endFragment: false }
            });
            await vi.advanceTimersByTimeAsync(0);
            vi.useRealTimers();

            expect(onBufferLevelUpdated).toHaveBeenCalledOnce();
        });

        it('triggers BYTES_APPENDED_END_FRAGMENT once the last chunk of a segment is appended', async () => {
            vi.useFakeTimers();
            const onBytesAppended = vi.fn();
            eventBus.on(Events.BYTES_APPENDED_END_FRAGMENT, onBytesAppended);

            eventBus.trigger(Events.MEDIA_FRAGMENT_LOADED, { chunk: createChunk(HTTPRequest.MEDIA_SEGMENT_TYPE, 0) });
            await vi.advanceTimersByTimeAsync(0);
            vi.useRealTimers();

            expect(onBytesAppended).toHaveBeenCalledOnce();
            expect(onBytesAppended).toHaveBeenCalledWith(expect.objectContaining({ startTime: 0 }));
        });

        it('appends the prebuffered segments to the SourceBuffer of the new MediaSource on discharge', async () => {
            vi.useFakeTimers();
            const initChunk = createChunk(HTTPRequest.INIT_SEGMENT_TYPE, 0);
            const mediaChunk = createChunk(HTTPRequest.MEDIA_SEGMENT_TYPE, 0);
            eventBus.trigger(Events.INIT_FRAGMENT_LOADED, { chunk: initChunk });
            eventBus.trigger(Events.MEDIA_FRAGMENT_LOADED, { chunk: mediaChunk });

            await bufferController.setMediaSource(mediaSourceMock, MEDIA_INFO);
            const appendBuffer = vi.spyOn(mediaSourceMock.buffers[0], 'appendBuffer');
            bufferController.dischargePreBuffer();
            await vi.advanceTimersByTimeAsync(2000);
            vi.useRealTimers();

            expect(appendBuffer).toHaveBeenCalledTimes(2);
            expect(typeof bufferController.getBuffer().discharge).toBe('undefined');
        });
    });

    describe('text buffer', () => {
        it('does not update the buffer level while text is disabled', async () => {
            bufferController = createUnderTest({ type: 'text' });
            bufferController.initialize(mediaSourceMock);
            const onBufferLevelUpdated = vi.fn();
            eventBus.on(Events.BUFFER_LEVEL_UPDATED, onBufferLevelUpdated);

            eventBus.trigger(MediaPlayerEvents.PLAYBACK_PROGRESS);

            expect(onBufferLevelUpdated).not.toHaveBeenCalled();
        });
    });
});
