import { describe, it, beforeEach, expect } from 'vite-plus/test';
import BolaRule from '../../../../src/streaming/rules/abr/BolaRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import RulesContextMock from '../../mocks/RulesContextMock.js';

describe('BolaRule', () => {
    let context;

    function createUnderTest(config = {}) {
        return BolaRule(context).create(config);
    }

    beforeEach(() => {
        context = {};
    });

    describe('getSwitchRequest', () => {
        [
            { title: 'without a rules context', rulesContext: undefined },
            { title: 'with a malformed rules context', rulesContext: {} },
            // The schedule controller of RulesContextMock has no setTimeToLoadDelay(), the rule catches the error
            { title: 'when evaluating the rules context fails', rulesContext: new RulesContextMock() }
        ].forEach(({ title, rulesContext }) => {
            it(`returns NO_CHANGE ${title}`, () => {
                const bolaRule = createUnderTest();

                const switchRequest = bolaRule.getSwitchRequest(rulesContext);

                expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
            });
        });
    });
});
