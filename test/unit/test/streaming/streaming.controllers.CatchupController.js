import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import CatchupController from '../../../../src/streaming/controllers/CatchupController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import Settings from '../../../../src/core/Settings.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import StreamControllerMock from '../../mocks/StreamControllerMock.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';

// Playback rates of the default and LoL+ algorithms, (1 - cpr) + 2 * cpr / (1 + e^(-5 * delta)) with cpr = 0.5
const RATE_LATENCY_2S_ABOVE_TARGET = 1.49995;
const RATE_LATENCY_1S_BELOW_TARGET = 0.50669;
const RATE_BUFFER_HALF_A_SECOND_BELOW_MIN = 0.57586;

describe('CatchupController', () => {
    const ACTIVE_STREAM_ID = 'DUMMY_STREAM-01';

    let context;
    let eventBus;
    let settings;
    let playbackControllerMock;
    let streamControllerMock;
    let videoModelMock;
    let mediaPlayerModelMock;
    let catchupController;

    function createUnderTest() {
        const controller = CatchupController(context).getInstance();
        controller.setConfig({
            settings,
            playbackController: playbackControllerMock,
            streamController: streamControllerMock,
            videoModel: videoModelMock,
            mediaPlayerModel: mediaPlayerModelMock
        });
        return controller;
    }

    // Live playback that is running and has catchup enabled, with the given latency, target latency and buffer level
    function playLive({ latency = 5, liveDelay = 3, bufferLevel = 2, playbackRate = 1.0, maxDrift = NaN } = {}) {
        vi.spyOn(playbackControllerMock, 'getIsDynamic').mockReturnValue(true);
        vi.spyOn(playbackControllerMock, 'isPaused').mockReturnValue(false);
        vi.spyOn(playbackControllerMock, 'isSeeking').mockReturnValue(false);
        vi.spyOn(playbackControllerMock, 'getTime').mockReturnValue(10);
        vi.spyOn(playbackControllerMock, 'getCurrentLiveLatency').mockReturnValue(latency);
        vi.spyOn(playbackControllerMock, 'getLiveDelay').mockReturnValue(liveDelay);
        vi.spyOn(playbackControllerMock, 'getBufferLevel').mockReturnValue(bufferLevel);
        vi.spyOn(mediaPlayerModelMock, 'getCatchupModeEnabled').mockReturnValue(true);
        vi.spyOn(mediaPlayerModelMock, 'getCatchupMaxDrift').mockReturnValue(maxDrift);
        vi.spyOn(videoModelMock, 'getPlaybackRate').mockReturnValue(playbackRate);
    }

    function setBufferState(state, streamId = ACTIVE_STREAM_ID) {
        eventBus.trigger(MediaPlayerEvents.BUFFER_LEVEL_STATE_CHANGED, { streamId, state });
    }

    function updateBufferLevel(streamId = ACTIVE_STREAM_ID) {
        eventBus.trigger(MediaPlayerEvents.BUFFER_LEVEL_UPDATED, { streamId, mediaType: Constants.VIDEO });
    }

    function progress() {
        eventBus.trigger(MediaPlayerEvents.PLAYBACK_PROGRESS);
    }

    function appliedRates() {
        return videoModelMock.setPlaybackRate.mock.calls.map(([rate]) => rate);
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        settings = Settings(context).getInstance();
        playbackControllerMock = new PlaybackControllerMock();
        streamControllerMock = new StreamControllerMock();
        videoModelMock = new VideoModelMock();
        mediaPlayerModelMock = new MediaPlayerModelMock();
        vi.spyOn(videoModelMock, 'setPlaybackRate');
        vi.spyOn(playbackControllerMock, 'seekToCurrentLive');
        catchupController = createUnderTest();
    });

    afterEach(() => {
        catchupController.reset();
    });

    describe('initialize', () => {
        it('checks the catchup playback rates', () => {
            vi.spyOn(mediaPlayerModelMock, 'getCatchupPlaybackRates');

            catchupController.initialize();

            expect(mediaPlayerModelMock.getCatchupPlaybackRates).toHaveBeenCalledExactlyOnceWith(true);
        });

        it('starts catchup on playback progress', () => {
            playLive();

            catchupController.initialize();
            progress();

            expect(appliedRates()).toHaveLength(1);
        });
    });

    describe('setConfig', () => {
        it('uses the settings provided later', () => {
            const lolpSettings = Settings({}).getInstance();
            lolpSettings.update({
                streaming: { liveCatchup: { mode: Constants.LIVE_CATCHUP_MODE_LOLP, playbackBufferMin: 1.0 } }
            });
            catchupController.initialize();
            playLive({ bufferLevel: 0.5 });

            catchupController.setConfig({ settings: lolpSettings });
            progress();

            expect(appliedRates()[0]).toBeCloseTo(RATE_BUFFER_HALF_A_SECOND_BELOW_MIN, 4);
        });

        it.each([
            ['null', null],
            ['empty', {}]
        ])('keeps the previous configuration when the config is %s', (_, config) => {
            catchupController.initialize();
            playLive();

            catchupController.setConfig(config);
            progress();

            expect(appliedRates()[0]).toBeCloseTo(RATE_LATENCY_2S_ABOVE_TARGET, 4);
        });
    });

    describe('reset', () => {
        it('sets the playback rate to 1.0 and stops catchup on playback progress', () => {
            catchupController.initialize();
            playLive();

            catchupController.reset();
            progress();

            expect(videoModelMock.setPlaybackRate.mock.calls).toEqual([[1.0, true]]);
        });

        // The player reuses the controller after a reset, for instance when a new source is attached
        it('starts catchup on playback progress again when initialized after the reset', () => {
            catchupController.initialize();
            playLive();
            catchupController.reset();

            catchupController.initialize();
            progress();

            expect(appliedRates()).toHaveLength(2);
            expect(appliedRates()[0]).toBe(1.0);
            expect(appliedRates()[1]).toBeCloseTo(RATE_LATENCY_2S_ABOVE_TARGET, 4);
        });
    });

    describe('settings and stream events', () => {
        beforeEach(() => {
            catchupController.initialize();
            vi.spyOn(mediaPlayerModelMock, 'getCatchupPlaybackRates');
        });

        it.each([
            ['SETTING_UPDATED_PLAYBACK_RATE_MIN', Events.SETTING_UPDATED_PLAYBACK_RATE_MIN],
            ['SETTING_UPDATED_PLAYBACK_RATE_MAX', Events.SETTING_UPDATED_PLAYBACK_RATE_MAX],
            ['STREAM_INITIALIZED', MediaPlayerEvents.STREAM_INITIALIZED]
        ])('checks the catchup playback rates on %s', (_, event) => {
            eventBus.trigger(event);

            expect(mediaPlayerModelMock.getCatchupPlaybackRates).toHaveBeenCalledExactlyOnceWith(true);
        });

        it('sets the playback rate to 1.0 when catchup gets disabled', () => {
            vi.spyOn(mediaPlayerModelMock, 'getCatchupModeEnabled').mockReturnValue(false);

            eventBus.trigger(Events.SETTING_UPDATED_CATCHUP_ENABLED);

            expect(videoModelMock.setPlaybackRate.mock.calls).toEqual([[1.0]]);
        });

        it('keeps the playback rate when catchup gets enabled', () => {
            vi.spyOn(mediaPlayerModelMock, 'getCatchupModeEnabled').mockReturnValue(true);

            eventBus.trigger(Events.SETTING_UPDATED_CATCHUP_ENABLED);

            expect(videoModelMock.setPlaybackRate).not.toHaveBeenCalled();
        });
    });

    describe('default catchup mode', () => {
        beforeEach(() => {
            catchupController.initialize();
        });

        it.each([
            ['PLAYBACK_PROGRESS', MediaPlayerEvents.PLAYBACK_PROGRESS],
            ['PLAYBACK_TIME_UPDATED', MediaPlayerEvents.PLAYBACK_TIME_UPDATED]
        ])('speeds up to about 1.5 on %s when the latency is 2s above the target', (_, event) => {
            playLive({ latency: 5, liveDelay: 3 });

            eventBus.trigger(event);

            expect(appliedRates()).toHaveLength(1);
            expect(appliedRates()[0]).toBeCloseTo(RATE_LATENCY_2S_ABOVE_TARGET, 4);
        });

        it('speeds up instead of seeking when the latency is 2s above the target and maxDrift is 10s', () => {
            playLive({ latency: 5, liveDelay: 3, maxDrift: 10 });

            progress();

            expect(appliedRates()).toHaveLength(1);
            expect(appliedRates()[0]).toBeCloseTo(RATE_LATENCY_2S_ABOVE_TARGET, 4);
            expect(playbackControllerMock.seekToCurrentLive).not.toHaveBeenCalled();
        });

        it('slows down to about 0.5 when the latency is 1s below the target', () => {
            playLive({ latency: 2, liveDelay: 3 });

            progress();

            expect(appliedRates()).toHaveLength(1);
            expect(appliedRates()[0]).toBeCloseTo(RATE_LATENCY_1S_BELOW_TARGET, 4);
        });

        it('keeps the playback rate when the latency is on target', () => {
            playLive({ latency: 3, liveDelay: 3 });

            progress();

            expect(videoModelMock.setPlaybackRate).not.toHaveBeenCalled();
        });

        it('keeps the playback rate when the new rate differs by less than the minimum change', () => {
            playLive({ latency: 5, liveDelay: 3, playbackRate: 1.49 });

            progress();

            expect(videoModelMock.setPlaybackRate).not.toHaveBeenCalled();
        });

        it.each([
            ['the stream is not dynamic', () => vi.spyOn(playbackControllerMock, 'getIsDynamic').mockReturnValue(false)],
            ['catchup is disabled', () => vi.spyOn(mediaPlayerModelMock, 'getCatchupModeEnabled').mockReturnValue(false)],
            ['playback is paused', () => vi.spyOn(playbackControllerMock, 'isPaused').mockReturnValue(true)],
            ['playback is seeking', () => vi.spyOn(playbackControllerMock, 'isSeeking').mockReturnValue(true)],
            ['the playback time is 0', () => vi.spyOn(playbackControllerMock, 'getTime').mockReturnValue(0)],
            [
                'the catchup playback rates allow no change',
                () => vi.spyOn(mediaPlayerModelMock, 'getCatchupPlaybackRates').mockReturnValue({ min: 0, max: 0 })
            ]
        ])('neither changes the rate nor seeks when %s', (_, arrange) => {
            playLive({ latency: 5, liveDelay: 3 });
            arrange();

            progress();

            expect(videoModelMock.setPlaybackRate).not.toHaveBeenCalled();
            expect(playbackControllerMock.seekToCurrentLive).not.toHaveBeenCalled();
        });

        it('seeks to the live edge instead of changing the rate when the latency drift exceeds maxDrift', () => {
            playLive({ latency: 10, liveDelay: 3 });
            vi.spyOn(mediaPlayerModelMock, 'getCatchupMaxDrift').mockReturnValue(2);

            progress();

            expect(playbackControllerMock.seekToCurrentLive.mock.calls).toEqual([[true, false]]);
            expect(videoModelMock.setPlaybackRate).not.toHaveBeenCalled();
        });

        it('seeks only once until PLAYBACK_SEEKED, then seeks again', () => {
            playLive({ latency: 10, liveDelay: 3 });
            vi.spyOn(mediaPlayerModelMock, 'getCatchupMaxDrift').mockReturnValue(2);

            progress();
            progress();
            expect(playbackControllerMock.seekToCurrentLive).toHaveBeenCalledOnce();

            eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKED);
            progress();
            expect(playbackControllerMock.seekToCurrentLive).toHaveBeenCalledTimes(2);
        });

        describe('liveThreshold', () => {
            beforeEach(() => {
                settings.update({ streaming: { liveCatchup: { liveThreshold: 4 } } });
                vi.spyOn(playbackControllerMock, 'getOriginalLiveDelay').mockReturnValue(3);
            });

            it('resets a faster rate to 1.0 when the latency is further than liveThreshold from the original target', () => {
                playLive({ latency: 8, liveDelay: 3, playbackRate: 1.3 });

                progress();

                expect(videoModelMock.setPlaybackRate.mock.calls).toEqual([[1.0]]);
            });

            it('keeps a playback rate of 1.0 when the latency is further than liveThreshold from the original target', () => {
                playLive({ latency: 8, liveDelay: 3, playbackRate: 1.0 });

                progress();

                expect(videoModelMock.setPlaybackRate).not.toHaveBeenCalled();
            });
        });
    });

    describe('LoL+ catchup mode', () => {
        beforeEach(() => {
            catchupController.initialize();
            settings.update({
                streaming: { liveCatchup: { mode: Constants.LIVE_CATCHUP_MODE_LOLP, playbackBufferMin: 1.0 } }
            });
        });

        it('slows down to about 0.58 by the buffer when the buffer is 0.5s below playbackBufferMin', () => {
            playLive({ latency: 5, liveDelay: 3, bufferLevel: 0.5 });

            progress();

            expect(appliedRates()).toHaveLength(1);
            expect(appliedRates()[0]).toBeCloseTo(RATE_BUFFER_HALF_A_SECOND_BELOW_MIN, 4);
        });

        it('speeds up to about 1.5 by the latency when the buffer is above playbackBufferMin', () => {
            playLive({ latency: 5, liveDelay: 3, bufferLevel: 2.0 });

            progress();

            expect(appliedRates()).toHaveLength(1);
            expect(appliedRates()[0]).toBeCloseTo(RATE_LATENCY_2S_ABOVE_TARGET, 4);
        });

        it('sets the playback rate to 1.0 when the latency is within 2% of the target', () => {
            playLive({ latency: 3.05, liveDelay: 3, bufferLevel: 2.0, playbackRate: 1.2 });

            progress();

            expect(appliedRates()).toEqual([1.0]);
        });
    });

    describe('stalled state', () => {
        beforeEach(() => {
            catchupController.initialize();
        });

        it('sets the playback rate to 1.0 instead of speeding up after the buffer of the active stream ran empty', () => {
            playLive({ latency: 5, liveDelay: 3 });

            setBufferState(MetricsConstants.BUFFER_EMPTY);
            progress();

            expect(appliedRates()).toEqual([1.0]);
        });

        it('ignores an empty buffer of an inactive stream', () => {
            playLive({ latency: 5, liveDelay: 3 });

            setBufferState(MetricsConstants.BUFFER_EMPTY, 'inactive-stream');
            progress();

            expect(appliedRates()[0]).toBeCloseTo(RATE_LATENCY_2S_ABOVE_TARGET, 4);
        });

        it('does not catch up during a synthetic stall at playback rate 0', () => {
            playLive({ latency: 5, liveDelay: 3, playbackRate: 0 });

            setBufferState(MetricsConstants.BUFFER_EMPTY);
            progress();

            expect(videoModelMock.setPlaybackRate).not.toHaveBeenCalled();
        });

        it('speeds up again once the buffer level of the active stream exceeds half the target latency', () => {
            playLive({ latency: 5, liveDelay: 3, bufferLevel: 2 });
            setBufferState(MetricsConstants.BUFFER_EMPTY);

            updateBufferLevel();
            progress();

            expect(appliedRates()[0]).toBeCloseTo(RATE_LATENCY_2S_ABOVE_TARGET, 4);
        });

        it.each([
            ['the buffer level is at most half the target latency', 1.5, ACTIVE_STREAM_ID],
            ['the buffer level update comes from an inactive stream', 2, 'inactive-stream']
        ])('stays stalled when %s', (_, bufferLevel, streamId) => {
            playLive({ latency: 5, liveDelay: 3, bufferLevel });
            setBufferState(MetricsConstants.BUFFER_EMPTY);

            updateBufferLevel(streamId);
            progress();

            expect(appliedRates()).toEqual([1.0]);
        });

        it('leaves the stalled state when the buffer state changes to loaded', () => {
            playLive({ latency: 5, liveDelay: 3 });
            setBufferState(MetricsConstants.BUFFER_EMPTY);

            setBufferState(MetricsConstants.BUFFER_LOADED);
            progress();

            expect(appliedRates()[0]).toBeCloseTo(RATE_LATENCY_2S_ABOVE_TARGET, 4);
        });

        it('sets the playback rate to 1.0 when playback stalls with a buffer of at most half the target latency', () => {
            playLive({ latency: 5, liveDelay: 3, bufferLevel: 1 });
            vi.spyOn(playbackControllerMock, 'getPlaybackStalled').mockReturnValue(true);

            progress();

            expect(appliedRates()).toEqual([1.0]);
        });
    });
});
