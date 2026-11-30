import { describe, it, beforeEach, expect } from 'vite-plus/test';
import SwitchHistoryRule from '../../../../src/streaming/rules/abr/SwitchHistoryRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import RulesContextMock from '../../mocks/RulesContextMock.js';

describe('SwitchHistoryRule', () => {
    let context;

    function createUnderTest() {
        return SwitchHistoryRule(context).create();
    }

    beforeEach(() => {
        context = {};
    });

    describe('getSwitchRequest', () => {
        it('returns NO_CHANGE without a rules context', () => {
            const switchHistoryRule = createUnderTest();

            const switchRequest = switchHistoryRule.getSwitchRequest();

            expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('keeps the Representation that only had drops (drops / noDrops divides by zero)', () => {
            // RulesContextMock reports { drops: 10, noDrops: 0 } for Representation 1
            const switchHistoryRule = createUnderTest();

            const switchRequest = switchHistoryRule.getSwitchRequest(new RulesContextMock());

            expect(switchRequest.representation.id).toBe(1);
        });
    });
});
