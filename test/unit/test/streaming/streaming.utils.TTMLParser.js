import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import TTMLParser from '../../../../src/streaming/utils/TTMLParser.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import ConformanceViolationConstants from '../../../../src/streaming/constants/ConformanceViolationConstants.js';
import FileLoader from '../../helpers/FileLoader.js';

const SMPTE_TT_2010 = 'http://www.smpte-ra.org/schemas/2052-1/2010/smpte-tt';
const SMPTE_TT_2013 = 'http://www.smpte-ra.org/schemas/2052-1/2013/smpte-tt';

// A TTML document with one paragraph per entry of paragraphs and the given metadata in the head
function createTtml({ paragraphs = [{ begin: '00:00:00', end: '00:00:02', text: 'Hello' }], metadata = '' } = {}) {
    const body = paragraphs
        .map(({ begin, end, text }) => `<p begin="${begin}"${end ? ` end="${end}"` : ''}>${text}</p>`)
        .join('');
    return '<?xml version="1.0" encoding="utf-8"?>' +
        '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ' +
        'xmlns:smpte2010="' + SMPTE_TT_2010 + '" xmlns:smpte2013="' + SMPTE_TT_2013 + '" ' +
        'xmlns:other="urn:example:other" ttp:timeBase="media">' +
        `<head><metadata>${metadata}</metadata></head>` +
        `<body><div>${body}</div></body></tt>`;
}

describe('TTMLParser', () => {
    let context;
    let eventBus;

    function createUnderTest() {
        return TTMLParser(context).getInstance();
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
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

        it('returns html captions with a unique cue id, the ISD and the given images', () => {
            const ttml = createTtml({
                paragraphs: [
                    { begin: '00:00:00', end: '00:00:02', text: 'One' },
                    { begin: '00:00:02', end: '00:00:04', text: 'Two' }
                ]
            });
            const images = ['image data'];
            const ttmlParser = createUnderTest();

            const captions = ttmlParser.parse(ttml, 0, 0, 4, images);

            expect(captions).toHaveLength(2);
            captions.forEach(caption => {
                expect(caption.type).toBe('html');
                expect(caption.cueID).toMatch(/^cue_TTML_\d+$/);
                expect(caption.isd.contents.length).toBeGreaterThan(0);
                expect(caption.images).toBe(images);
                expect(caption.embeddedImages).toEqual({});
            });
            expect(captions[0].cueID).not.toBe(captions[1].cueID);
        });

        it('adds the offset time to the cue times but not to the end time of the segment', () => {
            const ttml = createTtml({
                paragraphs: [
                    { begin: '00:00:01', end: '00:00:02', text: 'One' },
                    { begin: '00:00:03', text: 'Open end' }
                ]
            });
            const ttmlParser = createUnderTest();

            const captions = ttmlParser.parse(ttml, 10, 10, 20, []);

            expect(captions.map(({ start, end }) => [start, end])).toEqual([[11, 12], [13, 20]]);
        });

        it('skips intervals without content', () => {
            const ttml = createTtml({
                paragraphs: [
                    { begin: '00:00:01', end: '00:00:02', text: 'One' },
                    { begin: '00:00:05', end: '00:00:06', text: 'Two' }
                ]
            });
            const ttmlParser = createUnderTest();

            const captions = ttmlParser.parse(ttml, 0, 0, 10, []);

            expect(captions.map(({ start, end }) => [start, end])).toEqual([[1, 2], [5, 6]]);
        });

        it('skips the last cue when the end of the segment is not after its start', () => {
            const ttml = createTtml({ paragraphs: [{ begin: '00:00:04', text: 'Open end' }] });
            const ttmlParser = createUnderTest();

            const captions = ttmlParser.parse(ttml, 0, 0, 4, []);

            expect(captions).toEqual([]);
        });

        it('triggers TTML_TO_PARSE before parsing and uses the data a listener puts into the event', () => {
            const replacement = createTtml({ paragraphs: [{ begin: '00:00:07', end: '00:00:08', text: 'Replaced' }] });
            const onToParse = vi.fn(e => {
                e.data = replacement;
            });
            eventBus.on(Events.TTML_TO_PARSE, onToParse);
            const original = createTtml();
            const ttmlParser = createUnderTest();

            const captions = ttmlParser.parse(original, 0, 0, 10, []);

            expect(onToParse).toHaveBeenCalledOnce();
            expect(captions.map(({ start, end }) => [start, end])).toEqual([[7, 8]]);
        });

        it('triggers TTML_PARSED with the parsed string and document', () => {
            const onParsed = vi.fn();
            eventBus.on(Events.TTML_PARSED, onParsed);
            const ttml = createTtml();
            const ttmlParser = createUnderTest();

            ttmlParser.parse(ttml, 0, 0, 10, []);

            expect(onParsed).toHaveBeenCalledOnce();
            const { ttmlString, ttmlDoc } = onParsed.mock.calls[0][0];
            expect(ttmlString).toBe(ttml);
            expect(ttmlDoc.getMediaTimeEvents()).toEqual([0, 2]);
        });

        it('throws when the data is not well-formed XML', () => {
            const ttmlParser = createUnderTest();

            expect(() => ttmlParser.parse(createTtml().replace('</div>', '</p></div>'), 0, 0, 10, []))
                .toThrow('Unmatched closing tag');
        });

        it('returns the captions when the document has errors that imsc can recover from', () => {
            // A reference to a style that does not exist is an error for imsc. imsc reports it through
            // errorHandler.error(), but TTMLParser passes a function instead of an ErrorHandler object.
            // Current behaviour, not the intended one (#5265): the error callbacks of TTMLParser never run, so
            // recoverable TTML errors are neither logged nor thrown
            const ttml = createTtml().replace('<p ', '<p style="missingStyle" ');
            const ttmlParser = createUnderTest();

            const captions = ttmlParser.parse(ttml, 0, 0, 10, []);

            expect(captions).toHaveLength(1);
        });

        describe('embedded SMPTE-TT images', () => {
            [
                { title: 'the 2010 namespace', prefix: 'smpte2010' },
                { title: 'the 2013 namespace', prefix: 'smpte2013' }
            ].forEach(({ title, prefix }) => {
                it(`returns the trimmed data of a PNG image in ${title} as embedded image`, () => {
                    const ttml = createTtml({
                        metadata: `<${prefix}:image imageType="PNG" encoding="Base64" xml:id="img1">\n  iVBORw0KGgo=\n</${prefix}:image>`
                    });
                    const ttmlParser = createUnderTest();

                    const captions = ttmlParser.parse(ttml, 0, 0, 10, []);

                    expect(captions[0].embeddedImages).toEqual({ img1: 'iVBORw0KGgo=' });
                });
            });

            it('returns the data of all PNG images by their id', () => {
                const ttml = createTtml({
                    metadata: '<smpte2013:image imageType="PNG" xml:id="a">AAAA</smpte2013:image>' +
                        '<smpte2013:image imageType="PNG" xml:id="b">BBBB</smpte2013:image>'
                });
                const ttmlParser = createUnderTest();

                const captions = ttmlParser.parse(ttml, 0, 0, 10, []);

                expect(captions[0].embeddedImages).toEqual({ a: 'AAAA', b: 'BBBB' });
            });

            [
                { title: 'the image type is not PNG', attributes: 'imageType="JPEG" xml:id="img1"' },
                { title: 'the image has no image type', attributes: 'xml:id="img1"' }
            ].forEach(({ title, attributes }) => {
                it(`discards the image when ${title}`, () => {
                    const ttml = createTtml({ metadata: `<smpte2013:image ${attributes}>AAAA</smpte2013:image>` });
                    const ttmlParser = createUnderTest();

                    const captions = ttmlParser.parse(ttml, 0, 0, 10, []);

                    expect(captions[0].embeddedImages).toEqual({});
                });
            });

            it('ignores the metadata text before an image', () => {
                const ttml = createTtml({
                    metadata: 'note<smpte2013:image imageType="PNG" xml:id="img1">AAAA</smpte2013:image>'
                });
                const ttmlParser = createUnderTest();

                const captions = ttmlParser.parse(ttml, 0, 0, 10, []);

                expect(captions[0].embeddedImages).toEqual({ img1: 'AAAA' });
            });

            it('ignores the text of metadata elements that are not SMPTE-TT images', () => {
                const ttml = createTtml({ metadata: '<other:image imageType="PNG" xml:id="img1">AAAA</other:image>' });
                const ttmlParser = createUnderTest();

                const captions = ttmlParser.parse(ttml, 0, 0, 10, []);

                expect(captions[0].embeddedImages).toEqual({});
            });

            it('accepts the non-compliant imagetype attribute and triggers a conformance violation', () => {
                const onViolation = vi.fn();
                eventBus.on(MediaPlayerEvents.CONFORMANCE_VIOLATION, onViolation);
                const ttml = createTtml({ metadata: '<smpte2013:image imagetype="PNG" xml:id="img1">AAAA</smpte2013:image>' });
                const ttmlParser = createUnderTest();

                const captions = ttmlParser.parse(ttml, 0, 0, 10, []);

                expect(captions[0].embeddedImages).toEqual({ img1: 'AAAA' });
                expect(onViolation).toHaveBeenCalledOnce();
                expect(onViolation).toHaveBeenCalledWith(expect.objectContaining({
                    level: ConformanceViolationConstants.LEVELS.ERROR,
                    event: ConformanceViolationConstants.EVENTS.NON_COMPLIANT_SMPTE_IMAGE_ATTRIBUTE
                }));
            });

            it('triggers no conformance violation when the imageType attribute is spelled correctly', () => {
                const onViolation = vi.fn();
                eventBus.on(MediaPlayerEvents.CONFORMANCE_VIOLATION, onViolation);
                const ttml = createTtml({ metadata: '<smpte2013:image imageType="PNG" xml:id="img1">AAAA</smpte2013:image>' });
                const ttmlParser = createUnderTest();

                ttmlParser.parse(ttml, 0, 0, 10, []);

                expect(onViolation).not.toHaveBeenCalled();
            });
        });
    });
});
