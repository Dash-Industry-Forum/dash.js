import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import VideoModel from '../../../../src/streaming/models/VideoModel.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';

describe('VideoModel', () => {
    const { HAVE_NOTHING, HAVE_METADATA, HAVE_CURRENT_DATA, HAVE_FUTURE_DATA, HAVE_ENOUGH_DATA } =
        Constants.VIDEO_ELEMENT_READY_STATES;
    let context;
    let settings;
    let eventBus;
    let element;
    let resizeObservers;

    function createRanges(ranges) {
        return {
            length: ranges.length,
            start: (i) => ranges[i][0],
            end: (i) => ranges[i][1]
        };
    }

    // A plain object in place of an HTMLMediaElement: it keeps listeners and dispatches events synchronously
    function createElement(overrides = {}) {
        const listeners = {};
        const stub = {
            nodeName: 'VIDEO',
            readyState: HAVE_NOTHING,
            playbackRate: 1,
            currentTime: 0,
            paused: false,
            seeking: false,
            ended: false,
            autoplay: false,
            src: '',
            played: createRanges([[0, 2]]),
            buffered: createRanges([]),
            clientWidth: 640,
            clientHeight: 360,
            videoWidth: 1280,
            videoHeight: 720,
            textTracks: [],
            parentNode: { getBoundingClientRect: () => ({ top: 10, left: 20 }) },
            getBoundingClientRect: () => ({ top: 15, left: 50 }),
            addEventListener: vi.fn((type, callback) => {
                listeners[type] = [...(listeners[type] || []), callback];
            }),
            removeEventListener: vi.fn((type, callback) => {
                listeners[type] = (listeners[type] || []).filter((cb) => cb !== callback);
            }),
            dispatchEvent: vi.fn((event) => {
                (listeners[event.type] || []).forEach((callback) => callback(event));
            }),
            listenerCount: (type) => (listeners[type] || []).length,
            play: vi.fn(() => Promise.resolve()),
            pause: vi.fn(),
            load: vi.fn(),
            removeAttribute: vi.fn(),
            appendChild: vi.fn(),
            removeChild: vi.fn(),
            addTextTrack: vi.fn((kind, label, language) => {
                const track = { kind, label, language };
                stub.textTracks.push(track);
                return track;
            }),
            ...overrides
        };
        return stub;
    }

    function fire(type) {
        element.dispatchEvent({ type });
    }

    function createUnderTest() {
        const videoModel = VideoModel(context).getInstance();
        videoModel.setElement(element);
        return videoModel;
    }

    function createUnderTestWithFailingSeek(error, failures = 1) {
        let currentTime = 0;
        let remainingFailures = failures;
        const setter = vi.fn((value) => {
            if (remainingFailures > 0) {
                remainingFailures--;
                throw error;
            }
            currentTime = value;
        });
        element = createElement();
        Object.defineProperty(element, 'currentTime', { get: () => currentTime, set: setter });
        return { videoModel: createUnderTest(), setter };
    }

    function enableSyntheticStallEvents(ignoreReadyState) {
        settings.update({ streaming: { buffer: { syntheticStallEvents: { enabled: true, ignoreReadyState } } } });
    }

    function listenOnElement(type) {
        const listener = vi.fn();
        element.addEventListener(type, listener);
        return listener;
    }

    beforeEach(() => {
        context = {};
        settings = Settings(context).getInstance();
        eventBus = EventBus(context).getInstance();
        element = createElement();
        resizeObservers = [];
        vi.stubGlobal('ResizeObserver', class {
            constructor(callback) {
                this.callback = callback;
                this.observe = vi.fn();
                this.unobserve = vi.fn();
                this.disconnect = vi.fn();
                resizeObservers.push(this);
            }
        });
    });

    afterEach(() => {
        VideoModel(context).getInstance().reset();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    describe('setElement', () => {
        // The old test file set the same element on a shared instance before every test, which covered this path
        it('keeps the stored element when the same element is set again', () => {
            const videoModel = createUnderTest();

            videoModel.setElement(element);

            expect(videoModel.getElement()).toBe(element);
        });

        [
            { name: 'a video element', nodeName: 'VIDEO' },
            { name: 'an audio element', nodeName: 'AUDIO' },
            { name: 'a lower case node name', nodeName: 'video' }
        ].forEach(({ name, nodeName }) => {
            it(`stores and observes ${name}`, () => {
                element = createElement({ nodeName });

                const videoModel = createUnderTest();

                expect(videoModel.getElement()).toBe(element);
                expect(resizeObservers[0].observe).toHaveBeenCalledWith(element);
            });
        });

        it('throws for an element that is neither video nor audio', () => {
            const videoModel = VideoModel(context).getInstance();
            const div = createElement({ nodeName: 'DIV' });

            expect(() => videoModel.setElement(div)).toThrow('element is not video or audio DOM type!');
            // Current behaviour, not the intended one (#5293): the rejected element is stored anyway
            expect(videoModel.getElement()).toBe(div);
        });

        it('stops observing the previous element when another one is set', () => {
            const videoModel = createUnderTest();
            const other = createElement();

            videoModel.setElement(other);

            expect(resizeObservers[0].unobserve).toHaveBeenCalledWith(element);
            expect(resizeObservers[0].observe).toHaveBeenLastCalledWith(other);
        });

        it('removes the element when null is set', () => {
            const videoModel = createUnderTest();

            videoModel.setElement(null);

            expect(videoModel.getElement()).toBe(null);
            expect(resizeObservers[0].unobserve).toHaveBeenCalledWith(element);
        });

        it('triggers VIDEO_ELEMENT_RESIZED when the resize observer reports a change', () => {
            createUnderTest();
            const onResized = vi.fn();
            eventBus.on(Events.VIDEO_ELEMENT_RESIZED, onResized);

            resizeObservers[0].callback();

            expect(onResized).toHaveBeenCalledOnce();
        });

        it('works when ResizeObserver is not available', () => {
            vi.stubGlobal('ResizeObserver', undefined);

            const videoModel = createUnderTest();

            expect(videoModel.getElement()).toBe(element);
        });

        it('ignores errors of the resize observer', () => {
            const videoModel = createUnderTest();
            resizeObservers[0].observe.mockImplementation(() => {
                throw new Error('observe');
            });
            resizeObservers[0].unobserve.mockImplementation(() => {
                throw new Error('unobserve');
            });
            const other = createElement();

            videoModel.setElement(other);

            expect(videoModel.getElement()).toBe(other);
        });
    });

    describe('reset', () => {
        it('stops observing the element and disconnects the resize observer', () => {
            const videoModel = createUnderTest();

            videoModel.reset();

            expect(resizeObservers[0].unobserve).toHaveBeenCalledWith(element);
            expect(resizeObservers[0].disconnect).toHaveBeenCalledOnce();
        });

        it('ignores errors while disconnecting the resize observer', () => {
            const videoModel = createUnderTest();
            resizeObservers[0].disconnect.mockImplementation(() => {
                throw new Error('disconnect');
            });

            expect(() => videoModel.reset()).not.toThrow();
        });

        it('clears the stalled streams', () => {
            const videoModel = createUnderTest();
            videoModel.setStallState('video', true);

            videoModel.reset();

            expect(videoModel.isStalled()).toBe(false);
        });

        it('cancels a pending retry of setting the current time', () => {
            vi.useFakeTimers();
            const { videoModel, setter } = createUnderTestWithFailingSeek({ code: 11, INVALID_STATE_ERR: 11 });
            videoModel.setCurrentTime(10);
            fire('loadedmetadata');

            videoModel.reset();
            vi.advanceTimersByTime(400);

            expect(setter).toHaveBeenCalledOnce();
        });
    });

    describe('destroy', () => {
        it('removes the element and the rendering divs', () => {
            const videoModel = createUnderTest();
            videoModel.setVttRenderingDiv({});
            videoModel.setTTMLRenderingDiv({ style: {} });

            videoModel.destroy();

            expect(videoModel.getElement()).toBe(null);
            expect(videoModel.getVttRenderingDiv()).toBe(null);
            expect(videoModel.getTTMLRenderingDiv()).toBe(null);
        });
    });

    describe('setConfig', () => {
        it('uses the settings of the configuration', () => {
            const videoModel = createUnderTest();
            const otherSettings = Settings({}).getInstance();
            otherSettings.update({ streaming: { abr: { usePixelRatioInLimitBitrateByPortal: true } } });
            vi.stubGlobal('devicePixelRatio', 2);

            videoModel.setConfig({ settings: otherSettings });

            expect(videoModel.getVideoElementSize()).toEqual({ elementWidth: 1280, elementHeight: 720 });
        });

        [
            { name: 'no configuration', config: undefined },
            { name: 'a configuration without settings', config: {} }
        ].forEach(({ name, config }) => {
            it(`keeps the settings for ${name}`, () => {
                const videoModel = createUnderTest();
                settings.update({ streaming: { abr: { usePixelRatioInLimitBitrateByPortal: true } } });
                vi.stubGlobal('devicePixelRatio', 2);

                videoModel.setConfig(config);

                expect(videoModel.getVideoElementSize()).toEqual({ elementWidth: 1280, elementHeight: 720 });
            });
        });
    });

    describe('getVideoElementSize', () => {
        it('returns the client size when the pixel ratio is not used', () => {
            const videoModel = createUnderTest();
            vi.stubGlobal('devicePixelRatio', 2);

            const size = videoModel.getVideoElementSize();

            expect(size).toEqual({ elementWidth: 640, elementHeight: 360 });
        });
    });

    describe('setPlaybackRate', () => {
        [
            { readyState: HAVE_NOTHING, ignoreReadyState: true, rate: 0 },
            { readyState: HAVE_FUTURE_DATA, ignoreReadyState: false, rate: 0.5 }
        ].forEach(({ readyState, ignoreReadyState, rate }) => {
            it(`sets the rate at ready state ${readyState} when ignoreReadyState is ${ignoreReadyState}`, () => {
                const videoModel = createUnderTest();
                element.playbackRate = 1;
                element.readyState = readyState;

                videoModel.setPlaybackRate(rate, ignoreReadyState);

                expect(element.playbackRate).toBe(rate);
            });
        });

        it('waits for canplay before it sets the rate when the element has no future data', () => {
            const videoModel = createUnderTest();
            element.readyState = HAVE_CURRENT_DATA;

            videoModel.setPlaybackRate(2);
            const rateBeforeCanPlay = element.playbackRate;
            fire('canplay');

            expect(rateBeforeCanPlay).toBe(1);
            expect(element.playbackRate).toBe(2);
            expect(element.listenerCount('canplay')).toBe(0);
        });

        it('does nothing without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            videoModel.setPlaybackRate(2, true);

            expect(videoModel.getPlaybackRate()).toBe(null);
        });
    });

    describe('setCurrentTime', () => {
        it('sets the current time at once when the element has metadata', () => {
            const videoModel = createUnderTest();
            element.readyState = HAVE_METADATA;

            videoModel.setCurrentTime(10);

            expect(element.currentTime).toBe(10);
            expect(videoModel.isSeeking()).toBe(false);
        });

        it('reports the target time and seeking until the element has metadata', () => {
            const videoModel = createUnderTest();

            videoModel.setCurrentTime(10);
            const pending = { time: videoModel.getTime(), seeking: videoModel.isSeeking() };
            fire('loadedmetadata');

            expect(pending).toEqual({ time: 10, seeking: true });
            expect(element.currentTime).toBe(10);
            expect(videoModel.getTime()).toBe(10);
            expect(videoModel.isSeeking()).toBe(false);
        });

        it('applies only the last time when it is called again before the element has metadata', () => {
            const videoModel = createUnderTest();
            videoModel.setCurrentTime(10);

            videoModel.setCurrentTime(20);
            const listenersBeforeMetadata = element.listenerCount('loadedmetadata');
            fire('loadedmetadata');

            expect(listenersBeforeMetadata).toBe(1);
            expect(element.currentTime).toBe(20);
            expect(element.listenerCount('loadedmetadata')).toBe(0);
        });

        it('does not set the time again when the element is already at that time', () => {
            const { videoModel, setter } = createUnderTestWithFailingSeek(null, 0);
            element.readyState = HAVE_METADATA;

            videoModel.setCurrentTime(0);

            expect(setter).not.toHaveBeenCalled();
            expect(videoModel.isSeeking()).toBe(false);
        });

        it('does not set a time of NaN', () => {
            const { videoModel, setter } = createUnderTestWithFailingSeek(null, 0);
            element.readyState = HAVE_METADATA;

            videoModel.setCurrentTime(NaN);

            expect(setter).not.toHaveBeenCalled();
        });

        it('does nothing when the element is removed before it has metadata', () => {
            const videoModel = createUnderTest();
            const oldElement = element;
            videoModel.setCurrentTime(10);
            videoModel.setElement(null);

            fire('loadedmetadata');

            expect(oldElement.currentTime).toBe(0);
        });

        it('does nothing without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            videoModel.setCurrentTime(10);

            expect(videoModel.getTime()).toBe(null);
            expect(videoModel.isSeeking()).toBe(null);
        });

        it('sets a time outside the buffered ranges as it is without stickToBuffered', () => {
            element.buffered = createRanges([[2, 8]]);
            element.readyState = HAVE_METADATA;
            const videoModel = createUnderTest();

            videoModel.setCurrentTime(30);

            expect(element.currentTime).toBe(30);
        });

        describe('with stickToBuffered', () => {
            [
                { name: 'inside a buffered range', time: 5, expected: 5 },
                { name: 'before the first range, closest to its start', time: 1, expected: 2 },
                { name: 'between ranges, closest to the end of the first', time: 9, expected: 8 },
                { name: 'between ranges, closest to the start of the second', time: 11, expected: 12 },
                { name: 'after the last range', time: 30, expected: 20 }
            ].forEach(({ name, time, expected }) => {
                it(`moves time ${time} ${name} to ${expected}`, () => {
                    element.buffered = createRanges([[2, 8], [12, 20]]);
                    element.readyState = HAVE_METADATA;
                    const videoModel = createUnderTest();

                    videoModel.setCurrentTime(time, true);

                    expect(element.currentTime).toBe(expected);
                });
            });

            it('keeps the time when the element has no buffered ranges object', () => {
                element.buffered = null;
                element.readyState = HAVE_METADATA;
                const videoModel = createUnderTest();

                videoModel.setCurrentTime(7, true);

                expect(element.currentTime).toBe(7);
            });
        });

        it('retries after 400 ms when the element throws an invalid state error at ready state 0', () => {
            vi.useFakeTimers();
            const { videoModel, setter } = createUnderTestWithFailingSeek({ code: 11, INVALID_STATE_ERR: 11 });
            videoModel.setCurrentTime(10);

            fire('loadedmetadata');
            const timeBeforeRetry = element.currentTime;
            vi.advanceTimersByTime(400);

            expect(timeBeforeRetry).toBe(0);
            expect(setter).toHaveBeenCalledTimes(2);
            expect(element.currentTime).toBe(10);
            expect(videoModel.isSeeking()).toBe(false);
        });

        [
            { name: 'another error', readyState: HAVE_NOTHING, error: { code: 1, INVALID_STATE_ERR: 11 } },
            {
                name: 'an invalid state error at ready state 1',
                readyState: HAVE_METADATA,
                error: { code: 11, INVALID_STATE_ERR: 11 }
            }
        ].forEach(({ name, readyState, error }) => {
            it(`does not retry for ${name}`, () => {
                vi.useFakeTimers();
                const { videoModel, setter } = createUnderTestWithFailingSeek(error);
                element.readyState = readyState;

                videoModel.setCurrentTime(10);
                fire('loadedmetadata');
                vi.advanceTimersByTime(400);

                expect(setter).toHaveBeenCalledOnce();
                // Current behaviour, not the intended one (#5293): the target time stays pending after the failed seek,
                // so getTime returns it and isSeeking stays true until the next seek
                expect(videoModel.getTime()).toBe(10);
                expect(videoModel.isSeeking()).toBe(true);
            });
        });
    });

    describe('setStallState', () => {
        describe('with synthetic stall events enabled', () => {
            it('sets the playback rate to 0 on stall when the element has future data', () => {
                enableSyntheticStallEvents(false);
                const videoModel = createUnderTest();
                videoModel.setConfig({ settings });
                element.playbackRate = 1;
                element.readyState = HAVE_FUTURE_DATA;

                videoModel.setStallState('video', true);

                expect(element.playbackRate).toBe(0);
            });

            it('dispatches a waiting event on stall when the element has future data', () => {
                enableSyntheticStallEvents(false);
                const videoModel = createUnderTest();
                videoModel.setConfig({ settings });
                element.readyState = HAVE_FUTURE_DATA;
                const onWaiting = listenOnElement('waiting');

                videoModel.setStallState('video', true);

                expect(onWaiting).toHaveBeenCalledOnce();
            });

            [
                { readyState: HAVE_NOTHING, ignoreReadyState: true },
                { readyState: HAVE_FUTURE_DATA, ignoreReadyState: false }
            ].forEach(({ readyState, ignoreReadyState }) => {
                it(`dispatches a playing event on stall end at ready state ${readyState} when ignoreReadyState is ` +
                    `${ignoreReadyState}`, () => {
                    enableSyntheticStallEvents(ignoreReadyState);
                    const videoModel = createUnderTest();
                    videoModel.setConfig({ settings });
                    element.readyState = readyState;
                    const onPlaying = listenOnElement('playing');

                    videoModel.setStallState('video', false);

                    expect(onPlaying).toHaveBeenCalledOnce();
                });
            });

            it('does not dispatch waiting when the element lacks future data and the ready state counts', () => {
                enableSyntheticStallEvents(false);
                const videoModel = createUnderTest();
                element.readyState = HAVE_CURRENT_DATA;
                const onWaiting = listenOnElement('waiting');

                videoModel.setStallState('video', true);

                expect(onWaiting).not.toHaveBeenCalled();
                expect(element.playbackRate).toBe(1);
                expect(videoModel.isStalled()).toBe(true);
            });

            it('halts playback only for the first stalled stream', () => {
                enableSyntheticStallEvents(true);
                const videoModel = createUnderTest();
                const onWaiting = listenOnElement('waiting');

                videoModel.setStallState('video', true);
                videoModel.setStallState('video', true);
                videoModel.setStallState('audio', true);

                expect(onWaiting).toHaveBeenCalledOnce();
            });

            it('restores the playback rate from before the stall', () => {
                enableSyntheticStallEvents(true);
                const videoModel = createUnderTest();
                element.playbackRate = 1.5;
                videoModel.setStallState('video', true);

                videoModel.setStallState('video', false);

                expect(element.playbackRate).toBe(1.5);
                expect(videoModel.isStalled()).toBe(false);
            });

            it('resumes only when no stream is stalled any more', () => {
                enableSyntheticStallEvents(true);
                const videoModel = createUnderTest();
                videoModel.setStallState('video', true);
                videoModel.setStallState('audio', true);
                const onPlaying = listenOnElement('playing');

                videoModel.setStallState('video', false);
                const rateWhileAudioStalled = element.playbackRate;
                videoModel.setStallState('audio', false);

                expect(rateWhileAudioStalled).toBe(0);
                expect(onPlaying).toHaveBeenCalledOnce();
                expect(element.playbackRate).toBe(1);
            });

            it('restores the rate without dispatching playing when the element is paused', () => {
                enableSyntheticStallEvents(true);
                const videoModel = createUnderTest();
                videoModel.setStallState('video', true);
                element.paused = true;
                const onPlaying = listenOnElement('playing');

                videoModel.setStallState('video', false);

                expect(element.playbackRate).toBe(1);
                expect(onPlaying).not.toHaveBeenCalled();
            });

            it('overwrites the playback rate when a stream that never stalled ends its stall', () => {
                enableSyntheticStallEvents(true);
                const videoModel = createUnderTest();
                element.playbackRate = 1.5;

                videoModel.setStallState('video', false);

                // Current behaviour, not the intended one (#5293): resume() runs although nothing was stalled and sets
                // the rate saved at the last stall, or 1 if there was none
                expect(element.playbackRate).toBe(1);
            });

            it('waits for canplay before it resumes when the element lacks future data', () => {
                enableSyntheticStallEvents(false);
                const videoModel = createUnderTest();
                element.readyState = HAVE_CURRENT_DATA;
                const onPlaying = listenOnElement('playing');

                videoModel.setStallState('video', false);
                const callsBeforeCanPlay = onPlaying.mock.calls.length;
                fire('canplay');

                expect(callsBeforeCanPlay).toBe(0);
                expect(onPlaying).toHaveBeenCalledOnce();
            });

            it('replaces a pending resume when the stall ends again before canplay', () => {
                enableSyntheticStallEvents(false);
                const videoModel = createUnderTest();
                element.readyState = HAVE_CURRENT_DATA;
                const onPlaying = listenOnElement('playing');

                videoModel.setStallState('video', false);
                videoModel.setStallState('audio', false);
                fire('canplay');

                expect(onPlaying).toHaveBeenCalledOnce();
            });
        });

        describe('with synthetic stall events disabled', () => {
            it('marks the stream as stalled without changing the playback', () => {
                const videoModel = createUnderTest();
                element.readyState = HAVE_FUTURE_DATA;
                const onWaiting = listenOnElement('waiting');

                videoModel.setStallState('video', true);

                expect(videoModel.isStalled()).toBe(true);
                expect(element.playbackRate).toBe(1);
                expect(onWaiting).not.toHaveBeenCalled();
            });

            it('ends the stall without dispatching playing', () => {
                const videoModel = createUnderTest();
                videoModel.setStallState('video', true);
                const onPlaying = listenOnElement('playing');

                videoModel.setStallState('video', false);

                expect(videoModel.isStalled()).toBe(false);
                expect(onPlaying).not.toHaveBeenCalled();
            });
        });

        [
            { name: 'a type of null', type: null, seeking: false },
            { name: 'a seeking element', type: 'video', seeking: true }
        ].forEach(({ name, type, seeking }) => {
            it(`ignores a stall for ${name}`, () => {
                const videoModel = createUnderTest();
                element.seeking = seeking;

                videoModel.setStallState(type, true);

                expect(videoModel.isStalled()).toBe(false);
            });
        });

        it('ignores a stall without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            videoModel.setStallState('video', true);

            expect(videoModel.isStalled()).toBe(false);
        });

        it('ignores the end of a stall for a type of null', () => {
            const videoModel = createUnderTest();
            videoModel.setStallState('video', true);

            videoModel.setStallState(null, false);

            expect(videoModel.isStalled()).toBe(true);
        });
    });

    describe('on PLAYBACK_PLAYING', () => {
        it('dispatches waiting when a stream is stalled and the playback rate is 0', () => {
            const videoModel = createUnderTest();
            videoModel.initialize();
            videoModel.setStallState('video', true);
            element.playbackRate = 0;
            const onWaiting = listenOnElement('waiting');

            eventBus.trigger(Events.PLAYBACK_PLAYING);

            expect(onWaiting).toHaveBeenCalledOnce();
        });

        [
            { name: 'no stream is stalled', stalled: false, playbackRate: 0 },
            { name: 'the playback rate is not 0', stalled: true, playbackRate: 1 }
        ].forEach(({ name, stalled, playbackRate }) => {
            it(`does not dispatch waiting when ${name}`, () => {
                const videoModel = createUnderTest();
                videoModel.initialize();
                videoModel.setStallState('video', stalled);
                element.playbackRate = playbackRate;
                const onWaiting = listenOnElement('waiting');

                eventBus.trigger(Events.PLAYBACK_PLAYING);

                expect(onWaiting).not.toHaveBeenCalled();
            });
        });

        it('stops listening after reset', () => {
            const videoModel = createUnderTest();
            videoModel.initialize();
            videoModel.reset();
            videoModel.setStallState('video', true);
            element.playbackRate = 0;
            const onWaiting = listenOnElement('waiting');

            eventBus.trigger(Events.PLAYBACK_PLAYING);

            expect(onWaiting).not.toHaveBeenCalled();
        });
    });

    describe('setSource', () => {
        it('sets the source of the element', () => {
            const videoModel = createUnderTest();

            videoModel.setSource('blob:https://example.com/1');

            expect(videoModel.getSource()).toBe('blob:https://example.com/1');
        });

        it('removes the source attribute and reloads the element when the source is empty', () => {
            const videoModel = createUnderTest();

            videoModel.setSource(null);

            expect(element.removeAttribute).toHaveBeenCalledWith('src');
            expect(element.load).toHaveBeenCalledOnce();
        });

        it('does nothing without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            videoModel.setSource('blob:https://example.com/1');

            expect(videoModel.getSource()).toBe(null);
        });
    });

    describe('setDisableRemotePlayback', () => {
        it('sets disableRemotePlayback on the element', () => {
            const videoModel = createUnderTest();

            videoModel.setDisableRemotePlayback(true);

            expect(element.disableRemotePlayback).toBe(true);
        });

        it('does nothing without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            expect(() => videoModel.setDisableRemotePlayback(true)).not.toThrow();
        });
    });

    describe('rendering divs', () => {
        it('stores the TTML rendering div and styles it to overlay the video', () => {
            const videoModel = createUnderTest();
            const div = { style: {} };

            videoModel.setTTMLRenderingDiv(div);

            expect(videoModel.getTTMLRenderingDiv()).toBe(div);
            expect(div.style).toEqual({
                position: 'absolute',
                display: 'flex',
                overflow: 'hidden',
                pointerEvents: 'none',
                top: 0,
                left: 0
            });
        });

        it('stores the VTT rendering div', () => {
            const videoModel = createUnderTest();
            const div = {};

            videoModel.setVttRenderingDiv(div);

            expect(videoModel.getVttRenderingDiv()).toBe(div);
        });
    });

    describe('getPlaybackQuality', () => {
        it('returns the result of getVideoPlaybackQuality when the element has it', () => {
            const quality = { droppedVideoFrames: 1, totalVideoFrames: 100 };
            element = createElement({ getVideoPlaybackQuality: () => quality });
            const videoModel = createUnderTest();

            const result = videoModel.getPlaybackQuality();

            expect(result).toBe(quality);
        });

        it('builds the quality from the webkit frame counters', () => {
            element = createElement({ webkitDroppedFrameCount: 2, webkitDecodedFrameCount: 98 });
            const videoModel = createUnderTest();

            const result = videoModel.getPlaybackQuality();

            expect(result).toEqual({ droppedVideoFrames: 2, totalVideoFrames: 100, creationTime: expect.any(Date) });
        });

        it('returns null when the element offers no frame counters', () => {
            const videoModel = createUnderTest();

            const result = videoModel.getPlaybackQuality();

            expect(result).toBe(null);
        });

        it('returns null without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            const result = videoModel.getPlaybackQuality();

            expect(result).toBe(null);
        });
    });

    describe('play', () => {
        it('enables autoplay and starts the element', () => {
            const videoModel = createUnderTest();

            videoModel.play();

            expect(element.autoplay).toBe(true);
            expect(element.play).toHaveBeenCalledOnce();
        });

        [
            { name: 'NotAllowedError', triggered: true },
            { name: 'AbortError', triggered: false }
        ].forEach(({ name, triggered }) => {
            it(`${triggered ? 'triggers' : 'does not trigger'} PLAYBACK_NOT_ALLOWED when play fails with ${name}`,
                async () => {
                    const rejection = Promise.reject(Object.assign(new Error('play failed'), { name }));
                    element.play.mockReturnValue(rejection);
                    const videoModel = createUnderTest();
                    const onNotAllowed = vi.fn();
                    eventBus.on(Events.PLAYBACK_NOT_ALLOWED, onNotAllowed);

                    videoModel.play();
                    await rejection.catch(() => {});
                    await Promise.resolve();

                    expect(onNotAllowed).toHaveBeenCalledTimes(triggered ? 1 : 0);
                });
        });

        it('works with an element whose play returns no promise', () => {
            element.play.mockReturnValue(undefined);
            const videoModel = createUnderTest();

            expect(() => videoModel.play()).not.toThrow();
            expect(element.play).toHaveBeenCalledOnce();
        });

        it('does nothing without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            expect(() => videoModel.play()).not.toThrow();
        });
    });

    describe('pause', () => {
        it('pauses the element and disables autoplay', () => {
            element.autoplay = true;
            const videoModel = createUnderTest();

            videoModel.pause();

            expect(element.pause).toHaveBeenCalledOnce();
            expect(element.autoplay).toBe(false);
        });

        it('does nothing without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            expect(() => videoModel.pause()).not.toThrow();
        });
    });

    describe('element getters', () => {
        [
            { getter: 'isPaused', property: 'paused', value: true, empty: null },
            { getter: 'isSeeking', property: 'seeking', value: true, empty: null },
            { getter: 'getTime', property: 'currentTime', value: 12, empty: null },
            { getter: 'getPlaybackRate', property: 'playbackRate', value: 2, empty: null },
            { getter: 'getPlayedRanges', property: 'played', value: createRanges([[1, 3]]), empty: null },
            { getter: 'getEnded', property: 'ended', value: true, empty: null },
            { getter: 'getReadyState', property: 'readyState', value: HAVE_ENOUGH_DATA, empty: NaN },
            { getter: 'getBufferRange', property: 'buffered', value: createRanges([[0, 5]]), empty: null },
            { getter: 'getClientWidth', property: 'clientWidth', value: 300, empty: NaN },
            { getter: 'getClientHeight', property: 'clientHeight', value: 200, empty: NaN },
            { getter: 'getVideoWidth', property: 'videoWidth', value: 1920, empty: NaN },
            { getter: 'getVideoHeight', property: 'videoHeight', value: 1080, empty: NaN },
            { getter: 'getTextTracks', property: 'textTracks', value: [{ kind: 'subtitles' }], empty: [] }
        ].forEach(({ getter, property, value, empty }) => {
            it(`${getter} returns the ${property} of the element`, () => {
                element[property] = value;
                const videoModel = createUnderTest();

                const result = videoModel[getter]();

                expect(result).toBe(value);
            });

            it(`${getter} returns ${JSON.stringify(empty)} without an element`, () => {
                const videoModel = VideoModel(context).getInstance();

                const result = videoModel[getter]();

                expect(result).toEqual(empty);
            });
        });
    });

    describe('getVideoRelativeOffsetTop and getVideoRelativeOffsetLeft', () => {
        function getOffset(videoModel) {
            return { top: videoModel.getVideoRelativeOffsetTop(), left: videoModel.getVideoRelativeOffsetLeft() };
        }

        it('return the offset of the element to its parent', () => {
            const videoModel = createUnderTest();

            const offset = getOffset(videoModel);

            expect(offset).toEqual({ top: 5, left: 30 });
        });

        it('return the offset to the shadow host when the parent is a shadow root', () => {
            element.parentNode = { host: { getBoundingClientRect: () => ({ top: 0, left: 0 }) } };
            const videoModel = createUnderTest();

            const offset = getOffset(videoModel);

            expect(offset).toEqual({ top: 15, left: 50 });
        });

        it('return NaN without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            const offset = getOffset(videoModel);

            expect(offset).toEqual({ top: NaN, left: NaN });
        });

        it('throw for an element without a parent', () => {
            element.parentNode = null;
            const videoModel = createUnderTest();

            // Current behaviour, not the intended one (#5293): parentNode.host is read before the parent is checked, so
            // a detached element throws instead of returning NaN
            expect(() => videoModel.getVideoRelativeOffsetTop()).toThrow(TypeError);
            expect(() => videoModel.getVideoRelativeOffsetLeft()).toThrow(TypeError);
        });
    });

    describe('getTextTrack', () => {
        const track = { kind: 'subtitles', label: '1', language: 'en', isTTML: true, isEmbedded: false };

        [
            { name: 'all properties match', args: ['subtitles', '1', 'en', true, false], expected: track },
            { name: 'the label matches loosely', args: ['subtitles', 1, 'en', true, false], expected: track },
            { name: 'no label is given', args: ['subtitles', undefined, 'en', true, false], expected: track },
            { name: 'the kind differs', args: ['captions', '1', 'en', true, false], expected: null },
            { name: 'the label differs', args: ['subtitles', '2', 'en', true, false], expected: null },
            { name: 'the language differs', args: ['subtitles', '1', 'de', true, false], expected: null },
            { name: 'isTTML differs', args: ['subtitles', '1', 'en', false, false], expected: null },
            { name: 'isEmbedded differs', args: ['subtitles', '1', 'en', true, true], expected: null }
        ].forEach(({ name, args, expected }) => {
            it(`returns ${expected ? 'the track' : 'null'} when ${name}`, () => {
                element.textTracks = [{ kind: 'metadata' }, track];
                const videoModel = createUnderTest();

                const result = videoModel.getTextTrack(...args);

                expect(result).toBe(expected);
            });
        });

        it('returns null without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            const result = videoModel.getTextTrack('subtitles', '1', 'en', true, false);

            expect(result).toBe(null);
        });
    });

    describe('addTextTrack', () => {
        it('returns an existing matching track without creating a new one', () => {
            const track = { kind: 'subtitles', label: '1', language: 'en', isTTML: false, isEmbedded: false };
            element.textTracks = [track];
            const videoModel = createUnderTest();

            const result = videoModel.addTextTrack('subtitles', '1', 'en', false, false);

            expect(result).toBe(track);
            expect(element.addTextTrack).not.toHaveBeenCalled();
        });

        it('creates a track and marks its format when none matches', () => {
            const videoModel = createUnderTest();

            const result = videoModel.addTextTrack('captions', 'cc', 'fr', true, true);

            expect(element.addTextTrack).toHaveBeenCalledWith('captions', 'cc', 'fr');
            expect(result).toEqual({ kind: 'captions', label: 'cc', language: 'fr', isTTML: true, isEmbedded: true });
        });

        it('returns null without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            const result = videoModel.addTextTrack('captions', 'cc', 'fr', true, true);

            expect(result).toBe(null);
        });
    });

    describe('appendChild', () => {
        it('appends the child and copies its format flags to the last text track', () => {
            element.textTracks = [{}, {}];
            const videoModel = createUnderTest();
            const child = { isTTML: true, isEmbedded: false };

            videoModel.appendChild(child);

            expect(element.appendChild).toHaveBeenCalledWith(child);
            expect(element.textTracks).toEqual([{}, { isTTML: true, isEmbedded: false }]);
        });

        it('leaves the text tracks unchanged for a child without format flags', () => {
            element.textTracks = [{}];
            const videoModel = createUnderTest();

            videoModel.appendChild({});

            expect(element.appendChild).toHaveBeenCalledOnce();
            expect(element.textTracks).toStrictEqual([{}]);
        });

        it('does nothing without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            expect(() => videoModel.appendChild({ isTTML: true })).not.toThrow();
        });
    });

    describe('removeChild', () => {
        it('removes the child from the element', () => {
            const videoModel = createUnderTest();
            const child = {};

            videoModel.removeChild(child);

            expect(element.removeChild).toHaveBeenCalledWith(child);
        });

        it('does nothing without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            expect(() => videoModel.removeChild({})).not.toThrow();
        });
    });

    describe('addEventListener and removeEventListener', () => {
        it('add and remove listeners on the element', () => {
            const videoModel = createUnderTest();
            const listener = vi.fn();

            videoModel.addEventListener('timeupdate', listener);
            fire('timeupdate');
            videoModel.removeEventListener('timeupdate', listener);
            fire('timeupdate');

            expect(listener).toHaveBeenCalledOnce();
        });

        it('do nothing without an element', () => {
            const videoModel = VideoModel(context).getInstance();

            expect(() => {
                videoModel.addEventListener('timeupdate', vi.fn());
                videoModel.removeEventListener('timeupdate', vi.fn());
            }).not.toThrow();
        });
    });

    describe('waitForReadyState', () => {
        it('calls the callback at once and returns null for HAVE_NOTHING', () => {
            const videoModel = createUnderTest();
            const callback = vi.fn();

            const result = videoModel.waitForReadyState(HAVE_NOTHING, callback);

            expect(result).toBe(null);
            expect(callback).toHaveBeenCalledOnce();
        });

        it('calls the callback at once when the ready state has been reached', () => {
            element.readyState = HAVE_ENOUGH_DATA;
            const videoModel = createUnderTest();
            const callback = vi.fn();

            const result = videoModel.waitForReadyState(HAVE_FUTURE_DATA, callback);

            expect(result).toBe(null);
            expect(callback).toHaveBeenCalledOnce();
        });

        [
            { readyState: HAVE_METADATA, event: 'loadedmetadata' },
            { readyState: HAVE_CURRENT_DATA, event: 'loadeddata' },
            { readyState: HAVE_FUTURE_DATA, event: 'canplay' },
            { readyState: HAVE_ENOUGH_DATA, event: 'canplaythrough' }
        ].forEach(({ readyState, event }) => {
            it(`calls the callback once on ${event} when waiting for ready state ${readyState}`, () => {
                const videoModel = createUnderTest();
                const callback = vi.fn();

                const result = videoModel.waitForReadyState(readyState, callback);
                fire(event);
                fire(event);

                expect(result).toEqual({ func: expect.any(Function), event });
                expect(callback).toHaveBeenCalledOnce();
                expect(callback).toHaveBeenCalledWith(event);
            });
        });
    });
});
