import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import SwitchHistoryRule from '../../../../src/streaming/rules/abr/SwitchHistoryRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import Settings from '../../../../src/core/Settings.js';
import RulesContextMock from '../../mocks/RulesContextMock.js';

// The rule needs 8 switch samples, counted from the lowest Representation up, and more drops than 7.5% of the
// samples without a drop
describe('SwitchHistoryRule', () => {
    let context;
    let representations;
    let switchRequests;
    let switchRequestHistory;
    let rulesContext;
    let switchHistoryRule;

    function createUnderTest() {
        return SwitchHistoryRule(context).create();
    }

    beforeEach(() => {
        context = {};
        representations = ['r0', 'r1', 'r2'].map((id, absoluteIndex) => ({ id, absoluteIndex }));
        switchRequests = {};
        switchRequestHistory = { getSwitchRequests: vi.fn(() => switchRequests) };
        rulesContext = {
            getStreamInfo: () => ({ id: 'streamId' }),
            getMediaType: () => 'video',
            getMediaInfo: () => ({ type: 'video' }),
            getSwitchRequestHistory: () => switchRequestHistory,
            getAbrController: () => ({ getPossibleVoRepresentationsFilteredBySettings: () => representations })
        };
        switchHistoryRule = createUnderTest();
    });

    describe('getSwitchRequest', () => {
        it('returns NO_CHANGE without a rules context', () => {
            expect(switchHistoryRule.getSwitchRequest().representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('returns NO_CHANGE without a switch request history', () => {
            switchRequestHistory = null;

            expect(switchHistoryRule.getSwitchRequest(rulesContext).representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('switches below a Representation that was dropped too often', () => {
            const rules = { switchHistoryRule: { priority: 2 } };
            Settings(context).getInstance().update({ streaming: { abr: { rules } } });
            switchRequests = { r1: { drops: 1, noDrops: 7 } };

            const switchRequest = switchHistoryRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[0]);
            expect(switchRequest.priority).toBe(2);
            expect(switchRequest.reason).toEqual(expect.objectContaining({ drops: 1, noDrops: 7 }));
            expect(switchRequestHistory.getSwitchRequests).toHaveBeenCalledWith('streamId', 'video');
        });

        it('adds up the samples of the lower Representations', () => {
            switchRequests = { r0: { drops: 0, noDrops: 4 }, r1: { drops: 1, noDrops: 3 } };

            const switchRequest = switchHistoryRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[0]);
            expect(switchRequest.reason).toEqual(expect.objectContaining({ drops: 1, noDrops: 7 }));
        });

        it('keeps the lowest Representation when it was dropped from', () => {
            switchRequests = { r0: { drops: 1, noDrops: 7 } };

            const switchRequest = switchHistoryRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[0]);
        });

        it('keeps a Representation without drops when only the lower ones were dropped from', () => {
            // r0 alone has too few samples; together with r1 the drops exceed the threshold
            switchRequests = { r0: { drops: 1, noDrops: 3 }, r1: { drops: 0, noDrops: 4 } };

            const switchRequest = switchHistoryRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[1]);
            expect(switchRequest.reason).toEqual(expect.objectContaining({ drops: 1, noDrops: 7 }));
        });

        it('keeps the Representation that only had drops (drops / noDrops divides by zero)', () => {
            // RulesContextMock reports { drops: 10, noDrops: 0 } for Representation 1
            const switchRequest = switchHistoryRule.getSwitchRequest(new RulesContextMock());

            expect(switchRequest.representation.id).toBe(1);
        });

        [
            { title: 'with fewer than 8 samples', requests: { r1: { drops: 1, noDrops: 6 } } },
            { title: 'without drops', requests: { r1: { drops: 0, noDrops: 8 } } }
        ].forEach(({ title, requests }) => {
            it(`returns NO_CHANGE ${title}`, () => {
                switchRequests = requests;

                expect(switchHistoryRule.getSwitchRequest(rulesContext).representation).toBe(SwitchRequest.NO_CHANGE);
            });
        });
    });
});
