import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import GapController from '../../../../src/streaming/controllers/GapController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Settings from '../../../../src/core/Settings.js';

describe('GapController', () => {
    const STREAM_ID = 'stream-1';

    let context;
    let eventBus;
    let settings;
    let playbackController;
    let streamController;
    let videoModel;
    let gapController;

    function createUnderTest(overrides = {}) {
        const controller = GapController(context).getInstance();
        controller.setConfig({ settings, playbackController, streamController, videoModel, ...overrides });
        return controller;
    }

    function tickWallclock(times) {
        for (let i = 0; i < times; i++) {
            eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED);
        }
    }

    beforeEach(() => {
        vi.useFakeTimers();
        context = {};
        eventBus = EventBus(context).getInstance();
        settings = Settings(context).getInstance();
        playbackController = {
            getTime: vi.fn().mockReturnValue(10),
            isSeeking: vi.fn().mockReturnValue(false),
            isPaused: vi.fn().mockReturnValue(false),
            getTimeToStreamEnd: vi.fn().mockReturnValue(NaN),
            seek: vi.fn()
        };
        streamController = {
            getActiveStream: vi.fn().mockReturnValue({ getStartTime: () => 0, getDuration: () => 100 }),
            getActiveStreamInfo: vi.fn().mockReturnValue({ id: STREAM_ID }),
            getActiveStreamProcessors: vi.fn().mockReturnValue([{}]),
            getIsStreamSwitchInProgress: vi.fn().mockReturnValue(false),
            getHasMediaOrInitialisationError: vi.fn().mockReturnValue(false)
        };
        videoModel = { getBufferRange: vi.fn().mockReturnValue({ length: 0, start: vi.fn(), end: vi.fn() }) };
        gapController = createUnderTest();
    });

    afterEach(() => {
        gapController.reset();
        vi.useRealTimers();
    });

    describe('initialize', () => {
        it('listens to wallclock updates only after initialize', () => {
            tickWallclock(1);
            expect(streamController.getActiveStream).not.toHaveBeenCalled();

            gapController.initialize();
            tickWallclock(1);

            expect(streamController.getActiveStream).toHaveBeenCalled();
        });
    });

    describe('setConfig', () => {
        it('uses the settings it is given', () => {
            const otherSettings = Settings({}).getInstance();
            otherSettings.update({ streaming: { gaps: { jumpGaps: false } } });
            gapController.setConfig({ settings: otherSettings });
            gapController.initialize();

            tickWallclock(1);

            expect(streamController.getActiveStreamProcessors).not.toHaveBeenCalled();
        });

        it.each([
            ['null', null],
            ['an empty object', {}]
        ])('keeps the previous collaborators for %s', (_, config) => {
            gapController.setConfig(config);
            gapController.initialize();

            tickWallclock(1);

            expect(streamController.getActiveStream).toHaveBeenCalled();
            expect(streamController.getActiveStreamProcessors).toHaveBeenCalledOnce();
        });
    });

    describe('reset', () => {
        it('stops listening to events', () => {
            gapController.initialize();

            gapController.reset();
            tickWallclock(1);

            expect(streamController.getActiveStream).not.toHaveBeenCalled();
        });
    });

    describe('event handling', () => {
        beforeEach(() => {
            gapController.initialize();
        });

        it('does not look at the buffer on a single wallclock update', () => {
            tickWallclock(1);

            expect(videoModel.getBufferRange).not.toHaveBeenCalled();
            expect(playbackController.seek).not.toHaveBeenCalled();
        });

        it('starts the gap check interval on the initial stream switch', () => {
            eventBus.trigger(Events.INITIAL_STREAM_SWITCH);

            expect(vi.getTimerCount()).toBe(1);
        });

        it('does nothing on seeking when no gap jump is scheduled', () => {
            eventBus.trigger(Events.PLAYBACK_SEEKING);

            expect(vi.getTimerCount()).toBe(0);
            expect(playbackController.seek).not.toHaveBeenCalled();
        });

        it('pauses gap checks while the active stream replaces the buffer of a track', () => {
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { streamId: STREAM_ID, mediaType: 'video' });

            tickWallclock(1);

            expect(streamController.getActiveStreamProcessors).not.toHaveBeenCalled();
        });

        it('resumes gap checks once the track change was rendered', () => {
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { streamId: STREAM_ID, mediaType: 'video' });

            eventBus.trigger(Events.TRACK_CHANGE_RENDERED, { mediaType: 'video' });
            tickWallclock(1);

            expect(streamController.getActiveStreamProcessors).toHaveBeenCalledOnce();
        });

        it('ignores a buffer replacement of another stream', () => {
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { streamId: 'stream-2', mediaType: 'video' });

            tickWallclock(1);

            expect(streamController.getActiveStreamProcessors).toHaveBeenCalledOnce();
        });

        it.each([
            ['no event', null],
            ['an event without media type', {}]
        ])('keeps gap checks paused for a rendered track change with %s', (_, event) => {
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { streamId: STREAM_ID, mediaType: 'video' });

            eventBus.trigger(Events.TRACK_CHANGE_RENDERED, event);
            tickWallclock(1);

            expect(streamController.getActiveStreamProcessors).not.toHaveBeenCalled();
        });
    });

    describe('gap checks on wallclock updates', () => {
        beforeEach(() => {
            gapController.initialize();
            settings.update({
                streaming: {
                    gaps: {
                        jumpGaps: true,
                        smallGapLimit: 1.5,
                        threshold: 0.3,
                        enableStallFix: true,
                        stallSeek: 0.1,
                        jumpLargeGaps: false,
                        enableSeekFix: true
                    }
                }
            });
        });

        // The playback time stays at 10, so the second check after 10 updates each sees a stall and looks at the buffer
        it('looks at the buffer when playback has not moved for two checks', () => {
            tickWallclock(20);

            expect(videoModel.getBufferRange).toHaveBeenCalledOnce();
        });

        it.each([
            ['there is no active stream', () => streamController.getActiveStream.mockReturnValue(null)],
            ['playback is paused', () => playbackController.isPaused.mockReturnValue(true)],
            ['the video element is seeking', () => playbackController.isSeeking.mockReturnValue(true)],
            ['a stream switch is in progress', () => streamController.getIsStreamSwitchInProgress.mockReturnValue(true)],
            ['a media error occurred', () => streamController.getHasMediaOrInitialisationError.mockReturnValue(true)],
            ['jumpGaps is disabled', () => settings.update({ streaming: { gaps: { jumpGaps: false } } })]
        ])('does not check for gaps when %s', (_, arrange) => {
            arrange();

            tickWallclock(20);

            expect(videoModel.getBufferRange).not.toHaveBeenCalled();
            expect(playbackController.seek).not.toHaveBeenCalled();
        });
    });
});
