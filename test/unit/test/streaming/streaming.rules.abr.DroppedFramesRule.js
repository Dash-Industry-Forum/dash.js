import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import DroppedFramesRule from '../../../../src/streaming/rules/abr/DroppedFramesRule.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import Settings from '../../../../src/core/Settings.js';
import RulesContextMock from '../../mocks/RulesContextMock.js';

// The rule needs more than 375 frames of a Representation and more than 15% of them dropped
describe('DroppedFramesRule', () => {
    let context;
    let representations;
    let frameHistory;
    let rulesContext;
    let droppedFramesRule;

    function createUnderTest() {
        return DroppedFramesRule(context).create({});
    }

    beforeEach(() => {
        context = {};
        representations = ['r0', 'r1', 'r2'].map((id, absoluteIndex) => ({ id, absoluteIndex }));
        frameHistory = {};
        rulesContext = {
            getDroppedFramesHistory: () => ({ getFrameHistory: vi.fn(() => frameHistory) }),
            getStreamInfo: () => ({ id: 'streamId' }),
            getMediaInfo: () => ({ type: 'video' }),
            getAbrController: () => ({ getPossibleVoRepresentationsFilteredBySettings: vi.fn(() => representations) })
        };
        droppedFramesRule = createUnderTest();
    });

    describe('getSwitchRequest', () => {
        [
            { title: 'without a rules context', input: () => undefined },
            { title: 'with a malformed rules context', input: () => ({}) },
            { title: 'without a dropped frames history', input: () => new RulesContextMock() },
            {
                title: 'without frames of the stream',
                input: () => ({
                    ...rulesContext,
                    getDroppedFramesHistory: () => ({ getFrameHistory: () => undefined })
                })
            },
            { title: 'with an empty frame history', input: () => rulesContext }
        ].forEach(({ title, input }) => {
            it(`returns NO_CHANGE ${title}`, () => {
                const switchRequest = droppedFramesRule.getSwitchRequest(input());

                expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
            });
        });

        it('switches below a Representation that dropped too many frames', () => {
            const rules = { droppedFramesRule: { priority: 2 } };
            Settings(context).getInstance().update({ streaming: { abr: { rules } } });
            frameHistory = { r2: { droppedVideoFrames: 80, totalVideoFrames: 400 } };

            const switchRequest = droppedFramesRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[1]);
            expect(switchRequest.priority).toBe(2);
            expect(switchRequest.reason.droppedFrames).toBe(80);
        });

        it('switches below the lowest Representation that dropped too many frames', () => {
            frameHistory = {
                r1: { droppedVideoFrames: 80, totalVideoFrames: 400 },
                r2: { droppedVideoFrames: 80, totalVideoFrames: 400 }
            };

            const switchRequest = droppedFramesRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[0]);
        });

        [
            { title: 'with 375 frames or fewer', frames: { droppedVideoFrames: 300, totalVideoFrames: 375 } },
            { title: 'with 15% dropped frames or fewer', frames: { droppedVideoFrames: 60, totalVideoFrames: 400 } }
        ].forEach(({ title, frames }) => {
            it(`returns NO_CHANGE ${title}`, () => {
                frameHistory = { r2: frames };

                const switchRequest = droppedFramesRule.getSwitchRequest(rulesContext);

                expect(switchRequest.representation).toBe(SwitchRequest.NO_CHANGE);
            });
        });

        it('ignores dropped frames of the lowest Representation', () => {
            frameHistory = {
                r0: { droppedVideoFrames: 400, totalVideoFrames: 400 },
                r2: { droppedVideoFrames: 80, totalVideoFrames: 400 }
            };

            const switchRequest = droppedFramesRule.getSwitchRequest(rulesContext);

            expect(switchRequest.representation).toBe(representations[1]);
        });
    });
});
