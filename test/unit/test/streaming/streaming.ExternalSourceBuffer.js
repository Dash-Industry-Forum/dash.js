import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import ExternalSourceBuffer from '../../../../src/streaming/ExternalSourceBuffer.js';

describe('ExternalSourceBuffer', () => {
    const MIME_TYPE = 'video/mp4; codecs="lvc1"';
    let eventBus;

    function createUnderTest(mimeType = MIME_TYPE) {
        return new ExternalSourceBuffer(mimeType, eventBus);
    }

    beforeEach(() => {
        vi.useFakeTimers();
        eventBus = { trigger: vi.fn() };
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('constructor', () => {
        it('initializes with the default values', () => {
            const sourceBuffer = createUnderTest();

            expect(sourceBuffer.mimeType).toBe(MIME_TYPE);
            expect(sourceBuffer.updating).toBe(false);
            expect(sourceBuffer.chunks).toEqual([]);
            expect(sourceBuffer.appendWindowStart).toBe(0);
            expect(sourceBuffer.appendWindowEnd).toBe(Infinity);
            expect(sourceBuffer.timestampOffset).toBe(0);
            expect(sourceBuffer.mode).toBe('segments');
        });
    });

    describe('appendBuffer', () => {
        it('adds the data with its start and end time to the chunks', () => {
            const sourceBuffer = createUnderTest();
            const data = new Uint8Array([1, 2, 3, 4]);

            sourceBuffer.appendBuffer(data, 0, 5);
            vi.advanceTimersByTime(10);

            expect(sourceBuffer.chunks).toEqual([{ data, start: 0, end: 5 }]);
        });

        it('throws when the source buffer is updating', () => {
            const sourceBuffer = createUnderTest();
            sourceBuffer.updating = true;

            expect(() => sourceBuffer.appendBuffer(new Uint8Array([1, 2, 3, 4, 5]), 5, 10))
                .toThrow('SourceBuffer is currently updating');
        });
    });

    describe('abort', () => {
        it('sets updating to false and keeps the appended chunk when called during an append', () => {
            const sourceBuffer = createUnderTest();
            const data = new Uint8Array([1, 2, 3]);
            sourceBuffer.appendBuffer(data, 10, 15);

            sourceBuffer.abort();

            expect(sourceBuffer.updating).toBe(false);
            expect(sourceBuffer.chunks).toEqual([{ data, start: 10, end: 15 }]);
        });
    });

    describe('remove', () => {
        it('removes the chunks inside the given range', () => {
            const sourceBuffer = createUnderTest();
            const laterData = new Uint8Array([5, 6, 7]);
            const earlierData = new Uint8Array([0, 1, 2]);
            sourceBuffer.appendBuffer(laterData, 15, 20);
            vi.advanceTimersByTime(10);
            sourceBuffer.appendBuffer(earlierData, 10, 15);
            vi.advanceTimersByTime(10);

            sourceBuffer.remove(15, 20);
            vi.advanceTimersByTime(10);

            expect(sourceBuffer.chunks).toEqual([{ data: earlierData, start: 10, end: 15 }]);
        });

        it('throws when the source buffer is updating', () => {
            const sourceBuffer = createUnderTest();
            sourceBuffer.updating = true;

            expect(() => sourceBuffer.remove(0, 1)).toThrow('SourceBuffer is currently updating');
        });
    });
});
