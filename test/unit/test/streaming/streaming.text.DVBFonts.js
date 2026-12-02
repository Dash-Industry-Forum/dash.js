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
    });
});
