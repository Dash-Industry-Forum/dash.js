import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import DVBFonts from '../../../../src/streaming/text/DVBFonts.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import EventBus from '../../../../src/core/EventBus.js';

const CODEC = 'application/mp4;codecs="stpp.ttml.etd1|im1t"';
const FONT_DOWNLOAD_SCHEME = 'urn:dvb:dash:fontdownload:2014';

function createFontProperty(dvbFontFamily, dvbMimeType, dvbUrl) {
    return { dvbFontFamily, dvbMimeType, dvbUrl, id: null, schemeIdUri: FONT_DOWNLOAD_SCHEME, value: '1' };
}

const NO_FONTS_TRACKS = [{
    codec: CODEC,
    id: 888,
    index: 5,
    supplementalProperties: [],
    essentialProperties: []
}];
const SUPPLEMENTAL_DOWNLOAD_TRACKS = [{
    codec: CODEC,
    id: 888,
    index: 5,
    supplementalProperties: [
        createFontProperty('UnitTestFont', 'application/font-sfnt', 'https://notARealUrl/fonts/unitTestFont.otf')
    ],
    essentialProperties: []
}];
const ESSENTIAL_DOWNLOAD_TRACKS = [{
    codec: CODEC,
    id: 887,
    index: 10,
    supplementalProperties: [],
    essentialProperties: [
        createFontProperty('UnitTestFont2', 'application/font-woff', 'https://notARealUrl/fonts/unitTestFont2.woff')
    ]
}];
const BOTH_DOWNLOAD_TRACKS = [{
    codec: CODEC,
    id: 888,
    index: 5,
    supplementalProperties: [
        createFontProperty('UnitTestFont', 'application/font-woff', 'https://notARealUrl/fonts/unitTestFont.woff')
    ],
    essentialProperties: [
        createFontProperty('UnitTestFont2', 'application/font-woff', 'https://notARealUrl/fonts/unitTestFont2.woff')
    ]
}];
const COMBINED_TRACKS = SUPPLEMENTAL_DOWNLOAD_TRACKS.concat(ESSENTIAL_DOWNLOAD_TRACKS);

function createTrack(id, supplementalProperties, essentialProperties = []) {
    return { codec: CODEC, id, index: 1, supplementalProperties, essentialProperties };
}

describe('DVBFonts', () => {
    let context;
    let dvbFonts;

    function createUnderTest(overrides = {}) {
        dvbFonts = DVBFonts(context).create({
            // resolve() without a manifest BaseURL returns nothing, so the adapter is not queried
            baseURLController: { resolve: vi.fn() },
            adapter: { getVoRepresentations: vi.fn() },
            ...overrides
        });
        return dvbFonts;
    }

    beforeEach(() => {
        context = {};
        dvbFonts = null;
        // The font URLs are not real; keep FontFace from starting network requests
        vi.spyOn(FontFace.prototype, 'load').mockReturnValue(new Promise(() => {}));
    });

    afterEach(() => {
        // Removes the added FontFace objects from document.fonts
        dvbFonts?.reset();
    });

    describe('addFontsFromTracks', () => {
        [
            { title: 'there are no tracks', tracks: null },
            { title: 'the tracks have no font download descriptors', tracks: NO_FONTS_TRACKS }
        ].forEach(({ title, tracks }) => {
            it(`adds no fonts when ${title}`, () => {
                const fonts = createUnderTest();

                fonts.addFontsFromTracks(tracks, 'id');

                const currentFonts = fonts.getFonts();
                expect(currentFonts).toBeInstanceOf(Array);
                expect(currentFonts).toHaveLength(0);
            });
        });

        it('adds an unloaded font from a supplemental property descriptor', () => {
            const fonts = createUnderTest();

            fonts.addFontsFromTracks(SUPPLEMENTAL_DOWNLOAD_TRACKS, 'id');

            const currentFonts = fonts.getFonts();
            expect(currentFonts).toBeInstanceOf(Array);
            expect(currentFonts).toHaveLength(1);
            expect(currentFonts[0].trackId).toBe(888);
            expect(currentFonts[0].status).toBe('unloaded');
        });

        it('adds a font from an essential property descriptor', () => {
            const fonts = createUnderTest();

            fonts.addFontsFromTracks(ESSENTIAL_DOWNLOAD_TRACKS, 'id');

            const currentFonts = fonts.getFonts();
            expect(currentFonts).toBeInstanceOf(Array);
            expect(currentFonts).toHaveLength(1);
            expect(currentFonts[0].trackId).toBe(887);
        });

        it('adds only the font of the essential property descriptor when a track has both kinds', () => {
            const fonts = createUnderTest();

            fonts.addFontsFromTracks(BOTH_DOWNLOAD_TRACKS, 'id');

            const currentFonts = fonts.getFonts();
            expect(currentFonts).toBeInstanceOf(Array);
            expect(currentFonts).toHaveLength(1);
            expect(currentFonts[0].trackId).toBe(888);
            expect(currentFonts[0].url).toBe('https://notARealUrl/fonts/unitTestFont2.woff');
        });

        it('describes the font with its family, MIME type, stream, kind and an unloaded font face', () => {
            const fonts = createUnderTest();

            fonts.addFontsFromTracks(COMBINED_TRACKS, 'stream1');

            const [supplementalFont, essentialFont] = fonts.getFonts();
            expect(supplementalFont).toEqual(expect.objectContaining({
                fontFamily: 'UnitTestFont',
                mimeType: 'application/font-sfnt',
                streamId: 'stream1',
                trackId: 888,
                isEssential: false,
                status: 'unloaded'
            }));
            expect(essentialFont).toEqual(expect.objectContaining({
                fontFamily: 'UnitTestFont2',
                mimeType: 'application/font-woff',
                trackId: 887,
                isEssential: true
            }));
            expect(supplementalFont.fontFace).toBeInstanceOf(FontFace);
            expect(supplementalFont.fontFace.family).toBe('UnitTestFont');
            expect(supplementalFont.fontFace.display).toBe('swap');
        });

        it('adds no fonts when no stream id is given', () => {
            const fonts = createUnderTest();

            fonts.addFontsFromTracks(COMBINED_TRACKS);

            expect(fonts.getFonts()).toEqual([]);
        });

        it('adds the fonts of every descriptor of a track', () => {
            const fonts = createUnderTest();
            const track = createTrack('1', [
                createFontProperty('FontA', 'application/font-woff', 'https://example.com/a.woff'),
                createFontProperty('FontB', 'application/font-sfnt', 'https://example.com/b.otf')
            ]);

            fonts.addFontsFromTracks([track], 'id');

            expect(fonts.getFonts().map(font => font.fontFamily)).toEqual(['FontA', 'FontB']);
        });

        [
            { title: 'the value is not 1', property: { value: '0' } },
            { title: 'the value is missing', property: { value: undefined } },
            { title: 'the URL is missing', property: { dvbUrl: undefined } },
            { title: 'the URL is empty', property: { dvbUrl: '' } },
            { title: 'the font family is missing', property: { dvbFontFamily: undefined } },
            { title: 'the font family is empty', property: { dvbFontFamily: '' } },
            { title: 'the MIME type is missing', property: { dvbMimeType: undefined } },
            { title: 'the MIME type is not an OpenType or WOFF font', property: { dvbMimeType: 'font/ttf' } },
            { title: 'the scheme is not the DVB font download scheme', property: { schemeIdUri: 'urn:example:font' } },
            { title: 'the scheme is missing', property: { schemeIdUri: undefined } }
        ].forEach(({ title, property }) => {
            it(`adds no font when ${title}`, () => {
                const fonts = createUnderTest();
                const track = createTrack('1', [{
                    ...createFontProperty('FontA', 'application/font-woff', 'https://example.com/a.woff'),
                    ...property
                }]);

                fonts.addFontsFromTracks([track], 'id');

                expect(fonts.getFonts()).toEqual([]);
            });
        });

        describe('font URL', () => {
            const BASE_URL = 'https://cdn.example.com/subtitles/';

            function createWithBaseUrl(representations) {
                const baseURLController = {
                    resolve: vi.fn(path => (path === undefined ? { url: 'https://cdn.example.com/' } : { url: BASE_URL }))
                };
                const adapter = { getVoRepresentations: vi.fn(() => representations) };
                return { fonts: createUnderTest({ baseURLController, adapter }), baseURLController, adapter };
            }

            function addFontWithUrl(fonts, dvbUrl) {
                const track = createTrack('1', [createFontProperty('FontA', 'application/font-woff', dvbUrl)]);
                fonts.addFontsFromTracks([track], 'id');
                return fonts.getFonts()[0].url;
            }

            it('resolves a relative URL against the BaseURL of the first representation of the track', () => {
                const { fonts, baseURLController, adapter } = createWithBaseUrl([{ path: 'rep0' }, { path: 'rep1' }]);

                const url = addFontWithUrl(fonts, 'fonts/a.woff');

                expect(url).toBe('https://cdn.example.com/subtitles/fonts/a.woff');
                expect(adapter.getVoRepresentations).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }));
                expect(baseURLController.resolve).toHaveBeenCalledWith('rep0');
            });

            it('keeps a relative URL when the track has no representations', () => {
                const { fonts } = createWithBaseUrl([]);

                const url = addFontWithUrl(fonts, 'fonts/a.woff');

                expect(url).toBe('fonts/a.woff');
            });

            it('keeps a relative URL when the manifest has no BaseURL', () => {
                const fonts = createUnderTest();

                const url = addFontWithUrl(fonts, 'fonts/a.woff');

                expect(url).toBe('fonts/a.woff');
            });

            it('keeps an absolute URL', () => {
                const { fonts } = createWithBaseUrl([{ path: 'rep0' }]);

                const url = addFontWithUrl(fonts, 'https://fonts.example.com/a.woff');

                expect(url).toBe('https://fonts.example.com/a.woff');
            });

            it('keeps a path-absolute URL', () => {
                // Current behaviour, not the intended one (#5270): a path-absolute dvb:url is not resolved against
                // the BaseURL, so the browser loads it from the origin of the page instead of the origin of the BaseURL
                const { fonts } = createWithBaseUrl([{ path: 'rep0' }]);

                const url = addFontWithUrl(fonts, '/fonts/a.woff');

                expect(url).toBe('/fonts/a.woff');
            });

            it('loads the font face from the resolved URL', () => {
                const { fonts } = createWithBaseUrl([{ path: 'rep0' }]);
                addFontWithUrl(fonts, 'fonts/a.woff');
                const fontFaceSpy = vi.spyOn(window, 'FontFace');
                const track = createTrack('2', [createFontProperty('FontB', 'application/font-woff', 'fonts/b.woff')]);

                fonts.addFontsFromTracks([track], 'id');

                expect(fontFaceSpy).toHaveBeenCalledWith(
                    'FontB',
                    'url(https://cdn.example.com/subtitles/fonts/b.woff)',
                    { display: 'swap' }
                );
            });
        });
    });

    describe('downloadFonts', () => {
        it('triggers the font added event once per font', () => {
            const onFontAdded = vi.fn();
            EventBus(context).getInstance().on(MediaPlayerEvents.DVB_FONT_DOWNLOAD_ADDED, onFontAdded);
            const fonts = createUnderTest();
            fonts.addFontsFromTracks(SUPPLEMENTAL_DOWNLOAD_TRACKS, 'id');

            fonts.downloadFonts();

            expect(onFontAdded).toHaveBeenCalledTimes(1);
        });

        it('adds the font faces to the document', () => {
            const fonts = createUnderTest();
            fonts.addFontsFromTracks(COMBINED_TRACKS, 'id');

            fonts.downloadFonts();

            fonts.getFonts().forEach(font => expect(document.fonts.has(font.fontFace)).toBe(true));
        });

        it('marks the font as loaded and triggers the complete event when the font face is loaded', async () => {
            FontFace.prototype.load.mockResolvedValue();
            const onComplete = vi.fn();
            const onFailed = vi.fn();
            EventBus(context).getInstance().on(MediaPlayerEvents.DVB_FONT_DOWNLOAD_COMPLETE, onComplete);
            EventBus(context).getInstance().on(MediaPlayerEvents.DVB_FONT_DOWNLOAD_FAILED, onFailed);
            const fonts = createUnderTest();
            fonts.addFontsFromTracks(COMBINED_TRACKS, 'id');

            fonts.downloadFonts();

            await vi.waitFor(() => expect(onComplete).toHaveBeenCalledTimes(2));
            expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ fontFamily: 'UnitTestFont' }));
            expect(onFailed).not.toHaveBeenCalled();
            expect(fonts.getFonts().map(font => font.status)).toEqual(['loaded', 'loaded']);
        });

        it('marks the font as failed and triggers the failed event when the font face cannot be loaded', async () => {
            FontFace.prototype.load.mockRejectedValue(new Error('network error'));
            const onComplete = vi.fn();
            const onFailed = vi.fn();
            EventBus(context).getInstance().on(MediaPlayerEvents.DVB_FONT_DOWNLOAD_COMPLETE, onComplete);
            EventBus(context).getInstance().on(MediaPlayerEvents.DVB_FONT_DOWNLOAD_FAILED, onFailed);
            const fonts = createUnderTest();
            fonts.addFontsFromTracks(SUPPLEMENTAL_DOWNLOAD_TRACKS, 'id');

            fonts.downloadFonts();

            await vi.waitFor(() => expect(onFailed).toHaveBeenCalledOnce());
            expect(onFailed).toHaveBeenCalledWith(expect.objectContaining({ fontFamily: 'UnitTestFont', trackId: 888 }));
            expect(onComplete).not.toHaveBeenCalled();
            expect(fonts.getFonts()[0].status).toBe('error');
        });

        it('updates only the status of the font whose download finished', async () => {
            let resolveSecond;
            FontFace.prototype.load
                .mockReturnValueOnce(new Promise(() => {}))
                .mockReturnValueOnce(new Promise(resolve => {
                    resolveSecond = resolve;
                }));
            const onComplete = vi.fn();
            EventBus(context).getInstance().on(MediaPlayerEvents.DVB_FONT_DOWNLOAD_COMPLETE, onComplete);
            const fonts = createUnderTest();
            fonts.addFontsFromTracks(COMBINED_TRACKS, 'id');
            fonts.downloadFonts();

            resolveSecond();

            await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
            expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ fontFamily: 'UnitTestFont2' }));
            expect(fonts.getFonts().map(font => font.status)).toEqual(['unloaded', 'loaded']);
        });
    });

    describe('getFonts', () => {
        it('returns the fonts of all tracks', () => {
            const fonts = createUnderTest();
            fonts.addFontsFromTracks(COMBINED_TRACKS, 'id');

            const currentFonts = fonts.getFonts();

            expect(currentFonts).toBeInstanceOf(Array);
            expect(currentFonts).toHaveLength(2);
        });
    });

    describe('getFontsForTrackId', () => {
        it('returns the fonts of the matching track', () => {
            const fonts = createUnderTest();
            fonts.addFontsFromTracks(COMBINED_TRACKS, 'id');

            const trackFonts = fonts.getFontsForTrackId(887);

            expect(trackFonts[0].url).toBe('https://notARealUrl/fonts/unitTestFont2.woff');
        });

        it('returns an empty array when no fonts match the trackId', () => {
            const fonts = createUnderTest();
            fonts.addFontsFromTracks(COMBINED_TRACKS, 'id');

            const trackFonts = fonts.getFontsForTrackId(123);

            expect(trackFonts).toBeInstanceOf(Array);
            expect(trackFonts).toHaveLength(0);
        });

        it('returns the fonts of a track whose id is "0"', () => {
            // The parser keeps AdaptationSet@id as a string, so a track id is never the number 0
            const fonts = createUnderTest();
            fonts.addFontsFromTracks([
                createTrack('0', [createFontProperty('FontA', 'application/font-woff', 'https://example.com/a.woff')])
            ], 'id');

            const trackFonts = fonts.getFontsForTrackId('0');

            expect(trackFonts.map(font => font.fontFamily)).toEqual(['FontA']);
        });

        it('returns no fonts of a track without id', () => {
            const fonts = createUnderTest();
            fonts.addFontsFromTracks([
                createTrack(undefined, [createFontProperty('FontA', 'application/font-woff', 'https://example.com/a.woff')])
            ], 'id');

            const trackFonts = fonts.getFontsForTrackId(undefined);

            expect(trackFonts).toEqual([]);
        });
    });

    describe('reset', () => {
        it('empties the list of fonts', () => {
            const fonts = createUnderTest();
            fonts.addFontsFromTracks(COMBINED_TRACKS, 'id');

            fonts.reset();

            const currentFonts = fonts.getFonts();
            expect(currentFonts).toBeInstanceOf(Array);
            expect(currentFonts).toHaveLength(0);
        });

        it('removes the font faces from the document', () => {
            const fonts = createUnderTest();
            fonts.addFontsFromTracks(COMBINED_TRACKS, 'id');
            fonts.downloadFonts();
            const fontFaces = fonts.getFonts().map(font => font.fontFace);

            fonts.reset();

            fontFaces.forEach(fontFace => expect(document.fonts.has(fontFace)).toBe(false));
        });
    });
});
