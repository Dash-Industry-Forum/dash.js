import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import NotFragmentedTextBufferController from '../../../../src/streaming/text/NotFragmentedTextBufferController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaSourceMock from '../../mocks/MediaSourceMock.js';

describe('NotFragmentedTextBufferController', () => {
    const TEST_TYPE = 'text';
    const STREAM_ID = 'id';
    const MEDIA_INFO = { isFragmented: false, codec: '' };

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
