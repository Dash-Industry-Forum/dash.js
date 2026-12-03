import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
// Sets window.WebVTT and window.vttjs, the same globals the vtt.js script tag sets in an application
import '../../../../contrib/videojs-vtt.js/vtt.js';
import VttCustomRenderingParser from '../../../../src/streaming/utils/VttCustomRenderingParser.js';

const VTT_JS = { WebVTT: window.WebVTT, vttjs: window.vttjs };

describe('VttCustomRenderingParser', () => {
    let context;

    function createUnderTest() {
        return VttCustomRenderingParser(context).getInstance();
    }

    // Stands in for vtt.js: parse() reports the given cues through oncue, like WebVTT.Parser does
    function installFakeWebVtt(cuesToReport = []) {
        const decoder = { decode: vi.fn() };
        const vttParser = {
            parse: vi.fn(function () {
                cuesToReport.forEach((cue) => this.oncue(cue));
                return this;
            })
        };
        const WebVTT = {
            Parser: vi.fn(function () {
                return vttParser;
            }),
            StringDecoder: vi.fn(() => decoder)
        };
        window.WebVTT = WebVTT;
        window.vttjs = { WebVTT };
        return { WebVTT, vttParser, decoder };
    }

    function createCue(overrides = {}) {
        return {
            startTime: 1,
            endTime: 2,
            text: 'Hello',
            align: 'center',
            line: 'auto',
            position: 'auto',
            size: 100,
            ...overrides
        };
    }

    beforeEach(() => {
        context = {};
        delete window.WebVTT;
        delete window.vttjs;
    });

    afterEach(() => {
        window.WebVTT = VTT_JS.WebVTT;
        window.vttjs = VTT_JS.vttjs;
    });

    describe('setup', () => {
        it('creates a vtt.js parser on the window with the vttjs namespace and a string decoder', () => {
            const { WebVTT, decoder } = installFakeWebVtt();

            createUnderTest();

            expect(WebVTT.Parser).toHaveBeenCalledOnce();
            expect(WebVTT.Parser).toHaveBeenCalledWith(window, window.vttjs, decoder);
        });

        it('creates one vtt.js parser per context and reuses it for every parse call', () => {
            const { WebVTT, vttParser } = installFakeWebVtt();
            const parser = createUnderTest();

            parser.parse('WEBVTT');
            createUnderTest().parse('WEBVTT');

            expect(WebVTT.Parser).toHaveBeenCalledOnce();
            expect(vttParser.parse).toHaveBeenCalledTimes(2);
        });

        it('does not throw when creating the vtt.js parser throws', () => {
            const { WebVTT } = installFakeWebVtt();
            WebVTT.Parser.mockImplementation(() => {
                throw new Error('vtt.js failure');
            });

            expect(() => createUnderTest()).not.toThrow();
        });

        it('does not create a string decoder when window.WebVTT has no Parser', () => {
            const StringDecoder = vi.fn();
            window.WebVTT = { StringDecoder };

            createUnderTest();

            expect(StringDecoder).not.toHaveBeenCalled();
        });

        [
            { name: 'window.WebVTT is not defined', install: () => {} },
            { name: 'window.WebVTT has no Parser', install: () => { window.WebVTT = { StringDecoder: vi.fn() }; } },
            {
                name: 'creating the vtt.js parser throws',
                install: () => {
                    installFakeWebVtt().WebVTT.Parser.mockImplementation(() => {
                        throw new Error('vtt.js failure');
                    });
                }
            }
        ].forEach(({ name, install }) => {
            it(`makes parse throw a TypeError when ${name}`, () => {
                install();
                const parser = createUnderTest();

                expect(() => parser.parse('WEBVTT')).toThrow(TypeError);
            });
        });

        it('makes parse throw a TypeError when vtt.js is loaded only after the instance was created', () => {
            const parser = createUnderTest();
            installFakeWebVtt();

            expect(() => parser.parse('WEBVTT')).toThrow(TypeError);
        });
    });

    describe('parse', () => {
        it('passes the data to the vtt.js parser', () => {
            const { vttParser } = installFakeWebVtt();
            const parser = createUnderTest();

            parser.parse('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n');

            expect(vttParser.parse).toHaveBeenCalledWith('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n');
        });

        it('returns no cues when vtt.js reports none', () => {
            installFakeWebVtt([]);
            const parser = createUnderTest();

            const cues = parser.parse('WEBVTT\n');

            expect(cues).toEqual([]);
        });

        it('copies the vtt.js cue timing, text and settings into the dash.js cue fields', () => {
            const cue = createCue({ startTime: 3, endTime: 4.5, text: 'Hello\nworld', align: 'left', line: 10, position: 20, size: 50 });
            installFakeWebVtt([cue]);
            const parser = createUnderTest();

            const cues = parser.parse('WEBVTT');

            expect(cues).toHaveLength(1);
            expect(cues[0]).toEqual(expect.objectContaining({
                start: 3,
                end: 4.5,
                data: 'Hello\nworld',
                styles: { align: 'left', line: 10, position: 20, size: 50 }
            }));
        });

        it('returns the vtt.js cue objects themselves, so the cues keep their vtt.js fields', () => {
            const cue = createCue();
            installFakeWebVtt([cue]);
            const parser = createUnderTest();

            const cues = parser.parse('WEBVTT');

            expect(cues[0]).toBe(cue);
            expect(cues[0].startTime).toBe(1);
        });

        it('returns the cues in the order vtt.js reports them', () => {
            installFakeWebVtt([createCue({ text: 'first' }), createCue({ text: 'second' }), createCue({ text: 'third' })]);
            const parser = createUnderTest();

            const cues = parser.parse('WEBVTT');

            expect(cues.map((cue) => cue.data)).toEqual(['first', 'second', 'third']);
        });

        it('returns a new array for every call', () => {
            installFakeWebVtt([createCue()]);
            const parser = createUnderTest();

            const first = parser.parse('WEBVTT');
            const second = parser.parse('WEBVTT');

            expect(first).not.toBe(second);
            expect(first).toHaveLength(1);
            expect(second).toHaveLength(1);
        });
    });

    describe('with vtt.js', () => {
        beforeEach(() => {
            window.WebVTT = VTT_JS.WebVTT;
            window.vttjs = VTT_JS.vttjs;
        });

        it('returns the cues of a file with their timing, text and settings', () => {
            const parser = createUnderTest();

            const cues = parser.parse('WEBVTT\n\n00:00:01.000 --> 00:00:02.500 align:start line:10% position:20% size:50%\nHello\nworld\n\n');

            expect(cues).toHaveLength(1);
            expect(cues[0]).toEqual(expect.objectContaining({
                start: 1,
                end: 2.5,
                data: 'Hello\nworld',
                styles: { align: 'start', line: 10, position: 20, size: 50 }
            }));
        });

        it('withholds the last cue of a file that does not end with an empty line', () => {
            const parser = createUnderTest();

            const cues = parser.parse('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nfirst\n\n00:00:03.000 --> 00:00:04.000\nsecond\n');

            // Current behaviour, see SUSPECTED BUG: parse() never calls vtt.js flush(), so the last cue stays pending
            expect(cues.map((cue) => cue.data)).toEqual(['first']);
        });

        it('returns the pending cue of the previous file with the next file and adds the next WEBVTT line to its text', () => {
            const parser = createUnderTest();
            parser.parse('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nfirst\n\n00:00:03.000 --> 00:00:04.000\nsecond\n');

            const cues = parser.parse('WEBVTT\n\n00:00:05.000 --> 00:00:06.000\nthird\n\n');

            // Current behaviour, see SUSPECTED BUG: the one vtt.js parser of the context keeps its state between files
            expect(cues.map((cue) => [cue.start, cue.end, cue.data])).toEqual([
                [3, 4, 'second\nWEBVTT'],
                [5, 6, 'third']
            ]);
        });

        it('drops the first cue of a file when the previous file ended with an empty line', () => {
            const parser = createUnderTest();
            parser.parse('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nfirst\n\n');

            const cues = parser.parse('WEBVTT\n\n00:00:03.000 --> 00:00:04.000\nsecond\n\n00:00:05.000 --> 00:00:06.000\nthird\n\n');

            // Current behaviour, see SUSPECTED BUG: vtt.js reads the second WEBVTT line as a cue identifier and
            // discards the first cue as malformed
            expect(cues.map((cue) => cue.data)).toEqual(['third']);
        });
    });
});
