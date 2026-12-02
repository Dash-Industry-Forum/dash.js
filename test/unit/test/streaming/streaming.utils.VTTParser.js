import { describe, it, beforeEach, expect } from 'vite-plus/test';
import VTTParser from '../../../../src/streaming/utils/VTTParser.js';
import FileLoader from '../../helpers/FileLoader.js';

describe('VTTParser', () => {
    let context;

    function createUnderTest() {
        return VTTParser(context).getInstance();
    }

    beforeEach(() => {
        context = {};
    });

    describe('parse', () => {
        it('returns an empty array when no data is given', () => {
            const vttParser = createUnderTest();

            const vttSubtitlesArray = vttParser.parse();

            expect(vttSubtitlesArray).toEqual([]);
        });

        it('returns 8 cues when the data is vttSample', async () => {
            const vttFile = await FileLoader.loadTextFile('/data/subtitles/vttSample.vtt');
            const vttParser = createUnderTest();

            const vttSubtitlesArray = vttParser.parse(vttFile);

            expect(vttSubtitlesArray).toBeInstanceOf(Array);
            expect(vttSubtitlesArray).toHaveLength(8);
        });

        it('parses the cue settings into the cue styles', () => {
            const vttParser = createUnderTest();
            const vttString = `WEBVTT

00:00:01.000 --> 00:00:03.000 line:10%,start position:20%,line-left align:center
cuebox on top left
with centered text

00:00:04.000 --> 00:00:06.000 line:90%,end position:80%,line-right align:left
cuebox on bottom right
with left aligned text

00:00:07.000 --> 00:00:09.000 line:50%,center position:50%,center align:center
cuebox on center
with centered text

00:00:10.000 --> 00:00:12.000 line:5 position:50%
numeric line value

00:00:13.000 --> 00:00:15.000 line:-5 position:10%
negative line value
`;

            const vttSubtitlesArray = vttParser.parse(vttString);

            expect(vttSubtitlesArray).toEqual([
                {
                    start: 1,
                    end: 3,
                    data: 'cuebox on top left\nwith centered text',
                    styles: {
                        line: 10,
                        lineAlign: 'start',
                        snapToLines: false,
                        position: 20,
                        positionAlign: 'line-left',
                        align: 'center'
                    }
                },
                {
                    start: 4,
                    end: 6,
                    data: 'cuebox on bottom right\nwith left aligned text',
                    styles: {
                        line: 90,
                        snapToLines: false,
                        lineAlign: 'end',
                        position: 80,
                        positionAlign: 'line-right',
                        align: 'left'
                    }
                },
                {
                    start: 7,
                    end: 9,
                    data: 'cuebox on center\nwith centered text',
                    styles: {
                        line: 50,
                        snapToLines: false,
                        lineAlign: 'center',
                        position: 50,
                        positionAlign: 'center',
                        align: 'center'
                    }
                },
                {
                    start: 10,
                    end: 12,
                    data: 'numeric line value',
                    styles: {
                        line: 5,
                        position: 50
                    }
                },
                {
                    start: 13,
                    end: 15,
                    data: 'negative line value',
                    styles: {
                        line: -5,
                        position: 10
                    }
                }
            ]);
        });
    });
});
