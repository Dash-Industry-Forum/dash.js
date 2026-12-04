import { describe, it, beforeEach, expect } from 'vite-plus/test';
import { decode } from 'html-entities';
import OfflineIndexDBManifestParser from '../../../../src/offline/utils/OfflineIndexDBManifestParser.js';
import URLUtils from '../../../../src/streaming/utils/URLUtils.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('OfflineIndexDBManifestParser', () => {
    const MANIFEST_ID = 7;
    const OFFLINE_URL = `offline_indexeddb://${MANIFEST_ID}/`;
    let context;

    function createUnderTest(overrides = {}) {
        return OfflineIndexDBManifestParser(context).create({
            manifestId: MANIFEST_ID,
            allMediaInfos: {},
            urlUtils: URLUtils(context).getInstance(),
            debug: new DebugMock(),
            dashConstants: DashConstants,
            constants: Constants,
            ...overrides
        });
    }

    function mpd(content, mpdBaseUrl = '<BaseURL>https://cdn.example.com/</BaseURL>') {
        return `<MPD>${mpdBaseUrl}<Period>${content}</Period></MPD>`;
    }

    // Parses the encoded result of the parser back into a DOM
    async function parse(parser, xml, representations) {
        const encoded = await parser.parse(xml, representations);
        return new DOMParser().parseFromString(decode(encoded), 'application/xml');
    }

    function attributesOf(element, names) {
        return Object.fromEntries(names.map((name) => [name, element.getAttribute(name)]));
    }

    function representationIds(dom) {
        return Array.from(dom.getElementsByTagName('Representation')).map((rep) => rep.getAttribute('id'));
    }

    beforeEach(() => {
        context = {};
    });

    describe('parse', () => {
        it('resolves with the HTML entity encoded manifest', async () => {
            const parser = createUnderTest();

            const encoded = await parser.parse(mpd(''));

            expect(encoded.startsWith('&lt;MPD&gt;')).toBe(true);
            expect(encoded).not.toContain('<');
        });
    });

    describe('BaseURL', () => {
        it('adds a BaseURL pointing to the offline store when the MPD has none', async () => {
            const parser = createUnderTest();

            const dom = await parse(parser, mpd('', ''));

            const baseUrls = dom.getElementsByTagName('BaseURL');
            expect(baseUrls.length).toBe(1);
            expect(baseUrls[0].parentNode.nodeName).toBe('MPD');
            expect(baseUrls[0].textContent).toBe(OFFLINE_URL);
        });

        [
            { level: 'MPD', xml: mpd('') },
            { level: 'Period', xml: '<MPD><Period><BaseURL>https://cdn.example.com/p1/</BaseURL></Period></MPD>' },
            {
                level: 'AdaptationSet',
                xml: mpd('<AdaptationSet><BaseURL>video/</BaseURL><Representation id="v1"/></AdaptationSet>')
            }
        ].forEach(({ level, xml }) => {
            it(`replaces a BaseURL on ${level} level with the offline store URL`, async () => {
                const parser = createUnderTest();

                const dom = await parse(parser, xml);

                const baseUrl = Array.from(dom.getElementsByTagName('BaseURL'))
                    .find((element) => element.parentNode.nodeName === level);
                expect(baseUrl.textContent).toBe(OFFLINE_URL);
            });
        });

        [
            { baseUrl: 'https://cdn.example.com/video/seg.mp4', expected: `${OFFLINE_URL}v1_/seg.mp4` },
            { baseUrl: 'http://cdn.example.com/video/seg.mp4', expected: `${OFFLINE_URL}v1_/seg.mp4` },
            { baseUrl: './', expected: OFFLINE_URL },
            { baseUrl: 'video/seg.mp4', expected: 'v1_/seg.mp4' }
        ].forEach(({ baseUrl, expected }) => {
            it(`rewrites the Representation BaseURL ${baseUrl} to ${expected}`, async () => {
                const parser = createUnderTest();
                const adaptationSet = `<AdaptationSet mimeType="video/mp4"><Representation id="v1"/>
                    <Representation id="v2"><BaseURL>${baseUrl}</BaseURL></Representation></AdaptationSet>`;

                const dom = await parse(parser, mpd(adaptationSet));

                // The fragment id keeps the leading slash, and the id of the first Representation of the
                // AdaptationSet is used, not the id of the Representation that owns the BaseURL.
                const baseUrlElement = dom.getElementsByTagName('Representation')[1].firstElementChild;
                expect(baseUrlElement.textContent).toBe(expected);
            });
        });

        it('keeps the BaseURL of a Representation that is not inside an AdaptationSet', async () => {
            const parser = createUnderTest();

            const dom = await parse(parser, mpd('<Representation id="v1"><BaseURL>video/</BaseURL></Representation>'));

            expect(dom.getElementsByTagName('Representation')[0].textContent).toBe('video/');
        });
    });

    describe('representation selection', () => {
        [
            { type: 'video', mimeType: 'video/mp4' },
            { type: 'audio', mimeType: 'audio/mp4' },
            { type: 'text', mimeType: 'text/vtt' },
            { type: 'text', mimeType: 'application/ttml+xml' },
            { type: 'image', mimeType: 'image/jpeg' }
        ].forEach(({ type, mimeType }) => {
            it(`keeps only the selected ${type} representations for mimeType ${mimeType}`, async () => {
                const parser = createUnderTest({ allMediaInfos: { [type]: ['keep'] } });
                const adaptationSet = `<AdaptationSet mimeType="${mimeType}">
                    <Representation id="drop"/><Representation id="keep"/></AdaptationSet>`;

                const dom = await parse(parser, mpd(adaptationSet));

                expect(representationIds(dom)).toEqual(['keep']);
            });
        });

        it('detects the type from the mimeType of the first Representation that has one', async () => {
            const parser = createUnderTest({ allMediaInfos: { audio: ['keep'] } });
            const adaptationSet = `<AdaptationSet><Representation id="keep"/>
                <Representation id="drop" mimeType="audio/mp4"/></AdaptationSet>`;

            const dom = await parse(parser, mpd(adaptationSet));

            expect(representationIds(dom)).toEqual(['keep']);
        });

        it('keeps all representations of an AdaptationSet without mimeType', async () => {
            const parser = createUnderTest({ allMediaInfos: { video: [] } });
            const adaptationSet = '<AdaptationSet><Representation id="a"/><Representation id="b"/></AdaptationSet>';

            const dom = await parse(parser, mpd(adaptationSet));

            expect(representationIds(dom)).toEqual(['a', 'b']);
        });

        it('keeps all representations of a type without selection', async () => {
            const parser = createUnderTest({ allMediaInfos: { audio: ['x'] } });
            const adaptationSet = `<AdaptationSet mimeType="video/mp4">
                <Representation id="a"/><Representation id="b"/></AdaptationSet>`;

            const dom = await parse(parser, mpd(adaptationSet));

            expect(representationIds(dom)).toEqual(['a', 'b']);
        });

        it('removes an AdaptationSet without selected representations', async () => {
            const parser = createUnderTest({ allMediaInfos: { video: ['v1'], audio: [] } });
            const adaptationSets = `<AdaptationSet mimeType="video/mp4"><Representation id="v1"/></AdaptationSet>
                <AdaptationSet mimeType="audio/mp4"><Representation id="a1"/></AdaptationSet>`;

            const dom = await parse(parser, mpd(adaptationSets));

            const remaining = Array.from(dom.getElementsByTagName('AdaptationSet'));
            expect(remaining.map((element) => element.getAttribute('mimeType'))).toEqual(['video/mp4']);
        });
    });

    describe('segment addressing', () => {
        it('removes the SegmentBase element', async () => {
            const parser = createUnderTest();
            const adaptationSet = `<AdaptationSet mimeType="video/mp4">
                <Representation id="v1"><SegmentBase/></Representation></AdaptationSet>`;

            const dom = await parse(parser, mpd(adaptationSet));

            expect(dom.getElementsByTagName('SegmentBase').length).toBe(0);
        });

        it('keeps every second SegmentBase element when there are several', async () => {
            const parser = createUnderTest();
            const adaptationSet = `<AdaptationSet mimeType="video/mp4">
                <Representation id="v1"><SegmentBase indexRange="1-2"/></Representation>
                <Representation id="v2"><SegmentBase indexRange="3-4"/></Representation></AdaptationSet>`;

            const dom = await parse(parser, mpd(adaptationSet));

            // Current behaviour, not the intended one (#5278): the elements are removed while iterating the live
            // HTMLCollection, so every second SegmentBase is skipped and stays in the offline manifest.
            const remaining = Array.from(dom.getElementsByTagName('SegmentBase'));
            expect(remaining.map((element) => element.getAttribute('indexRange'))).toEqual(['3-4']);
        });

        it('rewrites SegmentTemplate attributes to the offline fragment keys', async () => {
            const parser = createUnderTest();
            const adaptationSet = `<AdaptationSet mimeType="video/mp4">
                <SegmentTemplate media="seg_$Number$.m4s" startNumber="1" initialization="init_$RepresentationID$.mp4"/>
                <Representation id="v1"/></AdaptationSet>`;

            const dom = await parse(parser, mpd(adaptationSet));

            const template = dom.getElementsByTagName('SegmentTemplate')[0];
            expect(attributesOf(template, ['media', 'startNumber', 'initialization'])).toEqual({
                media: '$RepresentationID$_$Number$.m4s',
                startNumber: '0',
                initialization: '$RepresentationID$_init'
            });
        });

        it('rewrites SegmentList URLs to the offline fragment keys', async () => {
            const parser = createUnderTest();
            const adaptationSet = `<AdaptationSet mimeType="video/mp4"><Representation id="v1"><SegmentList>
                <Initialization sourceURL="init.mp4"/><SegmentURL media="s1.m4s"/><SegmentURL media="s2.m4s"/>
                </SegmentList></Representation></AdaptationSet>`;

            const dom = await parse(parser, mpd(adaptationSet));

            expect(dom.getElementsByTagName('Initialization')[0].getAttribute('sourceURL')).toBe('v1_init');
            const media = Array.from(dom.getElementsByTagName('SegmentURL')).map((url) => url.getAttribute('media'));
            expect(media).toEqual(['v1_0', 'v1_1']);
        });

        it('rejects a SegmentList without Initialization element', async () => {
            const parser = createUnderTest();
            const adaptationSet = `<AdaptationSet mimeType="video/mp4"><Representation id="v1"><SegmentList>
                <SegmentURL media="s1.m4s"/></SegmentList></Representation></AdaptationSet>`;

            const result = parser.parse(mpd(adaptationSet));

            // Current behaviour, not the intended one (#5278): the Initialization element is optional in a SegmentList,
            // but the parser reads its first element unconditionally and the parse fails with a TypeError.
            await expect(result).rejects.toThrow(TypeError);
        });
    });

    describe('SegmentTemplate for selected representations', () => {
        const ADAPTATION_SET = '<AdaptationSet mimeType="video/mp4"><Representation id="v1"/></AdaptationSet>';

        function segments(durations) {
            return durations.map((duration) => ({ duration }));
        }

        function timeline(dom) {
            const template = dom.getElementsByTagName('SegmentTemplate')[0];
            return Array.from(template.getElementsByTagName('S')).map((s) => attributesOf(s, ['d', 'r']));
        }

        it('adds a SegmentTemplate with offline keys to the AdaptationSet', async () => {
            const parser = createUnderTest();

            const dom = await parse(parser, mpd(ADAPTATION_SET), [{ id: 'v1', segments: segments([2]) }]);

            const template = dom.getElementsByTagName('SegmentTemplate')[0];
            expect(template.parentNode.nodeName).toBe('AdaptationSet');
            expect(attributesOf(template, ['media', 'startNumber', 'initialization'])).toEqual({
                media: '$RepresentationID$-$Time$',
                startNumber: '0',
                initialization: '$RepresentationID$_init'
            });
        });

        [
            { durations: [2], expected: [{ d: '2', r: null }] },
            { durations: [2, 3], expected: [{ d: '2', r: null }, { d: '3', r: null }] },
            { durations: [2, 2, 2, 3], expected: [{ d: '2', r: '2' }, { d: '3', r: null }] }
        ].forEach(({ durations, expected }) => {
            it(`builds the SegmentTimeline ${JSON.stringify(expected)} for durations ${durations}`, async () => {
                const parser = createUnderTest();

                const dom = await parse(parser, mpd(ADAPTATION_SET), [{ id: 'v1', segments: segments(durations) }]);

                expect(timeline(dom)).toEqual(expected);
            });
        });

        [
            { durations: [2, 2, 3], expected: [{ d: '2', r: null }, { d: '3', r: null }] },
            { durations: [2, 2, 2], expected: [{ d: '2', r: null }] }
        ].forEach(({ durations, expected }) => {
            it(`loses segments in the SegmentTimeline for durations ${durations}`, async () => {
                const parser = createUnderTest();

                const dom = await parse(parser, mpd(ADAPTATION_SET), [{ id: 'v1', segments: segments(durations) }]);

                // Current behaviour, not the intended one (#5278): a repeat count of 1 is not written (only r > 1 is),
                // and the last run of equal durations never gets a repeat count, so the timeline describes fewer
                // segments than the representation has.
                expect(timeline(dom)).toEqual(expected);
            });
        });

        [
            { description: 'no representation matches', representations: [{ id: 'other', segments: segments([2]) }] },
            { description: 'the representation has no segments', representations: [{ id: 'v1' }] }
        ].forEach(({ description, representations }) => {
            it(`adds a SegmentTemplate without SegmentTimeline when ${description}`, async () => {
                const parser = createUnderTest();

                const dom = await parse(parser, mpd(ADAPTATION_SET), representations);

                expect(dom.getElementsByTagName('SegmentTemplate').length).toBe(1);
                expect(dom.getElementsByTagName('SegmentTimeline').length).toBe(0);
            });
        });

        it('adds no SegmentTemplate for an empty representation list', async () => {
            const parser = createUnderTest();

            const dom = await parse(parser, mpd(ADAPTATION_SET), []);

            expect(dom.getElementsByTagName('SegmentTemplate').length).toBe(0);
        });
    });
});
