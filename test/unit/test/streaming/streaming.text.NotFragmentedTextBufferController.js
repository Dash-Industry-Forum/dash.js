import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import NotFragmentedTextBufferController from '../../../../src/streaming/text/NotFragmentedTextBufferController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Errors from '../../../../src/core/errors/Errors.js';
import MediaSourceMock from '../../mocks/MediaSourceMock.js';

describe('NotFragmentedTextBufferController', () => {
    const TEST_TYPE = 'text';
    const STREAM_ID = 'id';
    const MEDIA_INFO = { isFragmented: false, codec: '' };
    const FILTER = { streamId: STREAM_ID, mediaType: TEST_TYPE };

    let context;
    let eventBus;
    let mediaSourceMock;

    // Creates the controller and initializes it with the MediaSource mock
    function createUnderTest(overrides = {}) {
        const controller = NotFragmentedTextBufferController(context).create({
            streamInfo: { id: STREAM_ID },
            type: TEST_TYPE,
            errHandler: { error: vi.fn() },
            ...overrides
        });
        controller.initialize(mediaSourceMock);
        return controller;
    }

    function createChunk(representationId) {
        return { streamId: STREAM_ID, bytes: new ArrayBuffer(4), representation: { id: representationId } };
    }

    async function createWithBufferSink() {
        const controller = createUnderTest();
        await controller.createBufferSink(MEDIA_INFO);
        return controller;
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        mediaSourceMock = new MediaSourceMock();
        // SourceBufferSink polls the buffer with setInterval and the buffer mock finishes updates with setTimeout
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('initialize', () => {
        it('sets the media source that getMediaSource returns', () => {
            const controller = createUnderTest();

            const source = controller.getMediaSource();

            expect(source).toBe(mediaSourceMock);
        });
    });

    describe('createBufferSink', () => {
        it('creates the buffer sink that getBuffer returns', async () => {
            const controller = createUnderTest();

            const sink = await controller.createBufferSink(MEDIA_INFO);

            expect(sink).toBeDefined();
            expect(sink).not.toBeNull();
            expect(controller.getBuffer()).toBe(sink);
        });
    });

    describe('getType', () => {
        it('returns the type given in the config', () => {
            const controller = createUnderTest();

            const type = controller.getType();

            expect(type).toBe(TEST_TYPE);
        });
    });

    describe('getBuffer', () => {
        it('returns the sink that wraps the source buffer added to the media source', async () => {
            const controller = await createWithBufferSink();

            const buffer = controller.getBuffer().getBuffer();

            expect(buffer).toBe(mediaSourceMock.buffers[0]);
        });
    });

    describe('getBufferLevel', () => {
        it('returns 0', () => {
            const controller = createUnderTest();

            const bufferLevel = controller.getBufferLevel();

            expect(bufferLevel).toBe(0);
        });
    });

    describe('getIsBufferingCompleted', () => {
        it('returns false after creation', () => {
            const controller = createUnderTest();

            const isBufferingCompleted = controller.getIsBufferingCompleted();

            expect(isBufferingCompleted).toBe(false);
        });
    });

    describe('reset', () => {
        it('aborts the source buffer', async () => {
            const controller = await createWithBufferSink();
            const buffer = mediaSourceMock.buffers[0];

            controller.reset();

            expect(buffer.aborted).toBe(true);
        });

        it('removes the source buffer from the media source', async () => {
            const controller = await createWithBufferSink();

            controller.reset();

            expect(mediaSourceMock.buffers[0]).toBeUndefined();
        });

        it('does not abort the source buffer when reset after an error', async () => {
            const controller = await createWithBufferSink();
            const buffer = mediaSourceMock.buffers[0];

            controller.reset('error');

            expect(buffer.aborted).toBe(false);
        });

        it('keeps the source buffer in the media source when reset after an error', async () => {
            const controller = await createWithBufferSink();
            const buffer = mediaSourceMock.buffers[0];

            controller.reset('error');

            expect(mediaSourceMock.buffers[0]).toBe(buffer);
        });
    });

    describe('getBufferControllerType', () => {
        it('returns NotFragmentedTextBufferController', () => {
            const controller = createUnderTest();

            expect(controller.getBufferControllerType()).toBe('NotFragmentedTextBufferController');
        });
    });

    describe('getStreamId', () => {
        it('returns the id of the stream given in the config', () => {
            const controller = createUnderTest();

            expect(controller.getStreamId()).toBe(STREAM_ID);
        });
    });

    describe('setMediaSource', () => {
        it('replaces the media source that getMediaSource returns', () => {
            const controller = createUnderTest();
            const otherMediaSource = new MediaSourceMock();

            controller.setMediaSource(otherMediaSource);

            expect(controller.getMediaSource()).toBe(otherMediaSource);
        });
    });

    describe('methods without buffer management', () => {
        // The whole file is appended at once and never pruned, so these methods report a complete buffer
        [
            { method: 'getIsPruningInProgress', expected: false },
            { method: 'getRangeAt', expected: null },
            { method: 'hasBufferAtTime', expected: true },
            { method: 'getAllRangesWithSafetyFactor', expected: [] },
            { method: 'getContinuousBufferTimeForTargetTime', expected: Number.POSITIVE_INFINITY },
            { method: 'dischargePreBuffer', expected: undefined },
            { method: 'pruneBuffer', expected: undefined },
            { method: 'setSeekTarget', expected: undefined },
            { method: 'segmentRequestingCompleted', expected: undefined }
        ].forEach(({ method, expected }) => {
            it(`${method} returns ${String(expected)}`, () => {
                const controller = createUnderTest();

                const result = controller[method](10);

                expect(result).toEqual(expected);
            });
        });

        [
            'clearBuffers',
            'updateBufferTimestampOffset',
            'prepareForPlaybackSeek',
            'updateAppendWindow',
            'pruneAllSafely'
        ].forEach(method => {
            it(`${method} resolves without touching the source buffer`, async () => {
                const controller = await createWithBufferSink();
                const buffer = mediaSourceMock.buffers[0];

                await expect(controller[method]()).resolves.toBeUndefined();

                expect(buffer.chunk).toBeNull();
                expect(buffer.aborted).toBe(false);
            });
        });
    });

    describe('with a stubbed buffer sink', () => {
        let sink;
        let sinkConfigs;

        function createSinkStub(buffer) {
            return {
                initializeForFirstUse: vi.fn(),
                getBuffer: vi.fn(() => buffer),
                append: vi.fn(),
                abort: vi.fn(),
                reset: vi.fn()
            };
        }

        beforeEach(() => {
            sinkConfigs = [];
            sink = createSinkStub(null);
            FactoryMaker.extend('SourceBufferSink', (sinkConfig) => {
                sinkConfigs.push(sinkConfig);
                return sink;
            }, false, context);
        });

        describe('createBufferSink', () => {
            it('creates the sink for the media source and the text controller and initializes it for the media info', async () => {
                const textController = { getTextSourceBuffer: vi.fn() };
                const controller = createUnderTest({ textController });

                const result = await controller.createBufferSink(MEDIA_INFO);

                expect(result).toBe(sink);
                expect(sinkConfigs).toEqual([{ mediaSource: mediaSourceMock, textController, eventBus }]);
                expect(sink.initializeForFirstUse).toHaveBeenCalledWith(MEDIA_INFO);
            });

            it('initializes the text source buffer only for the first sink', async () => {
                const textSourceBuffer = { initialize: vi.fn() };
                sink = createSinkStub(textSourceBuffer);
                const controller = createUnderTest();

                await controller.createBufferSink(MEDIA_INFO);
                await controller.createBufferSink(MEDIA_INFO);

                expect(textSourceBuffer.initialize).toHaveBeenCalledOnce();
            });

            it('resolves with the sink when the buffer has no initialize function', async () => {
                sink = createSinkStub({});
                const controller = createUnderTest();

                const result = await controller.createBufferSink(MEDIA_INFO);

                expect(result).toBe(sink);
            });

            it('reports an unsupported media source type and rejects when the sink cannot be initialized', async () => {
                const error = new Error('not supported');
                sink.initializeForFirstUse.mockImplementation(() => {
                    throw error;
                });
                const errHandler = { error: vi.fn() };
                const controller = createUnderTest({ errHandler });

                await expect(controller.createBufferSink(MEDIA_INFO)).rejects.toBe(error);

                expect(errHandler.error).toHaveBeenCalledOnce();
                expect(errHandler.error).toHaveBeenCalledWith(expect.objectContaining({
                    code: Errors.MEDIASOURCE_TYPE_UNSUPPORTED_CODE,
                    message: Errors.MEDIASOURCE_TYPE_UNSUPPORTED_MESSAGE + TEST_TYPE
                }));
            });
        });

        describe('reset', () => {
            it('aborts and resets the sink and drops it', async () => {
                const controller = await createWithBufferSink();

                controller.reset();

                expect(sink.abort).toHaveBeenCalledOnce();
                expect(sink.reset).toHaveBeenCalledOnce();
                expect(controller.getBuffer()).toBeNull();
            });

            it('keeps the sink when reset after an error', async () => {
                const controller = await createWithBufferSink();

                controller.reset(true);

                expect(sink.abort).not.toHaveBeenCalled();
                expect(sink.reset).not.toHaveBeenCalled();
                expect(controller.getBuffer()).toBe(sink);
            });

            it('does not fail when no sink was created', () => {
                const controller = createUnderTest();

                expect(() => controller.reset()).not.toThrow();
            });

            it('stops handling loaded init fragments', async () => {
                const controller = await createWithBufferSink();
                controller.reset(true);

                eventBus.trigger(Events.INIT_FRAGMENT_LOADED, { chunk: createChunk('rep1') }, FILTER);

                expect(sink.append).not.toHaveBeenCalled();
            });
        });

        describe('INIT_FRAGMENT_LOADED handler', () => {
            it('appends the chunk, caches it and completes the buffering', async () => {
                const onBufferingCompleted = vi.fn();
                eventBus.on(Events.BUFFERING_COMPLETED, onBufferingCompleted);
                const controller = await createWithBufferSink();
                const chunk = createChunk('rep1');

                eventBus.trigger(Events.INIT_FRAGMENT_LOADED, { chunk }, FILTER);

                expect(sink.append).toHaveBeenCalledWith(chunk);
                expect(controller.appendInitSegmentFromCache('rep1')).toBe(true);
                expect(controller.getIsBufferingCompleted()).toBe(true);
                expect(onBufferingCompleted).toHaveBeenCalledOnce();
                expect(onBufferingCompleted).toHaveBeenCalledWith(expect.objectContaining(FILTER));
            });

            it('ignores further init fragments once the buffering is completed', async () => {
                await createWithBufferSink();
                eventBus.trigger(Events.INIT_FRAGMENT_LOADED, { chunk: createChunk('rep1') }, FILTER);

                eventBus.trigger(Events.INIT_FRAGMENT_LOADED, { chunk: createChunk('rep2') }, FILTER);

                expect(sink.append).toHaveBeenCalledOnce();
            });

            it('appends the init fragment of the new track after a track switch', async () => {
                const controller = await createWithBufferSink();
                eventBus.trigger(Events.INIT_FRAGMENT_LOADED, { chunk: createChunk('rep1') }, FILTER);
                const newChunk = createChunk('rep2');

                await controller.prepareForReplacementTrackSwitch();
                eventBus.trigger(Events.INIT_FRAGMENT_LOADED, { chunk: newChunk }, FILTER);

                expect(sink.append).toHaveBeenCalledTimes(2);
                expect(sink.append).toHaveBeenLastCalledWith(newChunk);
            });

            [
                { title: 'another stream', filter: { streamId: 'otherStream', mediaType: TEST_TYPE } },
                { title: 'another media type', filter: { streamId: STREAM_ID, mediaType: 'video' } }
            ].forEach(({ title, filter }) => {
                it(`ignores init fragments of ${title}`, async () => {
                    const controller = await createWithBufferSink();

                    eventBus.trigger(Events.INIT_FRAGMENT_LOADED, { chunk: createChunk('rep1') }, filter);

                    expect(sink.append).not.toHaveBeenCalled();
                    expect(controller.getIsBufferingCompleted()).toBe(false);
                });
            });
        });
    });

    describe('appendInitSegmentFromCache', () => {
        it('returns false when the init segment of the representation is not cached', () => {
            const controller = createUnderTest();

            expect(controller.appendInitSegmentFromCache('rep1')).toBe(false);
        });
    });

    describe('setIsBufferingCompleted', () => {
        [
            { title: 'triggers BUFFERING_COMPLETED when the buffering becomes completed', values: [true], triggered: 1 },
            { title: 'triggers BUFFERING_COMPLETED only once for the same value', values: [true, true], triggered: 1 },
            { title: 'does not trigger BUFFERING_COMPLETED when the buffering becomes incomplete', values: [true, false], triggered: 1 },
            { title: 'triggers BUFFERING_COMPLETED again after the buffering was incomplete', values: [true, false, true], triggered: 2 }
        ].forEach(({ title, values, triggered }) => {
            it(title, () => {
                const onBufferingCompleted = vi.fn();
                eventBus.on(Events.BUFFERING_COMPLETED, onBufferingCompleted);
                const controller = createUnderTest();

                values.forEach(value => controller.setIsBufferingCompleted(value));

                expect(onBufferingCompleted).toHaveBeenCalledTimes(triggered);
                expect(controller.getIsBufferingCompleted()).toBe(values[values.length - 1]);
            });
        });

        it('adds the stream id and media type to the BUFFERING_COMPLETED event', () => {
            const onBufferingCompleted = vi.fn();
            eventBus.on(Events.BUFFERING_COMPLETED, onBufferingCompleted);
            const controller = createUnderTest();

            controller.setIsBufferingCompleted(true);

            expect(onBufferingCompleted).toHaveBeenCalledWith(expect.objectContaining({
                streamId: STREAM_ID,
                mediaType: TEST_TYPE
            }));
        });
    });

    describe('INIT_FRAGMENT_LOADED handler', () => {
        it('does not append to the source buffer when the chunk has no bytes', async () => {
            const controller = await createWithBufferSink();
            const buffer = controller.getBuffer().getBuffer();
            const event = {
                chunk: {
                    streamId: STREAM_ID,
                    mediaInfo: {
                        type: TEST_TYPE
                    }
                }
            };

            eventBus.trigger(Events.INIT_FRAGMENT_LOADED, event);

            expect(buffer.chunk).toBeNull();
        });

        it('appends the chunk bytes to the source buffer', async () => {
            const controller = await createWithBufferSink();
            const buffer = controller.getBuffer().getBuffer();
            const event = {
                chunk: {
                    streamId: STREAM_ID,
                    representation: {
                        mediaInfo: {
                            type: TEST_TYPE
                        }
                    },
                    bytes: 'data'
                }
            };

            eventBus.trigger(Events.INIT_FRAGMENT_LOADED, event);

            expect(buffer.chunk).toBe('data');
        });
    });
});
