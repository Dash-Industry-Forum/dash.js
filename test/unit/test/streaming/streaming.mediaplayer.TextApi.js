import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import TextApi from '../../../../src/streaming/mediaplayer/TextApi.js';
import {
    ELEMENT_NOT_ATTACHED_ERROR,
    PLAYBACK_NOT_INITIALIZED_ERROR
} from '../../../../src/streaming/mediaplayer/MediaPlayerApiErrors.js';

describe('TextApi', () => {
    const STREAM_INFO = { id: 'stream-1' };
    let context;
    let state;

    function createUnderTest(stateOverrides = {}) {
        state = { ...state, ...stateOverrides };
        const textApi = TextApi(context).create();
        textApi.setConfig({ state });
        return textApi;
    }

    function createTextController() {
        return {
            enableText: vi.fn(() => true),
            enableForcedTextStreaming: vi.fn(() => true),
            isTextEnabled: vi.fn(() => true),
            setTextTrack: vi.fn(),
            getCurrentTrackIdx: vi.fn(() => 2)
        };
    }

    function createVideoModel(element = {}) {
        return {
            getElement: vi.fn(() => element),
            getTTMLRenderingDiv: vi.fn(() => null),
            setTTMLRenderingDiv: vi.fn(),
            setVttRenderingDiv: vi.fn()
        };
    }

    beforeEach(() => {
        context = {};
        state = {
            playbackInitialized: true,
            streamController: { getActiveStreamInfo: vi.fn(() => STREAM_INFO) },
            textController: createTextController(),
            videoModel: createVideoModel()
        };
    });

    describe('setConfig', () => {
        [
            { title: 'no config', config: undefined },
            { title: 'a config without state', config: {} }
        ].forEach(({ title, config }) => {
            it(`keeps the previous state when called with ${title}`, () => {
                const textApi = createUnderTest();

                textApi.setConfig(config);

                expect(textApi.enableText(true)).toBe(true);
                expect(state.textController.enableText).toHaveBeenCalledWith(STREAM_INFO.id, true);
            });
        });

        it('uses the state of the latest config', () => {
            const textApi = createUnderTest();
            const otherTextController = createTextController();

            textApi.setConfig({ state: { ...state, textController: otherTextController } });
            textApi.enableText(false);

            expect(otherTextController.enableText).toHaveBeenCalledWith(STREAM_INFO.id, false);
            expect(state.textController.enableText).not.toHaveBeenCalled();
        });
    });

    // Methods that need an active stream and a text controller
    const STREAM_METHODS = [
        { method: 'enableText', args: [true], controllerMethod: 'enableText', withoutStream: false },
        { method: 'enableForcedTextStreaming', args: [true], controllerMethod: 'enableForcedTextStreaming', withoutStream: false },
        { method: 'isTextEnabled', args: [], controllerMethod: 'isTextEnabled', withoutStream: false },
        { method: 'setTextTrack', args: [1], controllerMethod: 'setTextTrack', withoutStream: undefined },
        { method: 'getCurrentTextTrackIndex', args: [], controllerMethod: 'getCurrentTrackIdx', withoutStream: undefined }
    ];

    describe('without an active stream or text controller', () => {
        STREAM_METHODS.forEach(({ method, args, controllerMethod, withoutStream }) => {
            it(`${method} returns ${withoutStream} and does not call the text controller when there is no active stream`, () => {
                const textApi = createUnderTest();
                state.streamController.getActiveStreamInfo.mockReturnValue(null);

                const result = textApi[method](...args);

                expect(result).toBe(withoutStream);
                expect(state.textController[controllerMethod]).not.toHaveBeenCalled();
            });

            it(`${method} returns ${withoutStream} when there is no text controller`, () => {
                const textApi = createUnderTest({ textController: null });

                expect(textApi[method](...args)).toBe(withoutStream);
            });
        });
    });

    describe('enableText', () => {
        it('enables text for the active stream and returns the result of the text controller', () => {
            const textApi = createUnderTest();
            state.textController.enableText.mockReturnValue('result');

            const result = textApi.enableText(true);

            expect(result).toBe('result');
            expect(state.textController.enableText).toHaveBeenCalledWith(STREAM_INFO.id, true);
        });
    });

    describe('enableForcedTextStreaming', () => {
        it('passes the flag to the text controller and returns its result', () => {
            const textApi = createUnderTest();
            state.textController.enableForcedTextStreaming.mockReturnValue('result');

            const result = textApi.enableForcedTextStreaming(false);

            expect(result).toBe('result');
            expect(state.textController.enableForcedTextStreaming).toHaveBeenCalledWith(false);
        });
    });

    describe('isTextEnabled', () => {
        [true, false].forEach((enabled) => {
            it(`returns ${enabled} when the text controller reports ${enabled}`, () => {
                const textApi = createUnderTest();
                state.textController.isTextEnabled.mockReturnValue(enabled);

                expect(textApi.isTextEnabled()).toBe(enabled);
            });
        });
    });

    describe('setTextTrack', () => {
        it('sets the track on the active stream', () => {
            const textApi = createUnderTest();

            textApi.setTextTrack(-1);

            expect(state.textController.setTextTrack).toHaveBeenCalledWith(STREAM_INFO.id, -1);
        });

        it('throws and does not set the track when playback is not initialized', () => {
            const textApi = createUnderTest({ playbackInitialized: false });

            expect(() => textApi.setTextTrack(1)).toThrow(PLAYBACK_NOT_INITIALIZED_ERROR);
            expect(state.textController.setTextTrack).not.toHaveBeenCalled();
        });
    });

    describe('getCurrentTextTrackIndex', () => {
        it('returns the current track index of the active stream', () => {
            const textApi = createUnderTest();

            const index = textApi.getCurrentTextTrackIndex();

            expect(index).toBe(2);
            expect(state.textController.getCurrentTrackIdx).toHaveBeenCalledWith(STREAM_INFO.id);
        });
    });

    describe('getTTMLRenderingDiv', () => {
        it('returns the TTML rendering div of the video model', () => {
            const div = document.createElement('div');
            const textApi = createUnderTest();
            state.videoModel.getTTMLRenderingDiv.mockReturnValue(div);

            expect(textApi.getTTMLRenderingDiv()).toBe(div);
        });

        it('returns null when there is no video model', () => {
            const textApi = createUnderTest({ videoModel: null });

            expect(textApi.getTTMLRenderingDiv()).toBeNull();
        });
    });

    [
        { method: 'attachTTMLRenderingDiv', setter: 'setTTMLRenderingDiv' },
        { method: 'attachVttRenderingDiv', setter: 'setVttRenderingDiv' }
    ].forEach(({ method, setter }) => {
        describe(method, () => {
            it('passes the div to the video model when a video element is attached', () => {
                const div = document.createElement('div');
                const textApi = createUnderTest();

                textApi[method](div);

                expect(state.videoModel[setter]).toHaveBeenCalledWith(div);
            });

            it('throws and keeps the div when no video element is attached', () => {
                const textApi = createUnderTest({ videoModel: createVideoModel(null) });

                expect(() => textApi[method](document.createElement('div'))).toThrow(ELEMENT_NOT_ATTACHED_ERROR);
                expect(state.videoModel[setter]).not.toHaveBeenCalled();
            });
        });
    });
});
