import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import InsufficientBufferRule from '../../../../src/streaming/rules/abr/InsufficientBufferRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Settings from '../../../../src/core/Settings.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';

describe('InsufficientBufferRule', () => {
    let context;
    let eventBus;
    let bufferState;
    let bufferLevel;
    let throughputInKbit;
    let lowLatencyMode;
    let representation;
    let lowestRepresentation;
    let abrController;
    let rulesContext;
    let rule;

    function createUnderTest() {
        const dashMetrics = {
            getCurrentBufferState: vi.fn(() => bufferState),
            getCurrentBufferLevel: vi.fn(() => bufferLevel)
        };
        return InsufficientBufferRule(context).create({ dashMetrics, settings: Settings(context).getInstance() });
    }

    function appendFragment(startTime) {
        // Payloads can't be reused, the event bus adds properties to them
        eventBus.trigger(Events.BYTES_APPENDED_END_FRAGMENT, { mediaType: 'video', startTime });
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        bufferState = null;
        bufferLevel = 6;
        throughputInKbit = 3000;
        lowLatencyMode = false;
        representation = { id: 1, fragmentDuration: 4 };
        lowestRepresentation = { id: 0 };
        // A target bitrate of 0 asks for the lowest Representation
        abrController = {
            getOptimalRepresentationForBitrate: vi.fn((info, bitrate) =>
                (bitrate === 0 ? lowestRepresentation : representation))
        };
        rulesContext = {
            getMediaInfo: () => ({}),
            getMediaType: () => 'video',
            getAbrController: () => abrController,
            getThroughputController: () => ({ getAverageThroughput: vi.fn(() => throughputInKbit) }),
            getStreamInfo: () => ({ id: 'DUMMY_STREAM-01' }),
            getRepresentation: () => representation,
            getScheduleController: () => ({
                getPlaybackController: () => ({ getLowLatencyModeEnabled: () => lowLatencyMode })
            })
        };
        rule = createUnderTest();
    });

    afterEach(() => {
        rule.reset();
    });

    describe('getSwitchRequest', () => {
        it('returns NO_CHANGE without a rules context', () => {
            expect(rule.getSwitchRequest().representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('returns NO_CHANGE with a malformed rules context', () => {
            expect(rule.getSwitchRequest({}).representation).toBe(SwitchRequest.NO_CHANGE);
        });

        [
            { title: 'without a buffer state', state: null, fragmentDuration: 4 },
            { title: 'with an empty buffer', state: MetricsConstants.BUFFER_EMPTY, fragmentDuration: 4 },
            { title: 'with a loaded buffer and an unknown fragment duration', state: MetricsConstants.BUFFER_LOADED, fragmentDuration: NaN }
        ].forEach(({ title, state, fragmentDuration }) => {
            it(`returns NO_CHANGE on the first call ${title}`, () => {
                bufferState = state ? { state } : null;
                representation.fragmentDuration = fragmentDuration;

                expect(rule.getSwitchRequest(rulesContext).representation).toBe(SwitchRequest.NO_CHANGE);
            });
        });

        it('switches to the lowest Representation when the buffer runs empty after two appended fragments', () => {
            bufferState = { state: MetricsConstants.BUFFER_LOADED };
            representation.fragmentDuration = NaN;
            appendFragment(0);
            appendFragment(4);
            bufferState = { state: MetricsConstants.BUFFER_EMPTY };
            representation.fragmentDuration = 4;

            const switchRequest = rule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(lowestRepresentation);
            expect(switchRequest.reason.message).toContain('buffer is empty');
        });

        it('ignores an empty buffer until two fragments were appended', () => {
            bufferState = { state: MetricsConstants.BUFFER_EMPTY };

            const noneAppended = rule.getSwitchRequest(rulesContext);
            appendFragment(0);
            const oneAppended = rule.getSwitchRequest(rulesContext);
            appendFragment(4);
            const twoAppended = rule.getSwitchRequest(rulesContext);

            expect(noneAppended.representation).toBe(SwitchRequest.NO_CHANGE);
            expect(oneAppended.representation).toBe(SwitchRequest.NO_CHANGE);
            expect(twoAppended.representation).toBe(lowestRepresentation);
        });

        describe('after two appended fragments', () => {
            beforeEach(() => {
                bufferState = { state: MetricsConstants.BUFFER_LOADED };
                appendFragment(0);
                appendFragment(4);
            });

            it('limits the bitrate so that a fragment loads before the buffer runs out', () => {
                // 3000 kbit/s * 0.7 safety factor * 6 s buffer / 4 s fragment
                const rules = { insufficientBufferRule: { priority: 3 } };
                Settings(context).getInstance().update({ streaming: { abr: { rules } } });

                const switchRequest = rule.getSwitchRequest(rulesContext);

                expect(switchRequest.representation).toBe(representation);
                expect(switchRequest.priority).toBe(3);
                expect(switchRequest.reason.bitrate).toBeCloseTo(3150, 6);
                expect(abrController.getOptimalRepresentationForBitrate.mock.calls[0][1]).toBeCloseTo(3150, 6);
            });

            [
                { title: 'with an empty buffer level', arrange: () => { bufferLevel = 0; } },
                { title: 'while the throughput is unknown', arrange: () => { throughputInKbit = NaN; } },
                { title: 'in low latency mode', arrange: () => { lowLatencyMode = true; } }
            ].forEach(({ title, arrange }) => {
                it(`returns NO_CHANGE ${title}`, () => {
                    arrange();

                    expect(rule.getSwitchRequest(rulesContext).representation).toBe(SwitchRequest.NO_CHANGE);
                });
            });

            it('ignores the buffer state again after a seek', () => {
                bufferState = { state: MetricsConstants.BUFFER_EMPTY };

                eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING);

                expect(rule.getSwitchRequest(rulesContext).representation).toBe(SwitchRequest.NO_CHANGE);
            });
        });

        [
            { title: 'without a start time', payload: { mediaType: 'video', startTime: NaN } },
            { title: 'of other media types', payload: { mediaType: 'text', startTime: 0 } },
            { title: 'of audio for video', payload: { mediaType: 'audio', startTime: 0 } }
        ].forEach(({ title, payload }) => {
            it(`does not count appended fragments ${title}`, () => {
                bufferState = { state: MetricsConstants.BUFFER_EMPTY };

                eventBus.trigger(Events.BYTES_APPENDED_END_FRAGMENT, { ...payload });
                eventBus.trigger(Events.BYTES_APPENDED_END_FRAGMENT, { ...payload });

                expect(rule.getSwitchRequest(rulesContext).representation).toBe(SwitchRequest.NO_CHANGE);
            });
        });
    });
});
