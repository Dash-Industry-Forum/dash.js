import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import L2ARule from '../../../../src/streaming/rules/abr/L2ARule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';

const STARTUP = 'L2A_STATE_STARTUP';
const STEADY = 'L2A_STATE_STEADY';

describe('L2ARule', () => {
    let context;
    let eventBus;
    let mediaInfo;
    let representations;
    let bufferLevel;
    let throughputInKbit;
    let httpRequest;
    let segmentNumber;
    let scheduleController;
    let abrController;
    let rulesContext;
    let l2aRule;

    function createUnderTest() {
        return L2ARule(context).create({
            dashMetrics: {
                getCurrentBufferLevel: vi.fn(() => bufferLevel),
                getCurrentHttpRequest: vi.fn(() => httpRequest)
            }
        });
    }

    function fragmentLoaded(start, representation = representations[0]) {
        eventBus.trigger(Events.MEDIA_FRAGMENT_LOADED, { chunk: { start, duration: 2, representation } });
    }

    // The decision for the segment after the one that was just requested
    function decideNextSegment() {
        httpRequest = { url: `segment-${segmentNumber++}.m4s`, type: HTTPRequest.MEDIA_SEGMENT_TYPE };
        return l2aRule.getSwitchRequest(rulesContext);
    }

    // Starts at r0 and leaves the startup state with a loaded segment and exactly the 1.5 s target buffer
    function enterSteadyState() {
        const throughputBefore = throughputInKbit;
        throughputInKbit = 500;
        bufferLevel = 1.5;
        l2aRule.getSwitchRequest(rulesContext);
        fragmentLoaded(0);
        l2aRule.getSwitchRequest(rulesContext);
        throughputInKbit = throughputBefore;
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        mediaInfo = { type: Constants.VIDEO };
        representations = [1000, 2000, 4000].map((bitrateInKbit, absoluteIndex) => ({
            id: `r${absoluteIndex}`,
            absoluteIndex,
            bitrateInKbit,
            bandwidth: bitrateInKbit * 1000,
            mediaInfo
        }));
        bufferLevel = 0;
        throughputInKbit = 10000;
        httpRequest = { url: 'init.mp4', type: HTTPRequest.INIT_SEGMENT_TYPE };
        segmentNumber = 0;
        scheduleController = { setTimeToLoadDelay: vi.fn() };
        abrController = {
            getOptimalRepresentationForBitrate: vi.fn((info, bitrateInKbit) => {
                const candidates = representations.filter((rep) => rep.bitrateInKbit <= bitrateInKbit);
                return candidates.length ? candidates[candidates.length - 1] : representations[0];
            }),
            getPossibleVoRepresentationsFilteredBySettings: vi.fn(() => representations),
            getRepresentationByAbsoluteIndex: vi.fn((absoluteIndex) => representations[absoluteIndex])
        };
        rulesContext = {
            getMediaType: () => mediaInfo.type,
            getMediaInfo: () => mediaInfo,
            getScheduleController: () => scheduleController,
            getThroughputController: () => ({
                getSafeAverageThroughput: () => throughputInKbit,
                getAverageThroughput: () => throughputInKbit
            }),
            getAbrController: () => abrController,
            getVideoModel: () => ({ getPlaybackRate: () => 1 })
        };
        l2aRule = createUnderTest();
    });

    afterEach(() => {
        l2aRule.reset();
    });

    describe('getSwitchRequest', () => {
        it('returns NO_CHANGE without a rules context', () => {
            expect(l2aRule.getSwitchRequest().representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('returns NO_CHANGE for audio without touching the load delay', () => {
            mediaInfo.type = Constants.AUDIO;

            const switchRequest = l2aRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
            expect(scheduleController.setTimeToLoadDelay).not.toHaveBeenCalled();
        });

        it('returns NO_CHANGE when the MediaInfo has no type', () => {
            rulesContext.getMediaType = () => Constants.VIDEO;
            mediaInfo = {};

            const switchRequest = l2aRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('resets the load delay and uses the configured priority', () => {
            Settings(context).getInstance().update({ streaming: { abr: { rules: { l2ARule: { priority: 4 } } } } });

            const switchRequest = l2aRule.getSwitchRequest(rulesContext);

            expect(scheduleController.setTimeToLoadDelay).toHaveBeenCalledWith(0);
            expect(switchRequest.priority).toBe(4);
        });
    });

    describe('startup state', () => {
        it('returns NO_CHANGE while the throughput is unknown', () => {
            throughputInKbit = NaN;

            const switchRequest = l2aRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
            expect(switchRequest.reason.state).toBe(STARTUP);
        });

        it('selects the Representation for the measured throughput', () => {
            throughputInKbit = 2500;

            const switchRequest = l2aRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[1]);
            expect(switchRequest.reason).toEqual(expect.objectContaining({ state: STARTUP, throughput: 2500 }));
            expect(abrController.getOptimalRepresentationForBitrate).toHaveBeenCalledWith(mediaInfo, 2500, true);
        });

        [
            { title: 'before the first segment was loaded', loadFragment: false, level: 2 },
            { title: 'while the buffer is below the 1.5 s target', loadFragment: true, level: 1 }
        ].forEach(({ title, loadFragment, level }) => {
            it(`stays in the startup state ${title}`, () => {
                bufferLevel = level;
                if (loadFragment) {
                    l2aRule.getSwitchRequest(rulesContext);
                    fragmentLoaded(0);
                }

                l2aRule.getSwitchRequest(rulesContext);
                const switchRequest = l2aRule.getSwitchRequest(rulesContext);

                expect(switchRequest.reason.state).toBe(STARTUP);
            });
        });

        it('enters the steady state once a segment was loaded and the buffer reached 1.5 s', () => {
            enterSteadyState();

            const switchRequest = l2aRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.state).toBe(STEADY);
        });
    });

    describe('steady state', () => {
        beforeEach(() => {
            enterSteadyState();
        });

        it('keeps the current Representation for the init segment', () => {
            abrController.getPossibleVoRepresentationsFilteredBySettings.mockClear();

            const switchRequest = l2aRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[0]);
            expect(abrController.getPossibleVoRepresentationsFilteredBySettings).not.toHaveBeenCalled();
        });

        it('decides only once per segment', () => {
            const first = decideNextSegment();
            const callsAfterFirst = abrController.getPossibleVoRepresentationsFilteredBySettings.mock.calls.length;

            const again = l2aRule.getSwitchRequest(rulesContext);

            expect(again.representation).toBe(first.representation);
            expect(abrController.getPossibleVoRepresentationsFilteredBySettings).toHaveBeenCalledTimes(callsAfterFirst);
        });

        it('keeps the Representation of the last loaded segment for the segment request it already decided on', () => {
            decideNextSegment();

            fragmentLoaded(2, representations[2]);
            const switchRequest = l2aRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[2]);
        });

        [
            { throughput: 1500, expected: 0 },
            { throughput: 3000, expected: 1 },
            { throughput: 10000, expected: 2 }
        ].forEach(({ throughput, expected }) => {
            // Only the final quality: how fast L2A gets there depends on the unit mix-up in #5236
            it(`settles on r${expected} at a constant throughput of ${throughput} kbit/s`, () => {
                throughputInKbit = throughput;

                const decisions = Array.from({ length: 10 }, () => decideNextSegment().representation);

                expect(decisions.slice(-3)).toEqual(Array(3).fill(representations[expected]));
            });
        });

        it('switches to r0 at the first segment after the throughput dropped below r1', () => {
            throughputInKbit = 10000;
            Array.from({ length: 4 }, () => decideNextSegment());

            throughputInKbit = 1500;
            const switchRequest = decideNextSegment();

            expect(switchRequest.representation).toBe(representations[0]);
        });

        it('treats a throughput below 1 kbit/s as 1 kbit/s', () => {
            throughputInKbit = 0;

            const switchRequest = decideNextSegment();

            expect(switchRequest.representation).toBe(representations[0]);
        });
    });

    describe('events', () => {
        it('returns to the startup state on a seek', () => {
            enterSteadyState();

            eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING);
            const switchRequest = l2aRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.state).toBe(STARTUP);
        });

        it('needs a newly loaded segment to leave the startup state again after a seek', () => {
            enterSteadyState();
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING);

            l2aRule.getSwitchRequest(rulesContext);
            const withoutSegment = l2aRule.getSwitchRequest(rulesContext);
            fragmentLoaded(10);
            l2aRule.getSwitchRequest(rulesContext);
            const withSegment = l2aRule.getSwitchRequest(rulesContext);

            expect(withoutSegment.reason.state).toBe(STARTUP);
            expect(withSegment.reason.state).toBe(STEADY);
        });

        it('ignores loaded segments of a media type it has no state for', () => {
            const audioRepresentation = { ...representations[0], mediaInfo: { type: Constants.AUDIO } };
            bufferLevel = 2;
            l2aRule.getSwitchRequest(rulesContext);

            fragmentLoaded(0, audioRepresentation);
            l2aRule.getSwitchRequest(rulesContext);
            const switchRequest = l2aRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.state).toBe(STARTUP);
        });

        it('starts over after reset', () => {
            enterSteadyState();

            l2aRule.reset();
            const switchRequest = l2aRule.getSwitchRequest(rulesContext);

            expect(switchRequest.reason.state).toBe(STARTUP);
        });
    });
});
