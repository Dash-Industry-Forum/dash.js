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
            }),
            flush: vi.fn()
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
        it('does not create a vtt.js parser or string decoder before parse is called', () => {
            const { WebVTT } = installFakeWebVtt();

            createUnderTest();

            expect(WebVTT.Parser).not.toHaveBeenCalled();
            expect(WebVTT.StringDecoder).not.toHaveBeenCalled();
        });

        [
            { name: 'window.WebVTT is not defined', install: () => {} },
            { name: 'window.WebVTT has no Parser', install: () => { window.WebVTT = { StringDecoder: vi.fn() }; } }
        ].forEach(({ name, install }) => {
            it(`makes parse throw a TypeError when ${name}`, () => {
                install();
                const parser = createUnderTest();

                expect(() => parser.parse('WEBVTT')).toThrow(TypeError);
            });
        });

        it('works when vtt.js is loaded only after the instance was created', () => {
            const parser = createUnderTest();
            installFakeWebVtt([createCue()]);

            const cues = parser.parse('WEBVTT');

            expect(cues).toHaveLength(1);
        });
    });

    describe('parse', () => {
        it('creates a new vtt.js parser on the window with the vttjs namespace and a string decoder on each call and flushes it', () => {
            const { WebVTT, vttParser, decoder } = installFakeWebVtt();
            const parser = createUnderTest();

            parser.parse('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n');
            parser.parse('WEBVTT\n\n00:00:03.000 --> 00:00:04.000\nWorld\n');

            expect(WebVTT.Parser).toHaveBeenCalledTimes(2);
            expect(WebVTT.Parser).toHaveBeenCalledWith(window, window.vttjs, decoder);
            expect(vttParser.flush).toHaveBeenCalledTimes(2);
        });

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

        it('returns all cues of a file that does not end with an empty line', () => {
            const parser = createUnderTest();

            const cues = parser.parse('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nfirst\n\n00:00:03.000 --> 00:00:04.000\nsecond\n');

            expect(cues.map((cue) => cue.data)).toEqual(['first', 'second']);
        });

        it('does not leak cues from the previous file into the next file', () => {
            const parser = createUnderTest();
            parser.parse('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nfirst\n\n00:00:03.000 --> 00:00:04.000\nsecond\n');

            const cues = parser.parse('WEBVTT\n\n00:00:05.000 --> 00:00:06.000\nthird\n\n');

            expect(cues.map((cue) => [cue.start, cue.end, cue.data])).toEqual([
                [5, 6, 'third']
            ]);
        });

        it('parses all cues of a file after a previous file ended with an empty line', () => {
            const parser = createUnderTest();
            parser.parse('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nfirst\n\n');

            const cues = parser.parse('WEBVTT\n\n00:00:03.000 --> 00:00:04.000\nsecond\n\n00:00:05.000 --> 00:00:06.000\nthird\n\n');

            expect(cues.map((cue) => cue.data)).toEqual(['second', 'third']);
        });
    });
});
