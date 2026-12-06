import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import VideoModel from '../../../../src/streaming/models/VideoModel.js';
import VideoElementMock from '../../mocks/VideoElementMock.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';

describe('VideoModel', () => {
    const { HAVE_NOTHING, HAVE_FUTURE_DATA } = Constants.VIDEO_ELEMENT_READY_STATES;
    let context;
    let settings;
    let videoElementMock;

    function createUnderTest() {
        const videoModel = VideoModel(context).getInstance();
        videoModel.setElement(videoElementMock);
        return videoModel;
    }

    function enableSyntheticStallEvents(ignoreReadyState) {
        settings.update({ streaming: { buffer: { syntheticStallEvents: { enabled: true, ignoreReadyState } } } });
    }

    beforeEach(() => {
        context = {};
        settings = Settings(context).getInstance();
        videoElementMock = new VideoElementMock();
    });

    afterEach(() => {
        VideoModel(context).getInstance().reset();
    });

    describe('setElement', () => {
        // The old test file set the same element on a shared instance before every test, which covered this path
        it('keeps the stored element when the same element is set again', () => {
            const videoModel = createUnderTest();

            videoModel.setElement(videoElementMock);

            expect(videoModel.getElement()).toBe(videoElementMock);
        });
    });

    describe('setPlaybackRate', () => {
        [
            { readyState: HAVE_NOTHING, ignoreReadyState: true, rate: 0 },
            { readyState: HAVE_FUTURE_DATA, ignoreReadyState: false, rate: 0.5 }
        ].forEach(({ readyState, ignoreReadyState, rate }) => {
            it(`sets the rate at ready state ${readyState} when ignoreReadyState is ${ignoreReadyState}`, () => {
                const videoModel = createUnderTest();
                videoElementMock.playbackRate = 1;
                videoElementMock.readyState = readyState;

                videoModel.setPlaybackRate(rate, ignoreReadyState);

                expect(videoElementMock.playbackRate).toBe(rate);
            });
        });
    });

    describe('setStallState with synthetic stall events enabled', () => {
        it('sets the playback rate to 0 on stall when the element has future data', () => {
            enableSyntheticStallEvents(false);
            const videoModel = createUnderTest();
            videoModel.setConfig({ settings });
            videoElementMock.playbackRate = 1;
            videoElementMock.readyState = HAVE_FUTURE_DATA;

            videoModel.setStallState('video', true);

            expect(videoElementMock.playbackRate).toBe(0);
        });

        it('dispatches a waiting event on stall when the element has future data', () => {
            enableSyntheticStallEvents(false);
            const videoModel = createUnderTest();
            videoModel.setConfig({ settings });
            videoElementMock.readyState = HAVE_FUTURE_DATA;
            const onWaiting = vi.fn();
            videoElementMock.addEventListener('waiting', onWaiting);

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
                videoElementMock.readyState = readyState;
                const onPlaying = vi.fn();
                videoElementMock.addEventListener('playing', onPlaying);

                videoModel.setStallState('video', false);

                expect(onPlaying).toHaveBeenCalledOnce();
            });
        });
    });
});
