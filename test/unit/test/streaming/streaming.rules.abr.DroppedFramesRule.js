import { describe, it, beforeEach, expect } from 'vite-plus/test';
import DroppedFramesRule from '../../../../src/streaming/rules/abr/DroppedFramesRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import RulesContextMock from '../../mocks/RulesContextMock.js';

describe('DroppedFramesRule', () => {
    let context;

    function createUnderTest() {
        return DroppedFramesRule(context).create({});
    }

    beforeEach(() => {
        context = {};
    });

    describe('getSwitchRequest', () => {
        [
            { title: 'without a rules context', rulesContext: undefined },
            { title: 'with a malformed rules context', rulesContext: {} },
            { title: 'without a dropped frames history', rulesContext: new RulesContextMock() }
        ].forEach(({ title, rulesContext }) => {
            it(`returns NO_CHANGE ${title}`, () => {
                const droppedFramesRule = createUnderTest();

                const switchRequest = droppedFramesRule.getSwitchRequest(rulesContext);

                expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
            });
        });
    });
});
