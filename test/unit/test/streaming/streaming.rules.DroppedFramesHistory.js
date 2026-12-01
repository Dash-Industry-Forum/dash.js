import { describe, it, beforeEach, expect } from 'vite-plus/test';
import DroppedFramesHistory from '../../../../src/streaming/rules/DroppedFramesHistory.js';

describe('DroppedFramesHistory', () => {
    let context;
    let history;

    function createUnderTest() {
        return DroppedFramesHistory(context).create();
    }

    beforeEach(() => {
        context = {};
        history = createUnderTest();
    });

    describe('push', () => {
        it('attributes the frames since the last push to the Representation', () => {
            history.push('stream', 'r1', { droppedVideoFrames: 5, totalVideoFrames: 100 });
            history.push('stream', 'r2', { droppedVideoFrames: 8, totalVideoFrames: 160 });

            expect(history.getFrameHistory('stream')).toEqual(expect.objectContaining({
                r1: { droppedVideoFrames: 5, totalVideoFrames: 100 },
                r2: { droppedVideoFrames: 3, totalVideoFrames: 60 }
            }));
        });

        it('adds up the frames of several intervals of the same Representation', () => {
            history.push('stream', 'r1', { droppedVideoFrames: 5, totalVideoFrames: 100 });
            history.push('stream', 'r1', { droppedVideoFrames: 7, totalVideoFrames: 150 });

            expect(history.getFrameHistory('stream').r1).toEqual({ droppedVideoFrames: 7, totalVideoFrames: 150 });
        });

        it('counts missing frame numbers as 0', () => {
            history.push('stream', 'r1', null);

            expect(history.getFrameHistory('stream').r1).toEqual({ droppedVideoFrames: 0, totalVideoFrames: 0 });
        });

        it('ignores a push without a Representation id', () => {
            history.push('stream', undefined, { droppedVideoFrames: 5, totalVideoFrames: 100 });

            expect(history.getFrameHistory('stream')).toBeUndefined();
        });

        it('keeps the frame counts of each stream apart', () => {
            history.push('stream-a', 'r1', { droppedVideoFrames: 5, totalVideoFrames: 100 });
            history.push('stream-b', 'r1', { droppedVideoFrames: 2, totalVideoFrames: 40 });

            expect(history.getFrameHistory('stream-a').r1).toEqual({ droppedVideoFrames: 5, totalVideoFrames: 100 });
            expect(history.getFrameHistory('stream-b').r1).toEqual({ droppedVideoFrames: 2, totalVideoFrames: 40 });
        });
    });

    describe('clearForStream', () => {
        it('drops the history and the frame counters of the stream only', () => {
            history.push('stream-a', 'r1', { droppedVideoFrames: 5, totalVideoFrames: 100 });
            history.push('stream-b', 'r1', { droppedVideoFrames: 2, totalVideoFrames: 40 });

            history.clearForStream('stream-a');
            history.push('stream-a', 'r1', { droppedVideoFrames: 6, totalVideoFrames: 110 });

            expect(history.getFrameHistory('stream-a').r1).toEqual({ droppedVideoFrames: 6, totalVideoFrames: 110 });
            expect(history.getFrameHistory('stream-b').r1).toEqual({ droppedVideoFrames: 2, totalVideoFrames: 40 });
        });
    });

    describe('reset', () => {
        it('drops the history of all streams', () => {
            history.push('stream-a', 'r1', { droppedVideoFrames: 5, totalVideoFrames: 100 });

            history.reset();

            expect(history.getFrameHistory('stream-a')).toBeUndefined();
        });
    });
});
