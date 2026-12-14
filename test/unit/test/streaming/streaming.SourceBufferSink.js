import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import SourceBufferSink from '../../../../src/streaming/SourceBufferSink.js';
import Errors from '../../../../src/core/errors/Errors.js';

import TextSourceBufferMock from '../../mocks/TextSourceBufferMock.js';
import TextControllerMock from '../../mocks/TextControllerMock.js';
import MediaSourceBufferMock from '../../mocks/MediaSourceBufferMock.js';
import MediaSourceMock from '../../mocks/MediaSourceMock.js';

// MediaSourceBufferMock has no event listeners, so the sink polls `updating` every 50 ms. Its appendBuffer and remove
// keep `updating` true for 500 ms. Fake timers drive both.
const UPDATE_DURATION = 500;
const CHECK_INTERVAL = 50;
const VIDEO_CODEC = 'video/webm; codecs="vp8, vorbis"';

describe('SourceBufferSink', () => {
    const streamInfo = { id: '1' };

    let context;
    let textControllerMock;
    let mediaSource;
    let sink;

    function videoMediaInfo() {
        return { codec: VIDEO_CODEC, streamInfo };
    }

    // Runs the timers until the current SourceBuffer update has ended and the sink has noticed it
    async function finishUpdate() {
        await vi.advanceTimersByTimeAsync(UPDATE_DURATION + CHECK_INTERVAL);
    }

    // Tracks whether a promise has settled, so a test can check it is still pending
    function track(promise) {
        const state = { settled: false, value: undefined };
        promise.then((value) => {
            state.settled = true;
            state.value = value;
        });
        return state;
    }

    beforeEach(() => {
        vi.useFakeTimers();
        context = {};
        textControllerMock = new TextControllerMock();
        mediaSource = new MediaSourceMock();
        sink = SourceBufferSink(context).create({ textController: textControllerMock, mediaSource });
    });

    afterEach(() => {
        sink.reset();
        vi.useRealTimers();
    });

    describe('initializeForFirstUse', () => {
        it('adds a SourceBuffer with the codec of the media info to the MediaSource', async () => {
            const addSourceBuffer = vi.spyOn(mediaSource, 'addSourceBuffer');

            await sink.initializeForFirstUse(videoMediaInfo());

            expect(addSourceBuffer).toHaveBeenCalledExactlyOnceWith('video/webm; codecs="vp8, vorbis"');
            expect(mediaSource.buffers).toHaveLength(1);
            expect(sink.getBuffer()).toBe(mediaSource.buffers[0]);
            expect(sink.getBuffer()).toBeInstanceOf(MediaSourceBufferMock);
        });

        it('uses the codec of the selected Representation and sets its MSE timestamp offset', async () => {
            const addSourceBuffer = vi.spyOn(mediaSource, 'addSourceBuffer');

            await sink.initializeForFirstUse(videoMediaInfo(), { mimeType: 'video/mp4', codecs: 'avc1.4d401f', mseTimeOffset: 5 });

            expect(addSourceBuffer).toHaveBeenCalledExactlyOnceWith('video/mp4;codecs="avc1.4d401f"');
            expect(sink.getBuffer().timestampOffset).toBe(5);
        });

        it.each([
            ['stpp', { codec: 'application/mp4;codecs="stpp"' }],
            ['wvtt', { codec: 'application/mp4;codecs="wvtt"' }],
            ['unfragmented text', { type: 'text', isFragmented: false }]
        ])('uses the text buffer of the TextController for %s', async (_, mediaInfo) => {
            const getTextSourceBuffer = vi.spyOn(textControllerMock, 'getTextSourceBuffer');

            await sink.initializeForFirstUse({ ...mediaInfo, streamInfo });

            expect(getTextSourceBuffer).toHaveBeenCalledExactlyOnceWith({ id: '1' });
            expect(sink.getBuffer()).toBeInstanceOf(TextSourceBufferMock);
            expect(mediaSource.buffers).toHaveLength(0);
        });

        it('rejects with the error of the MediaSource when the codec is not supported', async () => {
            await expect(sink.initializeForFirstUse({ codec: 'unknown', streamInfo })).rejects.toThrow('unknown');
            expect(mediaSource.buffers).toHaveLength(0);
        });
    });

    describe('reset', () => {
        it('removes the SourceBuffer from the MediaSource', async () => {
            await sink.initializeForFirstUse(videoMediaInfo());

            sink.reset();

            expect(mediaSource.buffers).toHaveLength(0);
            expect(sink.getBuffer()).toBeNull();
        });
    });

    describe('with an initialized SourceBuffer', () => {
        let buffer;

        beforeEach(async () => {
            await sink.initializeForFirstUse(videoMediaInfo());
            buffer = mediaSource.buffers[0];
        });

        describe('getAllBufferRanges', () => {
            it('returns all buffered ranges of the SourceBuffer', () => {
                buffer.addRange({ start: 2, end: 5 });
                buffer.addRange({ start: 8, end: 9 });
                buffer.addRange({ start: 9, end: 11 });

                const ranges = sink.getAllBufferRanges();

                expect(ranges.length).toBe(3);
                expect([0, 1, 2].map((i) => [ranges.start(i), ranges.end(i)])).toEqual([[2, 5], [8, 9], [9, 11]]);
            });
        });

        describe('append', () => {
            it('appends the bytes and resolves only after the SourceBuffer has finished updating', async () => {
                const appendBuffer = vi.spyOn(buffer, 'appendBuffer');

                const appending = track(sink.append({ bytes: 'toto' }));

                expect(appendBuffer).toHaveBeenCalledExactlyOnceWith('toto');
                await vi.advanceTimersByTimeAsync(UPDATE_DURATION - 1);
                expect(appending.settled).toBe(false);

                await finishUpdate();

                expect(appending.settled).toBe(true);
                expect(appending.value).toEqual({ chunk: { bytes: 'toto' } });
            });

            it('appends a queued chunk only after the previous append has finished', async () => {
                const appendBuffer = vi.spyOn(buffer, 'appendBuffer');

                sink.append({ bytes: 'first' });
                sink.append({ bytes: 'second' });

                expect(appendBuffer.mock.calls).toEqual([['first']]);
                await finishUpdate();
                expect(appendBuffer.mock.calls).toEqual([['first'], ['second']]);
            });

            it.each([null, undefined])('rejects with the append error when the chunk is %s', async (chunk) => {
                await expect(sink.append(chunk)).rejects.toEqual({
                    chunk,
                    error: expect.objectContaining({ code: Errors.APPEND_ERROR_CODE, message: 'chunk is not defined' })
                });
            });
        });

        describe('remove', () => {
            it('removes the range after a running append has finished and resolves after the removal has finished', async () => {
                const removeSpy = vi.spyOn(buffer, 'remove');
                sink.append({ bytes: 'toto' });

                const removing = track(sink.remove({ start: 0, end: 1 }));

                expect(removeSpy).not.toHaveBeenCalled();
                await finishUpdate();
                expect(removeSpy).toHaveBeenCalledExactlyOnceWith(0, 1);
                expect(removing.settled).toBe(false);

                await finishUpdate();

                expect(removing.value).toEqual({ from: 0, to: 1, unintended: false });
                expect(buffer.chunk).toBeNull();
            });

            it.each([
                ['a negative start', { start: -1, end: 1 }],
                ['an end not after the start', { start: 2, end: 2 }]
            ])('resolves without removing anything for %s', async (_, range) => {
                const removeSpy = vi.spyOn(buffer, 'remove');

                await expect(sink.remove(range)).resolves.toBeUndefined();

                expect(removeSpy).not.toHaveBeenCalled();
            });
        });

        describe('abort', () => {
            it('aborts the SourceBuffer once a running append has finished and drops the queued appends', async () => {
                const appendBuffer = vi.spyOn(buffer, 'appendBuffer');
                sink.append({ bytes: 'first' });
                sink.append({ bytes: 'second' });

                const aborting = track(sink.abort());

                expect(buffer.aborted).toBe(false);
                await finishUpdate();

                expect(aborting.settled).toBe(true);
                expect(buffer.aborted).toBe(true);
                expect(appendBuffer.mock.calls).toEqual([['first']]);
            });

            it('does not abort when the MediaSource is not open', async () => {
                mediaSource.readyState = 'closed';

                await sink.abort();

                expect(buffer.aborted).toBe(false);
            });
        });

        describe('abortBeforeAppend', () => {
            it('aborts the SourceBuffer and restores the append window that abort() resets', async () => {
                // Like a real SourceBuffer, abort() resets the append window
                const abortSpy = vi.spyOn(buffer, 'abort').mockImplementation(() => {
                    buffer.aborted = true;
                    buffer.appendWindowStart = 0;
                    buffer.appendWindowEnd = Infinity;
                });
                buffer.appendWindowStart = 5;
                buffer.appendWindowEnd = 42;

                await sink.abortBeforeAppend();

                expect(abortSpy).toHaveBeenCalledOnce();
                expect([buffer.appendWindowStart, buffer.appendWindowEnd]).toEqual([5, 42]);
            });

            it('does not abort when the MediaSource is not open', async () => {
                mediaSource.readyState = 'closed';

                await sink.abortBeforeAppend();

                expect(buffer.aborted).toBe(false);
            });
        });
    });
});
