import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import InsufficientBufferRule from '../../../../src/streaming/rules/abr/InsufficientBufferRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Settings from '../../../../src/core/Settings.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';

describe('InsufficientBufferRule', () => {
    let context;
    let eventBus;
    let bufferState;
    let representation;
    let rulesContext;
    let rule;

    function createUnderTest() {
        const dashMetrics = { getCurrentBufferState: vi.fn(() => bufferState) };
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
        representation = { id: 1, fragmentDuration: 4 };
        rulesContext = {
            getMediaInfo: () => ({}),
            getMediaType: () => 'video',
            getAbrController: () => ({ getOptimalRepresentationForBitrate: vi.fn(() => representation) }),
            getStreamInfo: () => ({ id: 'DUMMY_STREAM-01' }),
            getRepresentation: () => representation,
            getScheduleController: () => ({
                getPlaybackController: () => ({ getLowLatencyModeEnabled: () => false })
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

            expect(switchRequest.representation.id).toBe(1);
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
            expect(twoAppended.representation.id).toBe(1);
        });
    });
});
