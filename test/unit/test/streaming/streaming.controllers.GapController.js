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

    // TimeRanges stand-in, e.g. bufferedRanges([0, 10], [10.5, 20])
    function bufferedRanges(...ranges) {
        return {
            length: ranges.length,
            start: (i) => ranges[i][0],
            end: (i) => ranges[i][1]
        };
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
            getStreamEndTime: vi.fn().mockReturnValue(100),
            getIsDynamic: vi.fn().mockReturnValue(false),
            seek: vi.fn()
        };
        streamController = {
            getActiveStream: vi.fn().mockReturnValue({
                getStartTime: () => 0,
                getDuration: () => 100,
                getStreamId: () => STREAM_ID
            }),
            getActiveStreamInfo: vi.fn().mockReturnValue({ id: STREAM_ID }),
            getActiveStreamProcessors: vi.fn().mockReturnValue([{}]),
            getIsStreamSwitchInProgress: vi.fn().mockReturnValue(false),
            getHasMediaOrInitialisationError: vi.fn().mockReturnValue(false),
            getStreamForTime: vi.fn().mockReturnValue(null)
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

    describe('gap check interval', () => {
        beforeEach(() => {
            settings.update({ streaming: { gaps: { jumpLargeGaps: false, seekOffset: 0.05 } } });
            gapController.initialize();
            eventBus.trigger(Events.INITIAL_STREAM_SWITCH);
        });

        it('jumps a small gap right after the current range at once in a static stream', () => {
            playbackController.getTime.mockReturnValue(9.9);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10], [10.5, 20]));

            vi.advanceTimersByTime(251);

            expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(expect.closeTo(10.55, 9), true, true);
        });

        it('jumps a gap at the start of the buffer', () => {
            playbackController.getTime.mockReturnValue(0);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0.5, 10]));

            vi.advanceTimersByTime(251);

            expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(expect.closeTo(0.55, 9), true, true);
        });

        it.each([
            ['the current time is not close to the end of its range', 9, [[0, 10], [10.5, 20]]],
            ['the gap is larger than smallGapLimit', 9.9, [[0, 10], [12, 20]]],
            ['there is only one range', 5, [[0, 10]]],
            ['there is no range after the current time', 19.9, [[0, 10], [10.5, 20]]]
        ])('does not jump when %s', (_, time, ranges) => {
            playbackController.getTime.mockReturnValue(time);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges(...ranges));

            vi.advanceTimersByTime(251);

            expect(playbackController.seek).not.toHaveBeenCalled();
        });

        it('does not jump when the distance to the end of the range equals the threshold', () => {
            settings.update({ streaming: { gaps: { threshold: 0.5 } } });
            playbackController.getTime.mockReturnValue(9.5);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10], [10.5, 20]));

            vi.advanceTimersByTime(251);

            expect(playbackController.seek).not.toHaveBeenCalled();
        });

        it('jumps a gap larger than smallGapLimit when jumpLargeGaps is enabled', () => {
            settings.update({ streaming: { gaps: { jumpLargeGaps: true } } });
            playbackController.getTime.mockReturnValue(9.9);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10], [12, 20]));

            vi.advanceTimersByTime(251);

            expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(expect.closeTo(12.05, 9), true, true);
        });

        it('does not jump when there is no buffer', () => {
            videoModel.getBufferRange.mockReturnValue(null);

            vi.advanceTimersByTime(251);

            expect(playbackController.seek).not.toHaveBeenCalled();
        });

        it('does not jump to the same position twice', () => {
            playbackController.getTime.mockReturnValue(9.9);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10], [10.5, 20]));

            vi.advanceTimersByTime(1000);

            expect(playbackController.seek).toHaveBeenCalledOnce();
        });

        it('waits until shortly before the end of the gap in a dynamic stream', () => {
            playbackController.getIsDynamic.mockReturnValue(true);
            playbackController.getTime.mockReturnValue(9.9);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10], [11.4, 20]));

            // The check runs at 250 ms; the jump waits 1.5 s minus 0.1 s
            vi.advanceTimersByTime(250 + 1399);
            expect(playbackController.seek).not.toHaveBeenCalled();
            vi.advanceTimersByTime(1);

            expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(expect.closeTo(11.45, 9), true, true);
        });

        it('cancels a scheduled jump when the user seeks and jumps later gaps again', () => {
            playbackController.getIsDynamic.mockReturnValue(true);
            playbackController.getTime.mockReturnValue(9.9);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10], [11.4, 20], [20.3, 30]));
            vi.advanceTimersByTime(251);

            eventBus.trigger(Events.PLAYBACK_SEEKING);
            vi.advanceTimersByTime(2000);
            expect(playbackController.seek).not.toHaveBeenCalled();

            // Playback continues to the next gap after the seek
            playbackController.getIsDynamic.mockReturnValue(false);
            playbackController.getTime.mockReturnValue(19.9);
            vi.advanceTimersByTime(250);

            expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(expect.closeTo(20.35, 9), true, true);
        });

        it('still jumps when the active stream is gone at the time of the jump', () => {
            playbackController.getTime.mockReturnValue(9.9);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10], [10.5, 20]));
            const activeStream = streamController.getActiveStream();
            // The check reads the active stream once (no seek fix on the interval); the jump reads it again
            streamController.getActiveStream.mockReturnValueOnce(activeStream).mockReturnValueOnce(null);

            vi.advanceTimersByTime(251);

            expect(playbackController.seek).toHaveBeenCalledOnce();
        });

        it('ignores the seek fix: it does not check while the video element is seeking', () => {
            playbackController.isSeeking.mockReturnValue(true);
            playbackController.getTime.mockReturnValue(99.9);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10], [10.5, 20]));

            vi.advanceTimersByTime(251);

            expect(videoModel.getBufferRange).not.toHaveBeenCalled();
        });

        it('starts only one interval for repeated initial stream switches', () => {
            eventBus.trigger(Events.INITIAL_STREAM_SWITCH);

            expect(vi.getTimerCount()).toBe(1);
        });

        it('stops the interval on reset', () => {
            gapController.reset();

            expect(vi.getTimerCount()).toBe(0);
        });
    });

    describe('checkInterval setting', () => {
        it.each([
            ['the default of', undefined, 250],
            ['the configured', 100, 100]
        ])('checks for gaps at %s interval', (_, checkInterval, expected) => {
            if (checkInterval !== undefined) {
                settings.update({ streaming: { gaps: { checkInterval } } });
            }
            gapController.initialize();
            eventBus.trigger(Events.INITIAL_STREAM_SWITCH);

            vi.advanceTimersByTime(expected - 1);
            expect(videoModel.getBufferRange).not.toHaveBeenCalled();
            vi.advanceTimersByTime(1);

            expect(videoModel.getBufferRange).toHaveBeenCalledOnce();
        });
    });

    describe('stalled playback', () => {
        beforeEach(() => {
            settings.update({ streaming: { gaps: { enableStallFix: true, stallSeek: 0.1, seekOffset: 0 } } });
            gapController.initialize();
        });

        it('jumps a gap after the current range', () => {
            playbackController.getTime.mockReturnValue(9.9);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10], [10.5, 20]));

            tickWallclock(20);
            vi.runAllTimers();

            expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(10.5, true, true);
        });

        it.each([
            ['no stream follows', null, null],
            ['the next stream is not preloaded', { getPreloaded: () => false }, false],
            ['the next stream is preloaded', { getPreloaded: () => true }, true]
        ])('seeks to the end of the stream when it is close and %s', (_, nextStream, internalSeek) => {
            playbackController.getTime.mockReturnValue(99);
            playbackController.getTimeToStreamEnd.mockReturnValue(1);
            playbackController.getStreamEndTime.mockReturnValue(100.000001);
            streamController.getStreamForTime.mockReturnValue(nextStream);

            tickWallclock(20);

            expect(streamController.getStreamForTime).toHaveBeenCalledWith(100);
            expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(100, true, internalSeek);
        });

        describe('in a dynamic stream whose next period starts after the end of the active one', () => {
            function nextStreamAt(startTime, preloaded) {
                return { getStartTime: () => startTime, getPreloaded: () => preloaded };
            }

            beforeEach(() => {
                settings.update({ streaming: { gaps: { enableStallFix: false } } });
                playbackController.getIsDynamic.mockReturnValue(true);
                playbackController.getTime.mockReturnValue(99.93);
                playbackController.getTimeToStreamEnd.mockReturnValue(0.07);
                videoModel.getBufferRange.mockReturnValue(bufferedRanges([90, 99.99]));
            });

            it('does not seek into the gap when the next period is preloaded', () => {
                streamController.getStreamForTime.mockReturnValue(nextStreamAt(140, true));

                tickWallclock(20);

                expect(playbackController.seek).not.toHaveBeenCalled();
            });

            it('jumps the gap with the live wait once the media of the preloaded period is buffered', () => {
                streamController.getStreamForTime.mockReturnValue(nextStreamAt(140, true));
                tickWallclock(20);

                videoModel.getBufferRange.mockReturnValue(bufferedRanges([90, 99.99], [140, 146]));
                tickWallclock(10);
                // The wait is the time to the end of the gap minus 0.1 s: 39.97 s
                vi.advanceTimersByTime(39900);
                expect(playbackController.seek).not.toHaveBeenCalled();
                vi.advanceTimersByTime(100);

                expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(140, true, true);
            });

            it('does not break the stall with the stall fix when the next period is preloaded', () => {
                settings.update({ streaming: { gaps: { enableStallFix: true, stallSeek: 0.1, seekOffset: 0 } } });
                streamController.getStreamForTime.mockReturnValue(nextStreamAt(140, true));

                tickWallclock(20);
                vi.advanceTimersByTime(10);

                expect(playbackController.seek).not.toHaveBeenCalled();
            });

            it.each([
                ['the next period is not preloaded', 140, false, false],
                ['the next period starts within the gap threshold', 100.2, true, true]
            ])('seeks to the end of the period when %s', (_, startTime, preloaded, internalSeek) => {
                streamController.getStreamForTime.mockReturnValue(nextStreamAt(startTime, preloaded));

                tickWallclock(20);

                expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(100, true, internalSeek);
            });

            it('seeks to the end of the period when the stall is further than the gap threshold before the end of the buffered range', () => {
                playbackController.getTime.mockReturnValue(99.5);
                playbackController.getTimeToStreamEnd.mockReturnValue(0.5);
                videoModel.getBufferRange.mockReturnValue(bufferedRanges([90, 99.9], [140, 146]));
                streamController.getStreamForTime.mockReturnValue(nextStreamAt(140, true));

                tickWallclock(20);

                expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(100, true, true);
            });

            it('seeks to the end of the period when nothing is buffered up to the current time', () => {
                videoModel.getBufferRange.mockReturnValue(bufferedRanges([140, 146]));
                streamController.getStreamForTime.mockReturnValue(nextStreamAt(140, true));

                tickWallclock(20);

                expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(100, true, true);
            });

            it('does not seek into the gap when the current time is past the end of the buffered data', () => {
                playbackController.getTime.mockReturnValue(99.995);
                playbackController.getTimeToStreamEnd.mockReturnValue(0.005);
                streamController.getStreamForTime.mockReturnValue(nextStreamAt(140, true));

                tickWallclock(20);

                expect(playbackController.seek).not.toHaveBeenCalled();
            });

            it('seeks to the end of the period in a static stream', () => {
                playbackController.getIsDynamic.mockReturnValue(false);
                streamController.getStreamForTime.mockReturnValue(nextStreamAt(140, true));

                tickWallclock(20);

                expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(100, true, true);
            });
        });

        it.each([
            ['the stream end is further away than smallGapLimit', 2],
            ['the time to the stream end is infinite', Infinity],
            ['the time to the stream end is unknown', NaN]
        ])('does not seek to the end of the stream when %s', (_, timeToStreamEnd) => {
            settings.update({ streaming: { gaps: { enableStallFix: false } } });
            playbackController.getTime.mockReturnValue(98);
            playbackController.getTimeToStreamEnd.mockReturnValue(timeToStreamEnd);

            tickWallclock(20);

            expect(playbackController.seek).not.toHaveBeenCalled();
        });

        it('seeks by stallSeek when the current time is buffered', () => {
            playbackController.getTime.mockReturnValue(5);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10]));

            tickWallclock(20);
            vi.runAllTimers();

            expect(playbackController.seek).toHaveBeenCalledExactlyOnceWith(5.1, true, true);
        });

        it('toggles pause and play instead of seeking when stallSeek is 0', () => {
            settings.update({ streaming: { gaps: { stallSeek: 0 } } });
            videoModel.pause = vi.fn();
            videoModel.play = vi.fn();
            playbackController.getTime.mockReturnValue(5);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10]));

            tickWallclock(20);
            vi.runAllTimers();

            expect(videoModel.pause).toHaveBeenCalledOnce();
            expect(videoModel.play).toHaveBeenCalledOnce();
            expect(videoModel.pause.mock.invocationCallOrder[0])
                .toBeLessThan(videoModel.play.mock.invocationCallOrder[0]);
            expect(playbackController.seek).not.toHaveBeenCalled();
        });

        it.each([
            ['enableStallFix is disabled', () => settings.update({ streaming: { gaps: { enableStallFix: false } } })],
            ['the current time is not buffered', () => videoModel.getBufferRange.mockReturnValue(bufferedRanges([6, 10]))]
        ])('does not break a stall when %s', (_, arrange) => {
            playbackController.getTime.mockReturnValue(5);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10]));
            arrange();

            tickWallclock(20);
            vi.runAllTimers();

            expect(playbackController.seek).not.toHaveBeenCalled();
        });

        it('does not treat moving playback as a stall', () => {
            let time = 5;
            playbackController.getTime.mockImplementation(() => time++);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10]));

            tickWallclock(30);

            expect(videoModel.getBufferRange).not.toHaveBeenCalled();
        });

        it('jumps to the same position again after playback has moved in between', () => {
            playbackController.getTime.mockReturnValue(5);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10]));
            tickWallclock(20);
            vi.runAllTimers();

            // Playback moves on, then stalls at the same time again
            playbackController.getTime.mockReturnValue(6);
            tickWallclock(10);
            playbackController.getTime.mockReturnValue(5);
            tickWallclock(20);
            vi.runAllTimers();

            expect(playbackController.seek).toHaveBeenCalledTimes(2);
        });

        it('keeps the last playback time across reset, so the first check after it can see a stall', () => {
            playbackController.getTime.mockReturnValue(5);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10]));
            tickWallclock(10);

            gapController.reset();
            gapController.initialize();
            tickWallclock(10);

            // Current behaviour, not the intended one (#5314): reset() does not clear the last playback time, so the
            // first check after it compares with the time of the previous session and treats it as a stall
            expect(videoModel.getBufferRange).toHaveBeenCalledOnce();
        });

        it('throws from the wallclock event when there is no buffer and the stall fix is enabled', () => {
            playbackController.getTime.mockReturnValue(5);
            videoModel.getBufferRange.mockReturnValue(null);
            tickWallclock(19);

            // Current behaviour, not the intended one (#5314): _isTimeBuffered() reads length of the null buffer range
            // that VideoModel returns without a video element; the error escapes to the code that triggered the event
            expect(() => tickWallclock(1)).toThrow(TypeError);
        });

        it('does not jump twice to the same position while playback stays stalled', () => {
            playbackController.getTime.mockReturnValue(5);
            videoModel.getBufferRange.mockReturnValue(bufferedRanges([0, 10]));

            // Let the first jump fire before the next stalled check, so only the last jump position can block it
            tickWallclock(20);
            vi.runAllTimers();
            tickWallclock(20);
            vi.runAllTimers();

            expect(playbackController.seek).toHaveBeenCalledOnce();
        });

        it.each([
            ['checks for gaps while seeking within threshold of the stream end', 99.8, 1],
            ['does not check for gaps while seeking further from the stream end', 50, 0]
        ])('%s (enableSeekFix)', (_, time, expectedCalls) => {
            playbackController.isSeeking.mockReturnValue(true);
            playbackController.getTime.mockReturnValue(time);

            tickWallclock(20);

            expect(videoModel.getBufferRange).toHaveBeenCalledTimes(expectedCalls);
        });

        it('does not check for gaps while seeking close to the stream end when enableSeekFix is disabled', () => {
            settings.update({ streaming: { gaps: { enableSeekFix: false } } });
            playbackController.isSeeking.mockReturnValue(true);
            playbackController.getTime.mockReturnValue(99.8);

            tickWallclock(20);

            expect(videoModel.getBufferRange).not.toHaveBeenCalled();
        });
    });

    describe('track switches', () => {
        beforeEach(() => {
            gapController.initialize();
        });

        it.each([
            ['audio', 0],
            ['text', 1]
        ])('pauses gap checks for a %s buffer replacement only for audio and video', (mediaType, expectedCalls) => {
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { streamId: STREAM_ID, mediaType });

            tickWallclock(1);

            expect(streamController.getActiveStreamProcessors).toHaveBeenCalledTimes(expectedCalls);
        });

        it('keeps gap checks paused until every replaced track was rendered', () => {
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { streamId: STREAM_ID, mediaType: 'video' });
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { streamId: STREAM_ID, mediaType: 'audio' });

            eventBus.trigger(Events.TRACK_CHANGE_RENDERED, { mediaType: 'video' });
            tickWallclock(1);

            expect(streamController.getActiveStreamProcessors).not.toHaveBeenCalled();
        });

        it('logs an error instead of throwing when the active stream info is missing', () => {
            streamController.getActiveStreamInfo.mockReturnValue(null);

            const trigger = () => eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED,
                { streamId: STREAM_ID, mediaType: 'video' });

            expect(trigger).not.toThrow();
            tickWallclock(1);
            expect(streamController.getActiveStreamProcessors).toHaveBeenCalledOnce();
        });
    });
});
