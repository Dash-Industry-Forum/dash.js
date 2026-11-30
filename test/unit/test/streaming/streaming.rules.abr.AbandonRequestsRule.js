import { describe, it, beforeEach, expect } from 'vite-plus/test';
import AbandonRequestsRule from '../../../../src/streaming/rules/abr/AbandonRequestsRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import Settings from '../../../../src/core/Settings.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import RulesContextMock from '../../mocks/RulesContextMock.js';

describe('AbandonRequestsRule', () => {
    let context;

    function createUnderTest(config = {}) {
        return AbandonRequestsRule(context).create(config);
    }

    beforeEach(() => {
        context = {};
    });

    describe('shouldAbandon', () => {
        it('returns NO_CHANGE without a rules context', () => {
            const abandonRequestsRule = createUnderTest();

            const switchRequest = abandonRequestsRule.shouldAbandon();

            expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('returns NO_CHANGE before the first byte of the request arrived', () => {
            const abandonRequestsRule = createUnderTest({
                dashMetrics: new DashMetricsMock(),
                mediaPlayerModel: new MediaPlayerModelMock(),
                settings: Settings(context).getInstance()
            });

            const switchRequest = abandonRequestsRule.shouldAbandon(new RulesContextMock());

            expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
        });
    });
});
