import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import MediaSourceController from '../../../../src/streaming/controllers/MediaSourceController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';

describe('MediaSourceController', () => {
    let context;
    let settings;
    let mediaSourceController;

    // Creates the MediaSource of the controller and attaches it to a video element; resolves once it is open
    function createOpenMediaSource() {
        const source = mediaSourceController.createMediaSource();
        const opened = new Promise((resolve) => source.addEventListener('sourceopen', resolve, { once: true }));
        document.createElement('video').src = URL.createObjectURL(source);
        return opened.then(() => source);
    }

    // Replaces the SourceBuffers of a MediaSource with plain objects
    function stubSourceBuffers(source, sourceBuffers) {
        Object.defineProperty(source, 'sourceBuffers', { get: () => sourceBuffers });
    }

    function bufferedUntil(end) {
        return { length: 1, start: () => 0, end: () => end };
    }

    // Replaces the live seekable range methods, which not every browser provides, with spies
    function spyOnLiveSeekableRange(source) {
        source.clearLiveSeekableRange = vi.fn();
        source.setLiveSeekableRange = vi.fn();
        return source;
    }

    beforeEach(() => {
        context = {};
        settings = Settings(context).getInstance();
        mediaSourceController = MediaSourceController(context).getInstance();
        mediaSourceController.setConfig({ settings });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    describe('createMediaSource', () => {
        it('creates a closed MediaSource', () => {
            const source = mediaSourceController.createMediaSource();

            expect(source).toBeInstanceOf(MediaSource);
            expect(source.readyState).toBe('closed');
        });
    });

    describe('attachMediaSource', () => {
        it('sets an object URL of the MediaSource as source of the video model and returns it', () => {
            const videoModel = new VideoModelMock();
            mediaSourceController.createMediaSource();

            const objectURL = mediaSourceController.attachMediaSource(videoModel);

            expect(objectURL).toMatch(/^blob:/);
            expect(videoModel.getSource()).toBe(objectURL);
        });

        describe('with a ManagedMediaSource', () => {
            let videoModel;
            let managedMediaSource;

            beforeEach(() => {
                vi.stubGlobal('ManagedMediaSource', class extends EventTarget {});
                vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:managed');
                videoModel = new VideoModelMock();
                videoModel.setDisableRemotePlayback = vi.fn();
                managedMediaSource = mediaSourceController.createMediaSource();
                mediaSourceController.attachMediaSource(videoModel);
            });

            it('disables remote playback', () => {
                expect(managedMediaSource).toBeInstanceOf(ManagedMediaSource);
                expect(videoModel.setDisableRemotePlayback).toHaveBeenCalledExactlyOnceWith(true);
            });

            it.each([
                ['startstreaming', MediaPlayerEvents.MANAGED_MEDIA_SOURCE_START_STREAMING],
                ['endstreaming', MediaPlayerEvents.MANAGED_MEDIA_SOURCE_END_STREAMING]
            ])('triggers the player event for %s', (type, playerEvent) => {
                const listener = vi.fn();
                EventBus(context).getInstance().on(playerEvent, listener);

                managedMediaSource.dispatchEvent(new Event(type));

                expect(listener).toHaveBeenCalledOnce();
            });
        });
    });

    describe('detachMediaSource', () => {
        it('removes the source from the video model', () => {
            const videoModel = new VideoModelMock();
            videoModel.setSource('blob:source');

            mediaSourceController.detachMediaSource(videoModel);

            expect(videoModel.getSource()).toBeNull();
        });
    });

    describe('setDuration', () => {
        it('does not set the duration while the MediaSource is not open', () => {
            const source = mediaSourceController.createMediaSource();

            mediaSourceController.setDuration(8);

            expect(source.duration).toBeNaN();
        });

        it('sets the duration of an open MediaSource', async () => {
            const source = await createOpenMediaSource();

            mediaSourceController.setDuration(8);

            expect(source.duration).toBe(8);
        });

        it.each([null, NaN])('ignores the duration %s', async (value) => {
            const source = await createOpenMediaSource();
            mediaSourceController.setDuration(8);

            mediaSourceController.setDuration(value);

            expect(source.duration).toBe(8);
        });

        it.each([
            [Infinity, true],
            [Math.pow(2, 32), false]
        ])('sets an infinite duration as %s when mediaSourceDurationInfinity is %s', async (expected, durationInfinity) => {
            settings.update({ streaming: { buffer: { mediaSourceDurationInfinity: durationInfinity } } });
            const source = await createOpenMediaSource();

            mediaSourceController.setDuration(Infinity);

            expect(source.duration).toBe(expected);
        });

        it('clamps the duration to the highest buffered end time to avoid setting it below buffered coded frames', async () => {
            const source = await createOpenMediaSource();
            stubSourceBuffers(source, [
                { updating: false, buffered: bufferedUntil(20) },
                { updating: false, buffered: bufferedUntil(26.5) },
                { updating: false, buffered: { length: 0 } }
            ]);

            mediaSourceController.setDuration(26);

            expect(source.duration).toBe(26.5);
        });

        it('sets the duration 50 ms later while a SourceBuffer is updating', async () => {
            const source = await createOpenMediaSource();
            const sourceBuffer = { updating: true, buffered: { length: 0 } };
            stubSourceBuffers(source, [sourceBuffer]);
            vi.useFakeTimers({ toFake: ['setTimeout'] });

            mediaSourceController.setDuration(8);
            sourceBuffer.updating = false;
            vi.advanceTimersByTime(49);

            expect(source.duration).toBeNaN();

            vi.advanceTimersByTime(1);

            expect(source.duration).toBe(8);
        });
    });

    describe('setSeekable', () => {
        it('does not change the seekable range while the MediaSource is not open', () => {
            const source = spyOnLiveSeekableRange(mediaSourceController.createMediaSource());

            mediaSourceController.setSeekable(1, 2);

            expect(source.clearLiveSeekableRange).not.toHaveBeenCalled();
            expect(source.setLiveSeekableRange).not.toHaveBeenCalled();
        });

        it('replaces the live seekable range of an open MediaSource', async () => {
            const source = spyOnLiveSeekableRange(await createOpenMediaSource());

            mediaSourceController.setSeekable(1, 5);

            expect(source.clearLiveSeekableRange).toHaveBeenCalledOnce();
            expect(source.setLiveSeekableRange).toHaveBeenCalledExactlyOnceWith(1, 5);
            expect(source.clearLiveSeekableRange.mock.invocationCallOrder[0])
                .toBeLessThan(source.setLiveSeekableRange.mock.invocationCallOrder[0]);
        });

        it.each([
            ['a negative start', -1, 5],
            ['an empty range', 5, 5],
            ['a start after the end', 6, 5]
        ])('ignores %s', async (_, start, end) => {
            const source = spyOnLiveSeekableRange(await createOpenMediaSource());

            mediaSourceController.setSeekable(start, end);

            expect(source.setLiveSeekableRange).not.toHaveBeenCalled();
        });
    });

    describe('clearSeekableRange', () => {
        it('clears the live seekable range of an open MediaSource', async () => {
            const source = spyOnLiveSeekableRange(await createOpenMediaSource());

            mediaSourceController.clearSeekableRange();

            expect(source.clearLiveSeekableRange).toHaveBeenCalledOnce();
        });

        it('does not clear the live seekable range while the MediaSource is not open', () => {
            const source = spyOnLiveSeekableRange(mediaSourceController.createMediaSource());

            mediaSourceController.clearSeekableRange();

            expect(source.clearLiveSeekableRange).not.toHaveBeenCalled();
        });
    });

    describe('signalEndOfStream', () => {
        function createSource(readyState, sourceBuffer) {
            return { readyState, sourceBuffers: [sourceBuffer], endOfStream: vi.fn() };
        }

        it('does nothing without a MediaSource', () => {
            expect(() => mediaSourceController.signalEndOfStream()).not.toThrow();
        });

        it.each([
            ['the MediaSource is closed', 'closed', { updating: false, buffered: { length: 1 } }],
            ['a SourceBuffer is updating', 'open', { updating: true, buffered: { length: 1 } }],
            ['a SourceBuffer holds no data', 'open', { updating: false, buffered: { length: 0 } }]
        ])('does not signal the end of stream when %s', (_, readyState, sourceBuffer) => {
            const source = createSource(readyState, sourceBuffer);

            mediaSourceController.signalEndOfStream(source);

            expect(source.endOfStream).not.toHaveBeenCalled();
        });

        it('signals the end of stream of an open MediaSource whose SourceBuffers hold data', () => {
            const source = createSource('open', { updating: false, buffered: { length: 1 } });

            mediaSourceController.signalEndOfStream(source);

            expect(source.endOfStream).toHaveBeenCalledOnce();
        });
    });
});
