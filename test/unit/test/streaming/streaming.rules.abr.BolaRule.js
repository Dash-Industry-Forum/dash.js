import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import BolaRule from '../../../../src/streaming/rules/abr/BolaRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import RulesContextMock from '../../mocks/RulesContextMock.js';

const STARTUP = 'BOLA_STATE_STARTUP';
const STEADY = 'BOLA_STATE_STEADY';
const ONE_BITRATE = 'BOLA_STATE_ONE_BITRATE';

// With the three bitrates below and a buffer time of 12 s (Vp = 4.33 s), BOLA selects r0 below an effective buffer
// level (buffer level plus placeholder buffer) of 7 s, r1 from 7 s and r2 from 10 s on. The levels BOLA uses for the
// placeholder buffer and for delays are Vp higher (#5235): the minimum buffer level is 0 s (r0), 11.33 s (r1) and
// 14.33 s (r2), the maximum buffer level 14.33 s (r0), 17.33 s (r1) and 20.33 s (r2).
describe('BolaRule', () => {
    const STREAM_ID = 'streamId';

    let context;
    let eventBus;
    let mediaInfo;
    let representations;
    let bufferLevel;
    let bufferTimeDefault;
    let throughputInKbit;
    let scheduleController;
    let abrController;
    let rulesContext;
    let bolaRule;

    function createUnderTest() {
        // BolaRule takes the AbrController singleton, not the one of the rules context
        FactoryMaker.extend('AbrController', () => abrController, false, context);
        return BolaRule(context).create({
            dashMetrics: { getCurrentBufferLevel: vi.fn(() => bufferLevel) },
            mediaPlayerModel: { getBufferTimeDefault: vi.fn(() => bufferTimeDefault) }
        });
    }

    function createRepresentation(absoluteIndex, bandwidth) {
        return { id: `r${absoluteIndex}`, absoluteIndex, bandwidth, bitrateInKbit: bandwidth / 1000, mediaInfo };
    }

    function fragmentLoaded(start, duration) {
        eventBus.trigger(Events.MEDIA_FRAGMENT_LOADED, {
            streamId: STREAM_ID,
            chunk: { start, duration, representation: representations[0] }
        });
    }

    // Download of the last loaded fragment took 1 s and just finished
    function httpRequestAdded() {
        eventBus.trigger(MediaPlayerEvents.METRIC_ADDED, {
            metric: MetricsConstants.HTTP_REQUEST,
            mediaType: Constants.VIDEO,
            value: {
                type: HTTPRequest.MEDIA_SEGMENT_TYPE,
                _streamId: STREAM_ID,
                trace: [{}],
                trequest: new Date(Date.now() - 1000),
                _tfinish: new Date(Date.now())
            }
        });
    }

    function qualityChangeRequested(newRepresentation) {
        eventBus.trigger(MediaPlayerEvents.QUALITY_CHANGE_REQUESTED, { newRepresentation },
            { streamId: STREAM_ID, mediaType: Constants.VIDEO });
    }

    // Starts at r0, so the placeholder buffer starts at 0, and leaves the startup state
    function enterSteadyState() {
        const [throughputBefore, bufferBefore] = [throughputInKbit, bufferLevel];
        throughputInKbit = 500;
        bufferLevel = 4;
        bolaRule.getSwitchRequest(rulesContext);
        fragmentLoaded(0, 2);
        bolaRule.getSwitchRequest(rulesContext);
        [throughputInKbit, bufferLevel] = [throughputBefore, bufferBefore];
    }

    // Builds up a placeholder buffer by waiting between two calls
    function waitBetweenCalls(ms) {
        bolaRule.getSwitchRequest(rulesContext);
        vi.advanceTimersByTime(ms);
        bolaRule.getSwitchRequest(rulesContext);
    }

    beforeEach(() => {
        vi.useFakeTimers();
        context = {};
        eventBus = EventBus(context).getInstance();
        mediaInfo = { type: Constants.VIDEO, streamInfo: { id: STREAM_ID } };
        representations = [
            createRepresentation(0, 1000000),
            createRepresentation(1, 2000000),
            createRepresentation(2, 4000000)
        ];
        bufferLevel = 0;
        bufferTimeDefault = 12;
        throughputInKbit = 10000;
        scheduleController = { setTimeToLoadDelay: vi.fn() };
        abrController = {
            getPossibleVoRepresentationsFilteredBySettings: vi.fn(() => representations),
            getOptimalRepresentationForBitrate: vi.fn((info, bitrateInKbit) => {
                const candidates = representations.filter((rep) => rep.bitrateInKbit <= bitrateInKbit);
                return candidates.length ? candidates[candidates.length - 1] : representations[0];
            }),
            isPlayingAtTopQuality: vi.fn((rep) => rep === representations[representations.length - 1])
        };
        rulesContext = {
            getMediaType: () => mediaInfo.type,
            getMediaInfo: () => mediaInfo,
            getStreamInfo: () => ({ id: STREAM_ID }),
            getScheduleController: () => scheduleController,
            getThroughputController: () => ({ getSafeAverageThroughput: () => throughputInKbit })
        };
        bolaRule = createUnderTest();
    });

    afterEach(() => {
        bolaRule.reset();
        vi.useRealTimers();
    });

    describe('getSwitchRequest', () => {
        [
            { title: 'without a rules context', input: undefined },
            { title: 'with a malformed rules context', input: {} },
            // The schedule controller of RulesContextMock has no setTimeToLoadDelay(), the rule catches the error
            { title: 'when evaluating the rules context fails', input: new RulesContextMock() }
        ].forEach(({ title, input }) => {
            it(`returns NO_CHANGE ${title}`, () => {
                const switchRequest = bolaRule.getSwitchRequest(input);

                expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
            });
        });

        it('returns NO_CHANGE with the configured priority when there is only one bitrate', () => {
            representations = [createRepresentation(0, 1000000)];
            Settings(context).getInstance().update({ streaming: { abr: { rules: { bolaRule: { priority: 3 } } } } });

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
            expect(switchRequest.reason.state).toBe(ONE_BITRATE);
            expect(switchRequest.priority).toBe(3);
        });

        it('resets the load delay of the schedule controller', () => {
            bolaRule.getSwitchRequest(rulesContext);

            expect(scheduleController.setTimeToLoadDelay).toHaveBeenCalledWith(0);
        });
    });

    describe('startup state', () => {
        it('returns NO_CHANGE while the throughput is unknown', () => {
            throughputInKbit = NaN;

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
            expect(switchRequest.reason.state).toBe(STARTUP);
        });

        it('selects the Representation for the measured throughput', () => {
            throughputInKbit = 2500;

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[1]);
            expect(switchRequest.reason).toEqual(expect.objectContaining({ state: STARTUP, throughput: 2500 }));
            expect(abrController.getOptimalRepresentationForBitrate).toHaveBeenCalledWith(mediaInfo, 2500, true);
        });

        it('stays in the startup state until the buffer holds a complete segment', () => {
            bufferLevel = 1;
            bolaRule.getSwitchRequest(rulesContext);
            fragmentLoaded(0, 2);

            const belowSegmentDuration = bolaRule.getSwitchRequest(rulesContext);
            bufferLevel = 2;
            const atSegmentDuration = bolaRule.getSwitchRequest(rulesContext);
            const next = bolaRule.getSwitchRequest(rulesContext);

            expect(belowSegmentDuration.reason.state).toBe(STARTUP);
            expect(atSegmentDuration.reason.state).toBe(STARTUP);
            expect(next.reason.state).toBe(STEADY);
        });

        it('fills the placeholder buffer up to the minimum buffer level of the startup Representation', () => {
            // The minimum buffer level of r2 is 14.33 s, 3 s are in the buffer
            throughputInKbit = 5000;
            bufferLevel = 3;
            bolaRule.getSwitchRequest(rulesContext);
            fragmentLoaded(0, 2);
            bolaRule.getSwitchRequest(rulesContext);

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.state).toBe(STEADY);
            expect(switchRequest.reason.placeholderBuffer).toBeCloseTo(11.33, 2);
        });
    });

    describe('steady state', () => {
        beforeEach(() => {
            enterSteadyState();
        });

        [
            { level: 5, expected: 0 },
            { level: 8, expected: 1 },
            { level: 12, expected: 2 }
        ].forEach(({ level, expected }) => {
            it(`selects r${expected} at a buffer level of ${level} s`, () => {
                bufferLevel = level;

                const switchRequest = bolaRule.getSwitchRequest(rulesContext);

                expect(switchRequest.representation).toBe(representations[expected]);
                expect(switchRequest.reason).toEqual(expect.objectContaining({
                    state: STEADY,
                    throughput: 10000,
                    bufferLevel: level,
                    placeholderBuffer: 0,
                    delay: 0
                }));
            });
        });

        it('does not go above the throughput when the buffer level asks for a higher quality', () => {
            bufferLevel = 12;
            throughputInKbit = 2500;

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[1]);
        });

        it('keeps the current quality when the throughput is below it', () => {
            bufferLevel = 8;
            bolaRule.getSwitchRequest(rulesContext);
            bufferLevel = 12;
            throughputInKbit = 500;

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[1]);
        });

        it('keeps the quality requested by another rule when the throughput is below the BOLA choice', () => {
            qualityChangeRequested(representations[1]);
            bufferLevel = 12;
            throughputInKbit = 500;

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[1]);
        });

        it('delays the next download when the buffer is full for the selected quality', () => {
            // BOLA asks for r2 but the throughput only allows r0, which BOLA holds up to 14.33 s
            bufferLevel = 20;
            throughputInKbit = 500;

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[0]);
            expect(switchRequest.reason.delay).toBeCloseTo(5.67, 2);
            expect(scheduleController.setTimeToLoadDelay).toHaveBeenLastCalledWith(switchRequest.reason.delay * 1000);
        });

        it('does not delay the next download at the top quality', () => {
            bufferLevel = 25;

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[2]);
            expect(switchRequest.reason.delay).toBe(0);
            expect(scheduleController.setTimeToLoadDelay.mock.calls.every(([delay]) => delay === 0)).toBe(true);
        });

        it('uses the placeholder buffer before delaying the next download', () => {
            // 8 s placeholder buffer, r2 is held up to 20.33 s
            bufferLevel = 15;
            throughputInKbit = 10000;
            waitBetweenCalls(8000);

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[2]);
            expect(switchRequest.reason.delay).toBe(0);
            expect(switchRequest.reason.placeholderBuffer).toBeCloseTo(20.33 - 15, 2);
        });

        it('adds the time between two calls to the placeholder buffer', () => {
            bufferLevel = 5;
            bolaRule.getSwitchRequest(rulesContext);
            vi.advanceTimersByTime(4000);

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBeCloseTo(4, 6);
            expect(switchRequest.representation).toBe(representations[1]);
        });

        it('adds the time since the last download finished to the placeholder buffer', () => {
            bufferLevel = 5;
            fragmentLoaded(2, 2);
            httpRequestAdded();
            vi.advanceTimersByTime(3000);

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBeCloseTo(3, 6);
        });

        it('trims the placeholder buffer to the level up to which the downloaded quality is held', () => {
            bufferLevel = 5;
            waitBetweenCalls(8000);
            bufferLevel = 12;

            // r0 is held up to 14.33 s, the buffer was at 12 s + 1 s download time when the request started
            fragmentLoaded(2, 2);
            httpRequestAdded();
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBeCloseTo(1.33, 2);
        });

        it('decays the placeholder buffer by 1% per downloaded segment', () => {
            bufferLevel = 5;
            waitBetweenCalls(4000);

            fragmentLoaded(2, 2);
            httpRequestAdded();
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBeCloseTo(3.96, 6);
        });

        it('grows the placeholder buffer by the duration of a replacement segment', () => {
            bufferLevel = 5;
            fragmentLoaded(4, 2);
            httpRequestAdded();

            fragmentLoaded(2, 2);
            httpRequestAdded();
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBeCloseTo(2, 6);
        });

        it('rescales the placeholder buffer when the buffer time changes', () => {
            // The effective buffer level is 9 s, 1 s below the 10 s minimum. A buffer time of 30 s scales this
            // distance by 10 / 3, so the effective buffer level becomes 10 - 10 / 3 s
            bufferLevel = 5;
            waitBetweenCalls(4000);
            bufferTimeDefault = 30;

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBeCloseTo(5 / 3, 6);
        });
    });

    describe('events', () => {
        beforeEach(() => {
            enterSteadyState();
        });

        it('clears the placeholder buffer when the video buffer runs empty', () => {
            bufferLevel = 5;
            waitBetweenCalls(4000);

            eventBus.trigger(MediaPlayerEvents.BUFFER_EMPTY, { mediaType: Constants.VIDEO, streamId: STREAM_ID });
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBe(0);
            expect(switchRequest.representation).toBe(representations[0]);
        });

        it('clears only the audio placeholder buffer when the audio buffer runs empty', () => {
            // Video is in the steady state, audio enters it as well. Both build up a placeholder buffer. The last
            // calls before the event leave no time to add to the placeholder buffer on the calls after it.
            bufferLevel = 5;
            waitBetweenCalls(4000);
            mediaInfo.type = Constants.AUDIO;
            enterSteadyState();
            waitBetweenCalls(4000);
            const audioBefore = bolaRule.getSwitchRequest(rulesContext);
            mediaInfo.type = Constants.VIDEO;
            const videoBefore = bolaRule.getSwitchRequest(rulesContext);

            eventBus.trigger(MediaPlayerEvents.BUFFER_EMPTY, { mediaType: Constants.AUDIO, streamId: STREAM_ID });
            const video = bolaRule.getSwitchRequest(rulesContext);
            mediaInfo.type = Constants.AUDIO;
            const audio = bolaRule.getSwitchRequest(rulesContext);

            expect(audioBefore.reason.placeholderBuffer).toBeGreaterThan(0);
            expect(videoBefore.reason.placeholderBuffer).toBeGreaterThan(0);
            expect(audio.reason.placeholderBuffer).toBe(0);
            expect(video.reason.placeholderBuffer).toBe(videoBefore.reason.placeholderBuffer);
        });

        it('clears the audio and the video placeholder buffer when the video buffer runs empty', () => {
            // Video is in the steady state, audio enters it as well. Both build up a placeholder buffer. The last
            // calls before the event leave no time to add to the placeholder buffer on the calls after it.
            bufferLevel = 5;
            waitBetweenCalls(4000);
            mediaInfo.type = Constants.AUDIO;
            enterSteadyState();
            waitBetweenCalls(4000);
            const audioBefore = bolaRule.getSwitchRequest(rulesContext);
            mediaInfo.type = Constants.VIDEO;
            const videoBefore = bolaRule.getSwitchRequest(rulesContext);

            eventBus.trigger(MediaPlayerEvents.BUFFER_EMPTY, { mediaType: Constants.VIDEO, streamId: STREAM_ID });
            const video = bolaRule.getSwitchRequest(rulesContext);
            mediaInfo.type = Constants.AUDIO;
            const audio = bolaRule.getSwitchRequest(rulesContext);

            expect(audioBefore.reason.placeholderBuffer).toBeGreaterThan(0);
            expect(videoBefore.reason.placeholderBuffer).toBeGreaterThan(0);
            expect(audio.reason.placeholderBuffer).toBe(0);
            expect(video.reason.placeholderBuffer).toBe(0);
        });

        it('does not add the time since the last call before the buffer ran empty', () => {
            bufferLevel = 5;
            waitBetweenCalls(4000);
            vi.advanceTimersByTime(8000);

            eventBus.trigger(MediaPlayerEvents.BUFFER_EMPTY, { mediaType: Constants.VIDEO, streamId: STREAM_ID });
            bufferLevel = 0;
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBe(0);
            expect(switchRequest.representation).toBe(representations[0]);
        });

        it('does not add the time since the last download before the buffer ran empty', () => {
            bufferLevel = 5;
            waitBetweenCalls(4000);
            httpRequestAdded();
            vi.advanceTimersByTime(8000);

            eventBus.trigger(MediaPlayerEvents.BUFFER_EMPTY, { mediaType: Constants.VIDEO, streamId: STREAM_ID });
            bufferLevel = 0;
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBe(0);
            expect(switchRequest.representation).toBe(representations[0]);
        });

        it('adds the time since a download that finished after the buffer ran empty', () => {
            bufferLevel = 5;
            waitBetweenCalls(4000);
            vi.advanceTimersByTime(8000);

            eventBus.trigger(MediaPlayerEvents.BUFFER_EMPTY, { mediaType: Constants.VIDEO, streamId: STREAM_ID });
            bufferLevel = 0;
            httpRequestAdded();
            vi.advanceTimersByTime(3000);
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBeCloseTo(3, 6);
        });

        it('keeps the video timing when only the audio buffer runs empty after some time', () => {
            bufferLevel = 5;
            waitBetweenCalls(4000);
            mediaInfo.type = Constants.AUDIO;
            enterSteadyState();
            waitBetweenCalls(4000);
            mediaInfo.type = Constants.VIDEO;
            const videoBefore = bolaRule.getSwitchRequest(rulesContext);
            vi.advanceTimersByTime(8000);

            eventBus.trigger(MediaPlayerEvents.BUFFER_EMPTY, { mediaType: Constants.AUDIO, streamId: STREAM_ID });
            const video = bolaRule.getSwitchRequest(rulesContext);
            mediaInfo.type = Constants.AUDIO;
            bufferLevel = 0;
            const audio = bolaRule.getSwitchRequest(rulesContext);

            // The video placeholder buffer still grows by the elapsed time, the steady state may trim it afterwards
            expect(audio.reason.placeholderBuffer).toBe(0);
            expect(video.reason.placeholderBuffer).toBeGreaterThan(videoBefore.reason.placeholderBuffer);
        });

        it('ignores a BUFFER_EMPTY event for a stream without BOLA state', () => {
            bufferLevel = 5;
            waitBetweenCalls(4000);
            const before = bolaRule.getSwitchRequest(rulesContext);

            eventBus.trigger(MediaPlayerEvents.BUFFER_EMPTY, { mediaType: Constants.AUDIO, streamId: 'unknownStream' });
            const after = bolaRule.getSwitchRequest(rulesContext);

            expect(before.reason.placeholderBuffer).toBeGreaterThan(0);
            expect(after.reason.placeholderBuffer).toBe(before.reason.placeholderBuffer);
        });

        it('deflates the placeholder buffer to the minimum buffer level of r1 when a download at r1 is abandoned', () => {
            // The throughput keeps BOLA at r1 with an effective buffer level of 14 s, the minimum of r1 is 11.33 s
            bufferLevel = 6;
            throughputInKbit = 2500;
            waitBetweenCalls(8000);

            eventBus.trigger(MediaPlayerEvents.FRAGMENT_LOADING_ABANDONED, {
                streamId: STREAM_ID,
                mediaType: Constants.VIDEO
            });
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBeCloseTo(11.33 - 6, 2);
        });

        it('deflates the placeholder buffer to the 10 s minimum when a download at r0 is abandoned', () => {
            bufferLevel = 2;
            waitBetweenCalls(4000);
            bufferLevel = 8;

            eventBus.trigger(MediaPlayerEvents.FRAGMENT_LOADING_ABANDONED, {
                streamId: STREAM_ID,
                mediaType: Constants.VIDEO
            });
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.placeholderBuffer).toBeCloseTo(2, 6);
        });

        it('returns to the startup state on a seek', () => {
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { streamId: STREAM_ID });
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.state).toBe(STARTUP);
        });

        [
            { title: 'the max bitrate setting changes', trigger: () => eventBus.trigger(Events.SETTING_UPDATED_MAX_BITRATE) },
            { title: 'the min bitrate setting changes', trigger: () => eventBus.trigger(Events.SETTING_UPDATED_MIN_BITRATE) },
            {
                title: 'the video element is resized with limitBitrateByPortal',
                trigger: () => {
                    Settings(context).getInstance().update({ streaming: { abr: { limitBitrateByPortal: true } } });
                    eventBus.trigger(Events.VIDEO_ELEMENT_RESIZED);
                }
            }
        ].forEach(({ title, trigger }) => {
            it(`builds the state again from the current Representations when ${title}`, () => {
                representations = representations.slice(0, 2);

                trigger();
                const switchRequest = bolaRule.getSwitchRequest(rulesContext);

                expect(switchRequest.reason.state).toBe(STARTUP);
                expect(switchRequest.representation).toBe(representations[1]);
            });
        });

        it('keeps the state when the video element is resized without limitBitrateByPortal', () => {
            eventBus.trigger(Events.VIDEO_ELEMENT_RESIZED);
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.state).toBe(STEADY);
        });

        it('starts over after reset', () => {
            bolaRule.reset();

            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.state).toBe(STARTUP);
            expect(abrController.getPossibleVoRepresentationsFilteredBySettings).toHaveBeenCalledTimes(2);
        });
    });

    it('keeps the one bitrate state on a seek', () => {
        representations = [createRepresentation(0, 1000000)];
        bolaRule.getSwitchRequest(rulesContext);

        eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { streamId: STREAM_ID });
        const switchRequest = bolaRule.getSwitchRequest(rulesContext);

        expect(switchRequest.reason.state).toBe(ONE_BITRATE);
    });

    // Every event that clears the placeholder buffer must also drop the time before the event. Otherwise the next
    // decision in the steady state adds this time back to the placeholder buffer.
    describe('time before an event that clears the placeholder buffer', () => {
        // Builds up a placeholder buffer in the steady state, waits, triggers the event and returns the reason of the
        // first decision in the steady state after it. A new rule instance per call keeps the runs independent.
        function reasonAfterEvent({ mediaType, trigger, returnToSteadyState }, msBeforeEvent) {
            bolaRule.reset();
            bolaRule = createUnderTest();
            mediaInfo.type = mediaType;
            enterSteadyState();
            bufferLevel = 5;
            waitBetweenCalls(4000);
            vi.advanceTimersByTime(msBeforeEvent);

            trigger();
            if (returnToSteadyState) {
                returnToSteadyState();
            }
            return bolaRule.getSwitchRequest(rulesContext).reason;
        }

        [
            {
                title: 'the video buffer runs empty',
                mediaType: Constants.VIDEO,
                trigger: () => eventBus.trigger(MediaPlayerEvents.BUFFER_EMPTY,
                    { mediaType: Constants.VIDEO, streamId: STREAM_ID })
            },
            {
                title: 'the audio buffer runs empty',
                mediaType: Constants.AUDIO,
                trigger: () => eventBus.trigger(MediaPlayerEvents.BUFFER_EMPTY,
                    { mediaType: Constants.AUDIO, streamId: STREAM_ID })
            },
            {
                title: 'the player seeks',
                mediaType: Constants.VIDEO,
                trigger: () => eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { streamId: STREAM_ID }),
                // The startup state needs a downloaded segment to leave, which also adds an HTTP request metric
                returnToSteadyState: () => {
                    bolaRule.getSwitchRequest(rulesContext);
                    fragmentLoaded(10, 2);
                    httpRequestAdded();
                    bolaRule.getSwitchRequest(rulesContext);
                }
            }
        ].forEach((event) => {
            it(`does not add the time before the event when ${event.title}`, () => {
                const withoutWait = reasonAfterEvent(event, 0);
                const withWait = reasonAfterEvent(event, 8000);

                expect(withWait.state).toBe(STEADY);
                expect(withWait.placeholderBuffer).toBe(withoutWait.placeholderBuffer);
            });
        });
    });

    describe('handleNewMediaInfo', () => {
        beforeEach(() => {
            enterSteadyState();
        });

        it('builds the state of the media type again', () => {
            bolaRule.handleNewMediaInfo(mediaInfo);
            const switchRequest = bolaRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.state).toBe(STARTUP);
            expect(abrController.getPossibleVoRepresentationsFilteredBySettings).toHaveBeenCalledTimes(2);
        });

        [
            { title: 'without a MediaInfo', input: undefined },
            { title: 'without a streamInfo', input: { type: Constants.VIDEO } },
            { title: 'for another media type', input: { type: Constants.AUDIO, streamInfo: { id: STREAM_ID } } }
        ].forEach(({ title, input }) => {
            it(`keeps the state ${title}`, () => {
                bolaRule.handleNewMediaInfo(input);
                const switchRequest = bolaRule.getSwitchRequest(rulesContext);

                expect(switchRequest.reason.state).toBe(STEADY);
            });
        });
    });
});
