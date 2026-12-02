import { describe, it, beforeEach, expect } from 'vite-plus/test';
import TTMLParser from '../../../../src/streaming/utils/TTMLParser.js';
import FileLoader from '../../helpers/FileLoader.js';

describe('TTMLParser', () => {
    let context;

    function createUnderTest() {
        return TTMLParser(context).getInstance();
    }

    beforeEach(() => {
        context = {};
    });

    describe('parse', () => {
        it('throws when no data is given', () => {
            const ttmlParser = createUnderTest();

            expect(() => ttmlParser.parse()).toThrow('no ttml data to parse');
        });

        // An amount of the following will come under the testing for IMSCjs
        it('returns the captions with their start and end times', async () => {
            const ttmlFile = await FileLoader.loadTextFile('/data/subtitles/ttmlSample.ttml');
            const ttmlParser = createUnderTest();

            const captionsArray = ttmlParser.parse(ttmlFile, 0, 0, 10, []);

            expect(captionsArray).toHaveLength(2);
            expect(captionsArray[0].start).toBe(0);
            expect(captionsArray[0].end).toBe(5);
        });

        it('uses endTimeSegment as the end time of the last cue when the cue has no end time', async () => {
            const ttmlLastCueFile = await FileLoader.loadTextFile('/data/subtitles/ttmlLastCue.ttml');
            const endTimeSegment = 10;
            const ttmlParser = createUnderTest();

            const captionsArray = ttmlParser.parse(ttmlLastCueFile, 0, 0, endTimeSegment, []);

            expect(captionsArray).toHaveLength(1);
            expect(captionsArray[0].start).toBe(0);
            expect(captionsArray[0].end).toBe(endTimeSegment);
        });
    });
});
