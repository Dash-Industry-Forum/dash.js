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

        it('sets updating and triggers the update start event with the segment', () => {
            const sourceBuffer = createUnderTest();
            const data = new Uint8Array([1]);

            sourceBuffer.appendBuffer(data, 2, 4);

            expect(sourceBuffer.updating).toBe(true);
            expect(eventBus.trigger).toHaveBeenCalledOnce();
            expect(eventBus.trigger).toHaveBeenCalledWith('externalSourceBufferUpdateStart', {
                mimeType: MIME_TYPE, request: 'appendBuffer', data, start: 2, end: 4
            });
        });

        it('finishes the update after 10 ms and triggers the updating and update end events', () => {
            const sourceBuffer = createUnderTest();
            sourceBuffer.appendBuffer(new Uint8Array([1]), 2, 4);
            eventBus.trigger.mockClear();

            vi.advanceTimersByTime(9);
            const updatingAfter9Ms = sourceBuffer.updating;
            vi.advanceTimersByTime(1);

            expect(updatingAfter9Ms).toBe(true);
            expect(sourceBuffer.updating).toBe(false);
            expect(eventBus.trigger.mock.calls).toEqual([
                ['externalSourceBufferUpdating', { mimeType: MIME_TYPE }],
                ['externalSourceBufferUpdateEnd', { mimeType: MIME_TYPE }]
            ]);
        });

        it('keeps the chunks sorted by start time', () => {
            const sourceBuffer = createUnderTest();
            [[4, 6], [0, 2], [2, 4]].forEach(([start, end]) => {
                sourceBuffer.appendBuffer(new Uint8Array([start]), start, end);
                vi.advanceTimersByTime(10);
            });

            const starts = sourceBuffer.chunks.map((chunk) => chunk.start);

            expect(starts).toEqual([0, 2, 4]);
        });

        it('does not store the data but completes the update when the start time is NaN', () => {
            const sourceBuffer = createUnderTest();

            sourceBuffer.appendBuffer(new Uint8Array([1]), NaN, NaN);
            vi.advanceTimersByTime(10);

            expect(sourceBuffer.chunks).toEqual([]);
            expect(sourceBuffer.updating).toBe(false);
            expect(eventBus.trigger).toHaveBeenCalledWith('externalSourceBufferUpdateEnd', { mimeType: MIME_TYPE });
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

        it('triggers the abort and update end events when called during an append', () => {
            const sourceBuffer = createUnderTest();
            sourceBuffer.appendBuffer(new Uint8Array([1]), 10, 15);
            eventBus.trigger.mockClear();

            sourceBuffer.abort();

            expect(eventBus.trigger.mock.calls).toEqual([
                ['externalSourceBufferAbort', { mimeType: MIME_TYPE }],
                ['externalSourceBufferUpdateEnd', { mimeType: MIME_TYPE }]
            ]);
        });

        it('does nothing when the source buffer is not updating', () => {
            const sourceBuffer = createUnderTest();

            sourceBuffer.abort();

            expect(sourceBuffer.updating).toBe(false);
            expect(eventBus.trigger).not.toHaveBeenCalled();
        });

        it('still runs the timer of the aborted append', () => {
            const sourceBuffer = createUnderTest();
            sourceBuffer.appendBuffer(new Uint8Array([1]), 10, 15);
            sourceBuffer.abort();
            eventBus.trigger.mockClear();

            vi.advanceTimersByTime(10);

            // Current behaviour, not the intended one (#5312): abort() does not cancel the pending timer, so the
            // aborted append triggers a second update end event
            expect(eventBus.trigger.mock.calls).toEqual([
                ['externalSourceBufferUpdating', { mimeType: MIME_TYPE }],
                ['externalSourceBufferUpdateEnd', { mimeType: MIME_TYPE }]
            ]);
        });

        it('lets the timer of the aborted append end the next append early', () => {
            const sourceBuffer = createUnderTest();
            sourceBuffer.appendBuffer(new Uint8Array([1]), 10, 15);
            vi.advanceTimersByTime(5);
            sourceBuffer.abort();
            sourceBuffer.appendBuffer(new Uint8Array([2]), 15, 20);

            vi.advanceTimersByTime(5);

            // Current behaviour, not the intended one (#5312): the timer of the aborted append sets updating to false
            // 5 ms after the next append started, before that append has finished
            expect(sourceBuffer.updating).toBe(false);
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

        it('sets updating and triggers the update start event with the range', () => {
            const sourceBuffer = createUnderTest();

            sourceBuffer.remove(3, 7);

            expect(sourceBuffer.updating).toBe(true);
            expect(eventBus.trigger).toHaveBeenCalledOnce();
            expect(eventBus.trigger).toHaveBeenCalledWith('externalSourceBufferUpdateStart', {
                mimeType: MIME_TYPE, request: 'remove', start: 3, end: 7
            });
        });

        it('finishes the update after 10 ms and triggers the updating and update end events', () => {
            const sourceBuffer = createUnderTest();
            sourceBuffer.remove(3, 7);
            eventBus.trigger.mockClear();

            vi.advanceTimersByTime(9);
            const updatingAfter9Ms = sourceBuffer.updating;
            vi.advanceTimersByTime(1);

            expect(updatingAfter9Ms).toBe(true);
            expect(sourceBuffer.updating).toBe(false);
            expect(eventBus.trigger.mock.calls).toEqual([
                ['externalSourceBufferUpdating', { mimeType: MIME_TYPE }],
                ['externalSourceBufferUpdateEnd', { mimeType: MIME_TYPE }]
            ]);
        });

        [
            { title: 'ends at the range start', chunk: [0, 5], kept: true },
            { title: 'starts at the range end', chunk: [10, 15], kept: true },
            { title: 'lies inside the range', chunk: [6, 8], kept: false },
            { title: 'overlaps the range start', chunk: [3, 7], kept: false },
            { title: 'overlaps the range end', chunk: [8, 12], kept: false },
            { title: 'covers the range', chunk: [0, 15], kept: false }
        ].forEach(({ title, chunk, kept }) => {
            it(`${kept ? 'keeps' : 'removes the whole'} chunk that ${title}`, () => {
                const sourceBuffer = createUnderTest();
                sourceBuffer.appendBuffer(new Uint8Array([1]), chunk[0], chunk[1]);
                vi.advanceTimersByTime(10);

                sourceBuffer.remove(5, 10);

                expect(sourceBuffer.chunks.length).toBe(kept ? 1 : 0);
            });
        });

        it('throws when the source buffer is updating', () => {
            const sourceBuffer = createUnderTest();
            sourceBuffer.updating = true;

            expect(() => sourceBuffer.remove(0, 1)).toThrow('SourceBuffer is currently updating');
        });
    });

    describe('buffered', () => {
        function bufferedRanges(chunks) {
            const sourceBuffer = createUnderTest();
            chunks.forEach(([start, end]) => {
                sourceBuffer.appendBuffer(new Uint8Array([start]), start, end);
                vi.advanceTimersByTime(10);
            });
            const buffered = sourceBuffer.buffered;
            const ranges = [];
            for (let i = 0; i < buffered.length; i++) {
                ranges.push([buffered.start(i), buffered.end(i)]);
            }
            return ranges;
        }

        [
            { title: 'no range when nothing is buffered', chunks: [], ranges: [] },
            { title: 'one range for one chunk', chunks: [[2, 4]], ranges: [[2, 4]] },
            { title: 'one range for adjacent chunks', chunks: [[0, 2], [2, 4], [4, 6]], ranges: [[0, 6]] },
            { title: 'one range for overlapping chunks', chunks: [[0, 3], [2, 5]], ranges: [[0, 5]] },
            {
                title: 'one range per gap-separated chunk',
                chunks: [[0, 2], [3, 5], [8, 9]],
                ranges: [[0, 2], [3, 5], [8, 9]]
            },
            {
                title: 'ranges in start order for chunks appended out of order',
                chunks: [[4, 6], [0, 2]],
                ranges: [[0, 2], [4, 6]]
            }
        ].forEach(({ title, chunks, ranges }) => {
            it(`returns ${title}`, () => {
                expect(bufferedRanges(chunks)).toEqual(ranges);
            });
        });

        it('shortens the range when a chunk lies inside the previous one', () => {
            const ranges = bufferedRanges([[0, 10], [2, 5]]);

            // Current behaviour, not the intended one (#5312): the end of the range is set to the end of the inner
            // chunk instead of the larger of both ends, so buffered reports [0, 5] although [0, 10] is buffered
            expect(ranges).toEqual([[0, 5]]);
        });

        it('returns a new object on each access that does not change with later appends', () => {
            const sourceBuffer = createUnderTest();
            sourceBuffer.appendBuffer(new Uint8Array([1]), 0, 2);
            vi.advanceTimersByTime(10);
            const buffered = sourceBuffer.buffered;

            sourceBuffer.appendBuffer(new Uint8Array([2]), 5, 7);
            vi.advanceTimersByTime(10);

            expect(buffered.length).toBe(1);
            expect(sourceBuffer.buffered.length).toBe(2);
        });
    });
});
