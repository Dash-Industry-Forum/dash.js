import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ExternalMediaSource from '../../../../src/streaming/ExternalMediaSource.js';
import ExternalSourceBuffer from '../../../../src/streaming/ExternalSourceBuffer.js';

describe('ExternalMediaSource', () => {
    const MIME_TYPE = 'video/mp4; codecs="lvc1"';
    let eventBus;

    function createUnderTest({ open = false } = {}) {
        const mediaSource = new ExternalMediaSource(eventBus);
        if (open) {
            mediaSource.open();
        }
        return mediaSource;
    }

    beforeEach(() => {
        eventBus = { trigger: vi.fn() };
    });

    describe('constructor', () => {
        it('initializes with the default values', () => {
            const mediaSource = createUnderTest();

            expect(mediaSource.sourceBuffers).toBeInstanceOf(Map);
            expect(mediaSource.sourceBuffers.size).toBe(0);
            expect(mediaSource.duration).toBeNaN();
            expect(mediaSource.readyState).toBe('closed');
        });
    });

    describe('addSourceBuffer', () => {
        it('adds a new source buffer with the given mime type', () => {
            const mediaSource = createUnderTest({ open: true });

            const sourceBuffer = mediaSource.addSourceBuffer(MIME_TYPE);

            expect(mediaSource.sourceBuffers.size).toBe(1);
            expect(sourceBuffer).toBeInstanceOf(ExternalSourceBuffer);
            expect(sourceBuffer.mimeType).toBe(MIME_TYPE);
        });

        it('stores the mime type for each source buffer', () => {
            const mediaSource = createUnderTest({ open: true });

            const videoBuffer = mediaSource.addSourceBuffer(MIME_TYPE);
            const audioBuffer = mediaSource.addSourceBuffer('audio/mp4');

            expect([...mediaSource.sourceBuffers.entries()]).toEqual([
                [videoBuffer, MIME_TYPE],
                [audioBuffer, 'audio/mp4']
            ]);
        });

        it('passes the event bus to the source buffer', () => {
            const mediaSource = createUnderTest({ open: true });
            const sourceBuffer = mediaSource.addSourceBuffer(MIME_TYPE);
            eventBus.trigger.mockClear();

            sourceBuffer.appendBuffer(new Uint8Array([1]), 0, 2);

            expect(eventBus.trigger).toHaveBeenCalledWith('externalSourceBufferUpdateStart', expect.objectContaining({
                mimeType: MIME_TYPE
            }));
        });

        [
            { title: 'closed', ended: false },
            { title: 'ended', ended: true }
        ].forEach(({ title, ended }) => {
            it(`throws when the media source is ${title}`, () => {
                const mediaSource = createUnderTest({ open: ended });
                if (ended) {
                    mediaSource.endOfStream();
                }

                expect(() => mediaSource.addSourceBuffer(MIME_TYPE)).toThrow('ExternalMediaSource is not open');
                expect(mediaSource.sourceBuffers.size).toBe(0);
            });
        });
    });

    describe('removeSourceBuffer', () => {
        it('removes an existing source buffer', () => {
            const mediaSource = createUnderTest({ open: true });
            const sourceBuffer = mediaSource.addSourceBuffer(MIME_TYPE);

            mediaSource.removeSourceBuffer(sourceBuffer);

            expect(mediaSource.sourceBuffers.size).toBe(0);
        });

        it('throws and keeps the other source buffers when the source buffer is unknown', () => {
            const mediaSource = createUnderTest({ open: true });
            mediaSource.addSourceBuffer(MIME_TYPE);
            const otherMediaSource = createUnderTest({ open: true });
            const unknownBuffer = otherMediaSource.addSourceBuffer(MIME_TYPE);

            expect(() => mediaSource.removeSourceBuffer(unknownBuffer)).toThrow('ExternalSourceBuffer not found');
            expect(mediaSource.sourceBuffers.size).toBe(1);
        });

        it('removes a source buffer while the media source is closed', () => {
            const mediaSource = createUnderTest({ open: true });
            const sourceBuffer = mediaSource.addSourceBuffer(MIME_TYPE);
            mediaSource.close();

            mediaSource.removeSourceBuffer(sourceBuffer);

            expect(mediaSource.sourceBuffers.size).toBe(0);
        });
    });

    describe('duration', () => {
        // Merged from two old cases that set 120.5 and 100 when the media source is open
        [120.5, 100].forEach((duration) => {
            it(`sets and returns ${duration} when the media source is open`, () => {
                const mediaSource = createUnderTest({ open: true });

                mediaSource.duration = duration;

                expect(mediaSource.duration).toBe(duration);
            });
        });

        it('throws when set while the media source is not open', () => {
            const mediaSource = createUnderTest();

            expect(() => {
                mediaSource.duration = 100;
            }).toThrow('ExternalMediaSource is not open');
        });

        it('keeps the previous duration when set after the end of stream', () => {
            const mediaSource = createUnderTest({ open: true });
            mediaSource.duration = 30;
            mediaSource.endOfStream();

            expect(() => {
                mediaSource.duration = 100;
            }).toThrow('ExternalMediaSource is not open');
            expect(mediaSource.duration).toBe(30);
        });
    });

    describe('open', () => {
        it('sets the ready state to open and triggers the open event', () => {
            const mediaSource = createUnderTest();

            mediaSource.open();

            expect(mediaSource.readyState).toBe('open');
            expect(eventBus.trigger).toHaveBeenCalledOnce();
            expect(eventBus.trigger).toHaveBeenCalledWith('externalMediaSourceOpen', {});
        });
    });

    describe('endOfStream', () => {
        it('sets the ready state to ended and triggers the ended event', () => {
            const mediaSource = createUnderTest({ open: true });
            eventBus.trigger.mockClear();

            mediaSource.endOfStream();

            expect(mediaSource.readyState).toBe('ended');
            expect(eventBus.trigger).toHaveBeenCalledOnce();
            expect(eventBus.trigger).toHaveBeenCalledWith('externalMediaSourceEnded', {});
        });

        [
            { title: 'closed', ended: false },
            { title: 'already ended', ended: true }
        ].forEach(({ title, ended }) => {
            it(`throws and triggers no event when the media source is ${title}`, () => {
                const mediaSource = createUnderTest({ open: ended });
                if (ended) {
                    mediaSource.endOfStream();
                }
                const stateBefore = mediaSource.readyState;
                eventBus.trigger.mockClear();

                expect(() => mediaSource.endOfStream()).toThrow('ExternalMediaSource is not open');
                expect(mediaSource.readyState).toBe(stateBefore);
                expect(eventBus.trigger).not.toHaveBeenCalled();
            });
        });
    });

    describe('close', () => {
        it('sets the ready state to closed and triggers the closed event', () => {
            const mediaSource = createUnderTest({ open: true });
            eventBus.trigger.mockClear();

            mediaSource.close();

            expect(mediaSource.readyState).toBe('closed');
            expect(eventBus.trigger).toHaveBeenCalledOnce();
            expect(eventBus.trigger).toHaveBeenCalledWith('externalMediaSourceClosed', {});
        });

        it('keeps the source buffers and the duration', () => {
            const mediaSource = createUnderTest({ open: true });
            mediaSource.addSourceBuffer(MIME_TYPE);
            mediaSource.duration = 30;

            mediaSource.close();

            expect(mediaSource.sourceBuffers.size).toBe(1);
            expect(mediaSource.duration).toBe(30);
        });
    });

    describe('reset', () => {
        it('removes the source buffers, clears the duration and closes the media source without an event', () => {
            const mediaSource = createUnderTest({ open: true });
            mediaSource.addSourceBuffer(MIME_TYPE);
            mediaSource.duration = 30;
            eventBus.trigger.mockClear();

            mediaSource.reset();

            expect(mediaSource.sourceBuffers.size).toBe(0);
            expect(mediaSource.duration).toBeNaN();
            expect(mediaSource.readyState).toBe('closed');
            expect(eventBus.trigger).not.toHaveBeenCalled();
        });
    });

    describe('readyState', () => {
        it('moves from closed to open to ended', () => {
            const mediaSource = createUnderTest();
            const states = [mediaSource.readyState];

            mediaSource.open();
            states.push(mediaSource.readyState);
            mediaSource.endOfStream();
            states.push(mediaSource.readyState);

            expect(states).toEqual(['closed', 'open', 'ended']);
        });
    });
});
