import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import PlaybackController from '../../../../src/streaming/controllers/PlaybackController.js';
import Events from '../../../../src/core/events/Events.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import StreamControllerMock from '../../mocks/StreamControllerMock.js';
import StreamMock from '../../mocks/StreamMock.js';
import URIFragmentModelMock from '../../mocks/URIFragmentModelMock.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import ServiceDescriptionController from '../../../../src/dash/controllers/ServiceDescriptionController.js';

describe('PlaybackController', () => {
    const STREAM_ID = 'stream0';

    let context;
    let eventBus;
    let settings;
    let playbackController;
    let serviceDescriptionController;
    let videoModelMock;
    let streamMock;
    let streamControllerMock;
    let adapterMock;

    function createStreamInfo(overrides = {}) {
        return {
            id: STREAM_ID,
            manifestInfo: { isDynamic: true, availableFrom: new Date() },
            start: 10,
            duration: 600,
            ...overrides
        };
    }

    function initialize(streamInfo = createStreamInfo()) {
        playbackController.initialize(streamInfo);
        streamMock.initialize(streamInfo);
    }

    function listenTo(event) {
        const listener = vi.fn();
        eventBus.on(event, listener);
        return listener;
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        settings = Settings(context).getInstance();
        videoModelMock = new VideoModelMock();
        streamMock = new StreamMock();
        streamControllerMock = new StreamControllerMock();
        adapterMock = new AdapterMock();
        serviceDescriptionController = ServiceDescriptionController(context).getInstance();
        playbackController = PlaybackController(context).getInstance();

        playbackController.setConfig({
            videoModel: videoModelMock,
            dashMetrics: new DashMetricsMock(),
            streamController: streamControllerMock,
            uriFragmentModel: new URIFragmentModelMock(),
            adapter: adapterMock,
            serviceDescriptionController,
            settings
        });

        streamControllerMock.initialize([streamMock]);
    });

    afterEach(() => {
        playbackController.reset();
    });

    describe('before initialize', () => {
        it('returns no playback state', () => {
            expect(playbackController.getIsDynamic()).toBeNull();
            expect(playbackController.isPaused()).toBeNull();
            expect(playbackController.isSeeking()).toBeNull();
            expect(playbackController.getTime()).toBeNull();
            expect(playbackController.getPlaybackRate()).toBeNull();
            expect(playbackController.getPlayedRanges()).toBeNull();
            expect(playbackController.getEnded()).toBeNull();
            expect(playbackController.getCurrentLiveLatency()).toBeNaN();
        });

        it('takes isDynamic from the manifest info of the stream on initialize', () => {
            initialize(createStreamInfo({ manifestInfo: { isDynamic: true } }));

            expect(playbackController.getIsDynamic()).toBe(true);
        });
    });

    describe('when the MediaSource has been attached', () => {
        // Setting the source pauses an element whose play() was called in the same task. That is the case for the
        // play() that initialize() calls when it was requested before. The element then starts via autoplay.
        function attachMediaSource({ pausesElement = false } = {}) {
            if (pausesElement) {
                videoModelMock.ispaused = true;
            }
            playbackController.onMediaSourceAttached();
        }

        function startViaAutoplay() {
            videoModelMock.ispaused = false;
            videoModelMock.fireEvent('play');
        }

        beforeEach(() => {
            videoModelMock.ispaused = true;
        });

        it('does nothing before initialize', () => {
            videoModelMock.ispaused = false;
            const listener = listenTo(Events.PLAYBACK_STARTED);

            playbackController.onMediaSourceAttached();

            expect(listener).not.toHaveBeenCalled();
        });

        it('triggers PLAYBACK_STARTED once when play() was called on the video element before initialize', () => {
            videoModelMock.ispaused = false;
            videoModelMock.time = 10;
            const playSpy = vi.spyOn(videoModelMock, 'play');
            const listener = listenTo(Events.PLAYBACK_STARTED);

            initialize();
            expect(listener).not.toHaveBeenCalled();
            attachMediaSource();

            expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ startTime: 10 }));
            expect(playSpy).not.toHaveBeenCalled();
        });

        it('leaves PLAYBACK_STARTED to the play event when play() was requested before initialize', () => {
            playbackController.play();
            const playSpy = vi.spyOn(videoModelMock, 'play');
            const listener = listenTo(Events.PLAYBACK_STARTED);

            initialize();
            attachMediaSource({ pausesElement: true });

            expect(playSpy).toHaveBeenCalledOnce();
            expect(listener).not.toHaveBeenCalled();

            startViaAutoplay();

            expect(listener).toHaveBeenCalledOnce();
        });

        it('triggers PLAYBACK_STARTED once when play() was both requested and called on the video element before initialize', () => {
            videoModelMock.ispaused = false;
            playbackController.play();
            const playSpy = vi.spyOn(videoModelMock, 'play');
            const listener = listenTo(Events.PLAYBACK_STARTED);

            initialize();
            attachMediaSource({ pausesElement: true });

            expect(playSpy).toHaveBeenCalledOnce();
            expect(listener).not.toHaveBeenCalled();

            startViaAutoplay();

            expect(listener).toHaveBeenCalledOnce();
        });

        it('does not trigger PLAYBACK_STARTED when the video element is paused and play() was not requested', () => {
            const playSpy = vi.spyOn(videoModelMock, 'play');
            const listener = listenTo(Events.PLAYBACK_STARTED);

            initialize();
            attachMediaSource();

            expect(playSpy).not.toHaveBeenCalled();
            expect(listener).not.toHaveBeenCalled();
        });

        it('does not trigger PLAYBACK_STARTED when the MediaSource is attached again for a paused video element', () => {
            initialize();
            attachMediaSource();
            const listener = listenTo(Events.PLAYBACK_STARTED);

            playbackController.initialize(createStreamInfo(), true);
            attachMediaSource({ pausesElement: true });

            expect(listener).not.toHaveBeenCalled();
        });
    });

    describe('after initialize', () => {
        beforeEach(() => {
            initialize();
        });

        describe('computeAndSetLiveDelay', () => {
            let manifestInfo;

            beforeEach(() => {
                manifestInfo = {};
            });

            function applyServiceDescription(serviceDescription) {
                serviceDescriptionController.applyServiceDescription({ serviceDescriptions: [serviceDescription] });
            }

            it('returns NaN and sets the live delay to NaN without arguments', () => {
                expect(playbackController.computeAndSetLiveDelay()).toBeNaN();
                expect(playbackController.getLiveDelay()).toBeNaN();
            });

            it('returns NaN when no source of a live delay is available', () => {
                expect(playbackController.computeAndSetLiveDelay(NaN, manifestInfo)).toBeNaN();
            });

            it('returns the liveDelay of the settings', () => {
                settings.update({ streaming: { delay: { liveDelay: 20 } } });

                expect(playbackController.computeAndSetLiveDelay(NaN, manifestInfo)).toBe(20);
            });

            it('returns the fragment duration times liveDelayFragmentCount of the settings', () => {
                settings.update({ streaming: { delay: { liveDelayFragmentCount: 5 } } });

                expect(playbackController.computeAndSetLiveDelay(2, manifestInfo)).toBe(10);
            });

            it('prefers liveDelay over liveDelayFragmentCount of the settings', () => {
                settings.update({ streaming: { delay: { liveDelayFragmentCount: 5, liveDelay: 40 } } });

                expect(playbackController.computeAndSetLiveDelay(2, manifestInfo)).toBe(40);
            });

            it('returns the target latency of a service description without schemeIdUri in seconds', () => {
                applyServiceDescription({ latency: { target: 5000, max: 8000, min: 3000 } });

                expect(playbackController.computeAndSetLiveDelay(2, manifestInfo)).toBe(5);
            });

            it('returns the target latency of a service description with a supported schemeIdUri in seconds', () => {
                applyServiceDescription({ schemeIdUri: 'urn:dvb:dash:lowlatency:scope:2019', latency: { target: 13000 } });

                expect(playbackController.computeAndSetLiveDelay(NaN, manifestInfo)).toBe(13);
            });

            it('ignores a service description with an unsupported schemeIdUri', () => {
                applyServiceDescription({ schemeIdUri: 'urn:dvb:dash:somescheme', latency: { target: 13000 } });

                expect(playbackController.computeAndSetLiveDelay(NaN, manifestInfo)).toBeNaN();
            });

            it.each([
                ['liveDelay', { liveDelay: 20 }, NaN, 20],
                ['liveDelayFragmentCount', { liveDelayFragmentCount: 5 }, 2, 10]
            ])('prefers %s of the settings over the service description', (_, delay, fragmentDuration, expected) => {
                settings.update({ streaming: { delay } });
                applyServiceDescription({ schemeIdUri: 'urn:dvb:dash:lowlatency:scope:2019', latency: { target: 13000 } });

                expect(playbackController.computeAndSetLiveDelay(fragmentDuration, manifestInfo)).toBe(expected);
            });

            it('returns the suggestedPresentationDelay of the manifest', () => {
                vi.spyOn(adapterMock, 'getSuggestedPresentationDelay').mockReturnValue(12);

                expect(playbackController.computeAndSetLiveDelay(NaN, manifestInfo)).toBe(12);
            });

            it('returns four times the fragment duration', () => {
                expect(playbackController.computeAndSetLiveDelay(2, manifestInfo)).toBe(8);
            });

            it('returns four times the minBufferTime of the manifest', () => {
                manifestInfo.minBufferTime = 8;

                expect(playbackController.computeAndSetLiveDelay(NaN, manifestInfo)).toBe(32);
            });
        });

        describe('video element control', () => {
            it('play starts the video element', () => {
                playbackController.play();

                expect(videoModelMock.isplaying).toBe(true);
            });

            it('pause pauses the video element', () => {
                playbackController.pause();

                expect(videoModelMock.ispaused).toBe(true);
            });

            it('isPaused returns the paused state of the video element', () => {
                expect(playbackController.isPaused()).toBe(false);

                playbackController.pause();

                expect(playbackController.isPaused()).toBe(true);
            });

            it('seek sets the current time of the video element', () => {
                playbackController.seek(10);

                expect(videoModelMock.time).toBe(10);
            });
        });

        describe('video element state', () => {
            it('isSeeking returns the seeking state of the video element', () => {
                videoModelMock.isseeking = true;

                expect(playbackController.isSeeking()).toBe(true);
            });

            it('getTime returns the current time of the video element', () => {
                videoModelMock.time = 2;

                expect(playbackController.getTime()).toBe(2);
            });

            it('getPlaybackRate returns the playback rate of the video element', () => {
                videoModelMock.playbackRate = 2;

                expect(playbackController.getPlaybackRate()).toBe(2);
            });

            it('getPlayedRanges returns the played ranges of the video element', () => {
                videoModelMock.playedRange = 3;

                expect(playbackController.getPlayedRanges()).toBe(3);
            });

            it('getEnded returns the ended state of the video element', () => {
                videoModelMock.ended = true;

                expect(playbackController.getEnded()).toBe(true);
            });
        });

        describe('video element events', () => {
            it.each([
                ['canplay', Events.CAN_PLAY],
                ['loadedmetadata', Events.PLAYBACK_METADATA_LOADED]
            ])('triggers the event for %s', (videoEvent, event) => {
                const listener = listenTo(event);

                videoModelMock.fireEvent(videoEvent);

                expect(listener).toHaveBeenCalledOnce();
            });

            it('triggers PLAYBACK_STARTED with the current time for play', () => {
                videoModelMock.time = 10;
                const listener = listenTo(Events.PLAYBACK_STARTED);

                videoModelMock.fireEvent('play');

                expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ startTime: 10 }));
            });

            it.each([
                ['playing', Events.PLAYBACK_PLAYING],
                ['waiting', Events.PLAYBACK_WAITING]
            ])('triggers the event with the current time as playingTime for %s', (videoEvent, event) => {
                videoModelMock.time = 10;
                const listener = listenTo(event);

                videoModelMock.fireEvent(videoEvent);

                expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ playingTime: 10 }));
            });

            it('triggers PLAYBACK_PAUSED with the ended state for pause', () => {
                videoModelMock.ended = true;
                const listener = listenTo(Events.PLAYBACK_PAUSED);

                videoModelMock.fireEvent('pause');

                expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ended: true }));
            });

            it('triggers PLAYBACK_SEEKING with the current time and the stream id for seeking', () => {
                videoModelMock.time = 10;
                const listener = listenTo(Events.PLAYBACK_SEEKING);

                videoModelMock.fireEvent('seeking');

                expect(listener).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ seekTime: 10, streamId: STREAM_ID })
                );
            });

            it.each([
                ['seeked', Events.PLAYBACK_SEEKED],
                ['progress', Events.PLAYBACK_PROGRESS]
            ])('triggers the event with the stream id for %s', (videoEvent, event) => {
                const listener = listenTo(event);

                videoModelMock.fireEvent(videoEvent);

                expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ streamId: STREAM_ID }));
            });

            it('triggers PLAYBACK_RATE_CHANGED with the playback rate for ratechange', () => {
                videoModelMock.playbackRate = 2;
                const listener = listenTo(Events.PLAYBACK_RATE_CHANGED);

                videoModelMock.fireEvent('ratechange');

                expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ playbackRate: 2 }));
            });

            it('pauses and triggers PLAYBACK_ENDED with isLast of the active stream for ended', () => {
                vi.spyOn(streamControllerMock, 'getActiveStreamInfo').mockReturnValue({ id: STREAM_ID, isLast: true });
                const listener = listenTo(Events.PLAYBACK_ENDED);

                videoModelMock.fireEvent('ended');

                expect(videoModelMock.ispaused).toBe(true);
                expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ isLast: true }));
            });

            it('triggers PLAYBACK_ERROR with the error of the video element for error', () => {
                const listener = listenTo(Events.PLAYBACK_ERROR);

                videoModelMock.fireEvent('error', [{ target: { error: { code: 3, message: 'error' } } }]);

                expect(listener).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ error: { code: 3, message: 'error' } })
                );
            });

            it('triggers PLAYBACK_STALLED with the native event for stalled', () => {
                const nativeEvent = { type: 'stalled' };
                const listener = listenTo(Events.PLAYBACK_STALLED);

                videoModelMock.fireEvent('stalled', [nativeEvent]);

                expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ e: { type: 'stalled' } }));
            });

            it('triggers PLAYBACK_TIME_UPDATED with the time, the time to the stream end and the stream id for timeupdate', () => {
                videoModelMock.time = 100;
                const listener = listenTo(Events.PLAYBACK_TIME_UPDATED);

                videoModelMock.fireEvent('timeupdate');

                // The stream ends at start 10 + duration 600
                expect(listener).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ time: 100, timeToEnd: 510, streamId: STREAM_ID })
                );
            });
        });
    });
});
