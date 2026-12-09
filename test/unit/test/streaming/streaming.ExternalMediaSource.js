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
    });

    describe('removeSourceBuffer', () => {
        it('removes an existing source buffer', () => {
            const mediaSource = createUnderTest({ open: true });
            const sourceBuffer = mediaSource.addSourceBuffer(MIME_TYPE);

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
