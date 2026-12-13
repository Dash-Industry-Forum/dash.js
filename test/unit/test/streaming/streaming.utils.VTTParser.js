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

        it('parses cue times without hours', () => {
            const vttParser = createUnderTest();

            const cues = vttParser.parse('WEBVTT\n\n01:02.500 --> 01:04.000\ntext\n');

            expect(cues).toEqual([{ start: 62.5, end: 64, data: 'text', styles: {} }]);
        });

        it('accepts the Windows and old Mac line endings', () => {
            const vttParser = createUnderTest();

            const cues = vttParser.parse('WEBVTT\r\n\r\n00:00:01.000 --> 00:00:02.000\r\nline one\rline two\r\n');

            expect(cues).toEqual([{ start: 1, end: 2, data: 'line one\nline two', styles: {} }]);
        });

        [
            {
                title: 'the start time is not a number',
                vtt: 'aa:bb.000 --> 00:00:02.000\ntext\n'
            },
            {
                title: 'the end time is not after the start time',
                vtt: '00:00:02.000 --> 00:00:02.000\ntext\n'
            },
            {
                title: 'the cue has no text',
                vtt: '00:00:01.000 --> 00:00:02.000\n\n'
            },
            {
                title: 'the single text line of the cue is a cue timing line',
                vtt: '00:00:01.000 --> 00:00:02.000\n00:00:03.000 --> 00:00:04.000\n\n'
            }
        ].forEach(({ title, vtt }) => {
            it(`skips the cue when ${title}`, () => {
                const vttParser = createUnderTest();

                const cues = vttParser.parse(`WEBVTT\n\n${vtt}`);

                expect(cues).toEqual([]);
            });
        });

        it('skips a cue that starts before the previous cue', () => {
            const vttParser = createUnderTest();

            const cues = vttParser.parse('WEBVTT\n\n00:00:05.000 --> 00:00:06.000\nfirst\n\n' +
                '00:00:01.000 --> 00:00:02.000\nearlier\n\n00:00:07.000 --> 00:00:08.000\nlater\n');

            expect(cues.map(cue => cue.data)).toEqual(['first', 'later']);
        });

        it('skips a multi-line cue whose text contains a cue timing line but keeps the following cue', () => {
            const vttParser = createUnderTest();

            const cues = vttParser.parse('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nline one\n' +
                '00:00:03.000 --> 00:00:04.000\nline two\n');

            expect(cues).toEqual([{ start: 3, end: 4, data: 'line two', styles: {} }]);
        });
    });

    describe('getCaptionStyles', () => {
        [
            { settings: ['align:start'], styles: { align: 'start' } },
            { settings: ['A:end'], styles: { align: 'end' } },
            { settings: ['line:auto'], styles: { line: 'auto' } },
            { settings: ['L:20%'], styles: { line: 20, snapToLines: false } },
            { settings: ['line:3,end'], styles: { line: 3, lineAlign: 'end' } },
            { settings: ['P:30%,line-left'], styles: { position: 30, positionAlign: 'line-left' } },
            { settings: ['position:40%'], styles: { position: 40 } },
            { settings: ['size:50%'], styles: { size: 50 } },
            { settings: ['S:25%'], styles: { size: 25 } },
            { settings: ['vertical:rl'], styles: {} },
            { settings: ['noSeparator'], styles: {} },
            { settings: ['size:80%', 'align:right'], styles: { size: 80, align: 'right' } }
        ].forEach(({ settings, styles }) => {
            it(`returns ${JSON.stringify(styles)} for ${settings.join(' ')}`, () => {
                const vttParser = createUnderTest();

                const result = vttParser.getCaptionStyles(settings);

                expect(result).toEqual(styles);
            });
        });
    });
});
