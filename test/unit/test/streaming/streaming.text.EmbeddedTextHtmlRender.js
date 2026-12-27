import { describe, it, beforeEach, expect } from 'vite-plus/test';
import { CaptionScreen, PenState } from '@svta/cml-608';
import EmbeddedTextHtmlRender from '../../../../src/streaming/text/EmbeddedTextHtmlRender.js';

// CTA-608 grid: 32 columns and 15 rows, the render positions regions in percent of that grid
const COLUMN_PERCENT = 3.125;
const ROW_PERCENT = 6.66;

describe('EmbeddedTextHtmlRender', () => {
    const START = 10;
    const END = 12.5;
    const videoElement = { videoHeight: 450 };
    let context;

    function createUnderTest() {
        return EmbeddedTextHtmlRender(context).getInstance();
    }

    function createScreen(lines) {
        const screen = new CaptionScreen();
        lines.forEach(({ row, column = 0, text, styles = {} }) => {
            const penState = new PenState();
            penState.setStyles(styles);
            for (let i = 0; i < text.length; i++) {
                screen.rows[row].chars[column + i].setChar(text[i], penState);
            }
        });
        return screen;
    }

    function render(lines) {
        return createUnderTest().createHTMLCaptionsFromScreen(videoElement, START, END, createScreen(lines));
    }

    function getWrapper(caption) {
        return caption.cueHTMLElement.querySelector('.cueUniWrapper');
    }

    function getSpans(caption) {
        return Array.from(caption.cueHTMLElement.querySelectorAll('span'));
    }

    function getSpanTexts(caption) {
        return getSpans(caption).map((span) => span.textContent);
    }

    function getRegion(caption) {
        const style = caption.cueHTMLElement.style;
        return {
            left: parseFloat(style.left),
            top: parseFloat(style.top),
            width: parseFloat(style.width),
            height: parseFloat(style.height)
        };
    }

    beforeEach(() => {
        context = {};
    });

    describe('createHTMLCaptionsFromScreen', () => {
        describe('captions', () => {
            it('returns no captions when the screen is empty', () => {
                const captions = render([]);

                expect(captions).toEqual([]);
            });

            it('returns one html caption with the cue timing and the 608 cell resolution when one row has text', () => {
                const captions = render([{ row: 14, text: 'Hello' }]);

                expect(captions).toHaveLength(1);
                expect(captions[0]).toEqual({
                    type: 'html',
                    start: START,
                    end: END,
                    cueHTMLElement: expect.any(HTMLDivElement),
                    cueID: 'sub_cea608_0',
                    cellResolution: [32, 15],
                    isFromCEA608: true,
                    fontSize: { bodyStyle: ['%', 90], style_cea608_white_black: ['%', 90] },
                    lineHeight: {},
                    linePadding: {}
                });
            });

            it('gives the caption element the cue id', () => {
                const captions = render([{ row: 1, text: 'Hello' }]);

                expect(captions[0].cueHTMLElement.id).toBe('sub_cea608_0');
            });

            it('continues the cue id counter over the regions of all screens of the instance', () => {
                const embeddedTextHtmlRender = createUnderTest();
                const twoRegions = createScreen([{ row: 1, text: 'One' }, { row: 5, text: 'Two' }]);
                const oneRegion = createScreen([{ row: 8, text: 'Three' }]);

                const first = embeddedTextHtmlRender.createHTMLCaptionsFromScreen(videoElement, START, END, twoRegions);
                const second = embeddedTextHtmlRender.createHTMLCaptionsFromScreen(videoElement, START, END, oneRegion);

                expect(first.map((caption) => caption.cueID)).toEqual(['sub_cea608_0', 'sub_cea608_1']);
                expect(second.map((caption) => caption.cueID)).toEqual(['sub_cea608_2']);
            });

            it('lists the font size of every pen style of the screen in each caption', () => {
                const captions = render([
                    { row: 1, text: 'One', styles: { foreground: 'red' } },
                    { row: 5, text: 'Two', styles: { italics: true } }
                ]);

                // The default pen of the empty cells after the text counts as a style of the screen as well
                const expectedFontSize = {
                    bodyStyle: ['%', 90],
                    style_cea608_red_black: ['%', 90],
                    style_cea608_white_black: ['%', 90],
                    style_cea608_white_black_italics: ['%', 90]
                };
                expect(captions[0].fontSize).toEqual(expectedFontSize);
                expect(captions[1].fontSize).toEqual(expectedFontSize);
            });
        });

        describe('regions', () => {
            it('returns one caption per block of rows when empty rows separate them', () => {
                const captions = render([
                    { row: 1, text: 'One' },
                    { row: 2, text: 'Two' },
                    { row: 6, text: 'Three' }
                ]);

                expect(captions).toHaveLength(2);
                expect(getSpanTexts(captions[0])).toEqual(['One', 'Two']);
                expect(getSpanTexts(captions[1])).toEqual(['Three']);
            });

            it('starts a new caption when the indentation changes between two rows with text', () => {
                const captions = render([
                    { row: 3, column: 2, text: 'One' },
                    { row: 4, column: 6, text: 'Two' }
                ]);

                expect(captions).toHaveLength(2);
                expect(getSpanTexts(captions[0])).toEqual(['One']);
                expect(getRegion(captions[0]).left).toBeCloseTo(2 * COLUMN_PERCENT);
                expect(getSpanTexts(captions[1])).toEqual(['Two']);
                expect(getRegion(captions[1]).left).toBeCloseTo(6 * COLUMN_PERCENT);
                expect(getRegion(captions[1]).top).toBeCloseTo(4 * ROW_PERCENT);
            });

            it('keeps rows with the same indentation in one caption', () => {
                const captions = render([
                    { row: 3, column: 4, text: 'One' },
                    { row: 4, column: 4, text: 'Two' }
                ]);

                expect(captions).toHaveLength(1);
                expect(getSpanTexts(captions[0])).toEqual(['One', 'Two']);
            });

            it('places the caption at the indentation column and the first row of its region', () => {
                const captions = render([{ row: 7, column: 8, text: 'Hello' }]);

                const region = getRegion(captions[0]);
                expect(region.left).toBeCloseTo(8 * COLUMN_PERCENT);
                expect(region.top).toBeCloseTo(7 * ROW_PERCENT);
                expect(region.width).toBeCloseTo(100 - 8 * COLUMN_PERCENT);
            });

            it('measures the indentation in leading spaces when the text starts at column 0', () => {
                const captions = render([{ row: 7, text: '   Hello' }]);

                expect(getRegion(captions[0]).left).toBeCloseTo(3 * COLUMN_PERCENT);
            });

            [
                { rows: [3], heightInRows: 1 },
                { rows: [3, 4], heightInRows: 1 },
                { rows: [3, 4, 5], heightInRows: 2 },
                // The last region of the screen is closed one row further down than a region before an empty row
                { rows: [14], heightInRows: 1 },
                { rows: [13, 14], heightInRows: 2 },
                { rows: [12, 13, 14], heightInRows: 3 }
            ].forEach(({ rows, heightInRows }) => {
                it(`gives the caption a height of ${heightInRows} row(s) when it covers the rows ${rows.join(', ')}`, () => {
                    const captions = render(rows.map((row) => ({ row, text: 'Hello' })));

                    expect(getRegion(captions[0]).height).toBeCloseTo(heightInRows * ROW_PERCENT);
                });
            });

            it('lays out the caption element as an absolutely positioned flex box', () => {
                const captions = render([{ row: 1, text: 'Hello' }]);

                const style = captions[0].cueHTMLElement.style;
                expect(style.position).toBe('absolute');
                expect(style.display).toBe('flex');
                expect(style.pointerEvents).toBe('none');
                expect(style.alignItems).toBe('flex-start');
                expect(style.overflow).toBe('visible');
            });
        });

        describe('structure', () => {
            it('nests the spans in a cueUniWrapper inside a paragraph body element', () => {
                const captions = render([{ row: 1, text: 'Hello' }]);

                const body = captions[0].cueHTMLElement.firstChild;
                expect(captions[0].cueHTMLElement.children).toHaveLength(1);
                expect(body.className).toBe('paragraph bodyStyle');
                expect(body.children).toHaveLength(1);
                expect(body.firstChild).toBe(getWrapper(captions[0]));
                expect(getWrapper(captions[0]).style.direction).toBe('ltr');
            });

            it('sizes the body font to a fifteenth of the video height', () => {
                const captions = render([{ row: 1, text: 'Hello' }]);

                const body = captions[0].cueHTMLElement.firstChild;
                expect(body.style.fontSize).toBe('30px');
                expect(body.style.whiteSpace).toBe('pre');
                expect(body.style.color).toBe('rgb(255, 255, 255)');
            });

            it('separates the rows of a caption with line breaks', () => {
                const captions = render([
                    { row: 5, text: 'One' },
                    { row: 6, text: 'Two' },
                    { row: 7, text: 'Three' }
                ]);

                const nodes = Array.from(getWrapper(captions[0]).childNodes).map((node) => node.nodeName === 'BR' ? node.className : node.textContent);
                expect(nodes).toEqual(['One', 'lineBreak', 'Two', 'lineBreak', 'Three']);
            });

            it('adds no line break between spans of the same row', () => {
                const captions = render([
                    { row: 5, text: 'Hello ' },
                    { row: 5, column: 6, text: 'world', styles: { foreground: 'red' } }
                ]);

                expect(getWrapper(captions[0]).querySelectorAll('br')).toHaveLength(0);
                expect(getSpanTexts(captions[0])).toEqual(['Hello ', 'world']);
            });

            it('returns a caption without spans when a row only holds styled spaces', () => {
                const captions = render([{ row: 5, text: '   ', styles: { background: 'blue' } }]);

                expect(captions).toHaveLength(1);
                expect(getWrapper(captions[0]).childNodes).toHaveLength(0);
            });
        });

        describe('pen styles', () => {
            [
                { styles: {}, className: 'style_cea608_white_black' },
                { styles: { foreground: 'red' }, className: 'style_cea608_red_black' },
                { styles: { background: 'blue' }, className: 'style_cea608_white_blue' },
                { styles: { underline: true }, className: 'style_cea608_white_black_underline' },
                { styles: { italics: true }, className: 'style_cea608_white_black_italics' },
                { styles: { underline: true, italics: true }, className: 'style_cea608_white_black_underline_italics' }
            ].forEach(({ styles, className }) => {
                it(`gives the span the class ${className} when the pen is ${JSON.stringify(styles)}`, () => {
                    const captions = render([{ row: 1, text: 'Hello', styles }]);

                    expect(getSpans(captions[0])[0].className).toBe(`spanPadding ${className} customSpanColor`);
                });
            });

            [
                { color: 'red', rgb: 'rgb(255, 0, 0)' },
                { color: 'green', rgb: 'rgb(0, 255, 0)' },
                { color: 'blue', rgb: 'rgb(0, 0, 255)' },
                { color: 'cyan', rgb: 'rgb(0, 255, 255)' },
                { color: 'magenta', rgb: 'rgb(255, 0, 255)' },
                { color: 'yellow', rgb: 'rgb(255, 255, 0)' },
                { color: 'white', rgb: 'rgb(255, 255, 255)' },
                { color: 'black', rgb: 'rgb(0, 0, 0)' }
            ].forEach(({ color, rgb }) => {
                it(`colors the span text and background ${rgb} when the pen color is ${color}`, () => {
                    const captions = render([{ row: 1, text: 'Hello', styles: { foreground: color, background: color } }]);

                    const span = getSpans(captions[0])[0];
                    expect(span.style.color).toBe(rgb);
                    expect(span.style.backgroundColor).toBe(rgb);
                });
            });

            it('passes a color without an rgb mapping through to the span', () => {
                const captions = render([{ row: 1, text: 'Hello', styles: { background: 'transparent' } }]);

                expect(getSpans(captions[0])[0].style.backgroundColor).toBe('transparent');
            });

            it('falls back to white text on a transparent background when the pen has no colors', () => {
                const captions = render([{ row: 1, text: 'Hello', styles: { foreground: '', background: '' } }]);

                const span = getSpans(captions[0])[0];
                expect(span.style.color).toBe('rgb(255, 255, 255)');
                expect(span.style.backgroundColor).toBe('transparent');
            });

            [
                { styles: {}, fontStyle: 'normal', textDecoration: 'none' },
                { styles: { italics: true }, fontStyle: 'italic', textDecoration: 'none' },
                { styles: { underline: true }, fontStyle: 'normal', textDecoration: 'underline' }
            ].forEach(({ styles, fontStyle, textDecoration }) => {
                it(`sets font-style ${fontStyle} and text-decoration ${textDecoration} when the pen is ${JSON.stringify(styles)}`, () => {
                    const captions = render([{ row: 1, text: 'Hello', styles }]);

                    const span = getSpans(captions[0])[0];
                    expect(span.style.fontStyle).toBe(fontStyle);
                    expect(span.style.textDecorationLine).toBe(textDecoration);
                });
            });

            it('sizes the span font to a fifteenth of the video height in a monospace font', () => {
                const captions = render([{ row: 1, text: 'Hello' }]);

                const span = getSpans(captions[0])[0];
                expect(span.style.fontSize).toBe('30px');
                expect(span.style.fontFamily).toContain('monospace');
                expect(span.style.whiteSpace).toBe('pre');
            });

            it('starts a new span at every pen change within a row', () => {
                const captions = render([
                    { row: 1, text: 'One ' },
                    { row: 1, column: 4, text: 'two ', styles: { foreground: 'red' } },
                    { row: 1, column: 8, text: 'three', styles: { italics: true } }
                ]);

                const spans = getSpans(captions[0]);
                expect(spans.map((span) => span.textContent)).toEqual(['One ', 'two ', 'three']);
                expect(spans.map((span) => span.classList[1])).toEqual([
                    'style_cea608_white_black',
                    'style_cea608_red_black',
                    'style_cea608_white_black_italics'
                ]);
            });

            it('adds spaces in a pen of their own to the next span instead of a span of their own', () => {
                const captions = render([
                    { row: 1, text: 'A', styles: { foreground: 'red' } },
                    { row: 1, column: 1, text: ' ', styles: { background: 'blue' } },
                    { row: 1, column: 2, text: 'B', styles: { foreground: 'green' } }
                ]);

                const spans = getSpans(captions[0]);
                expect(spans.map((span) => span.textContent)).toEqual(['A', ' B']);
                expect(spans.map((span) => span.classList[1])).toEqual(['style_cea608_red_black', 'style_cea608_green_black']);
                expect(captions[0].fontSize).toHaveProperty('style_cea608_white_blue');
            });
        });

        describe('trimming', () => {
            it('trims both sides of a span that is alone in its caption', () => {
                const captions = render([{ row: 1, column: 2, text: 'Hello  ' }]);

                expect(getSpanTexts(captions[0])).toEqual(['Hello']);
            });

            it('trims only the start of the first span and only the end of the last span of a row', () => {
                const captions = render([
                    { row: 1, column: 2, text: 'Hello ', styles: { foreground: 'red' } },
                    { row: 1, column: 8, text: 'world  ' }
                ]);

                expect(getSpanTexts(captions[0])).toEqual(['Hello ', 'world']);
            });

            it('keeps the spaces of a span between two spans of the same row', () => {
                const captions = render([
                    { row: 1, column: 2, text: 'One', styles: { foreground: 'red' } },
                    { row: 1, column: 5, text: ' two ' },
                    { row: 1, column: 10, text: 'three', styles: { foreground: 'red' } }
                ]);

                expect(getSpanTexts(captions[0])).toEqual(['One', ' two ', 'three']);
            });

            it('trims both sides of the first span of a row when the next span is on another row', () => {
                const captions = render([
                    { row: 1, column: 2, text: 'One ', styles: { foreground: 'red' } },
                    { row: 2, column: 2, text: 'Two ', styles: { foreground: 'red' } },
                    { row: 3, column: 2, text: 'Three ', styles: { foreground: 'red' } }
                ]);

                expect(getSpanTexts(captions[0])).toEqual(['One', 'Two', 'Three']);
            });

            it('trims only the start of the first span of a later row when the next span is on the same row', () => {
                const captions = render([
                    { row: 1, column: 2, text: 'One', styles: { foreground: 'red' } },
                    { row: 2, column: 2, text: 'Two ', styles: { foreground: 'red' } },
                    { row: 2, column: 6, text: 'more', styles: { foreground: 'green' } }
                ]);

                expect(getSpanTexts(captions[0])).toEqual(['One', 'Two ', 'more']);
            });

            it('keeps the trailing row padding of the last span of a row that is not the last row of the caption', () => {
                const captions = render([
                    { row: 1, text: 'Hello', styles: { italics: true } },
                    { row: 1, column: 5, text: ' world' },
                    { row: 2, text: 'again' }
                ]);

                // Current behaviour, not the intended one (#5269): only the last span of the caption is right-trimmed,
                // so the default-pen padding up to the end of the row (100 cells in cml-608) stays in ' world'
                const texts = getSpanTexts(captions[0]);
                expect(texts[0]).toBe('Hello');
                expect(texts[1]).toBe(' world'.padEnd(100 - 5));
                expect(texts[2]).toBe('again');
            });
        });
    });
});
