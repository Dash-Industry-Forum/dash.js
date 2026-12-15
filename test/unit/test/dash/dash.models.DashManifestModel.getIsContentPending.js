import { describe, it, beforeEach, expect } from 'vite-plus/test';
import DashManifestModel from '../../../../src/dash/models/DashManifestModel.js';
import DashParser from '../../../../src/dash/parser/DashParser.js';
import DebugMock from '../../mocks/DebugMock.js';

const MPD_OPEN = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" minimumUpdatePeriod="PT2S">';
const SEGMENTS = '<SegmentTimeline><S t="0" d="30720"/></SegmentTimeline>';
const EMPTY = '<SegmentTimeline/>';

function videoAdaptationSet(segmentTimeline, id = '1') {
    return `<AdaptationSet id="${id}" contentType="video" mimeType="video/mp4" codecs="avc1.64001f">
            <SegmentTemplate timescale="15360" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/$Time$.m4s">
                ${segmentTimeline}
            </SegmentTemplate>
            <Representation id="v${id}" bandwidth="500000" width="640" height="360"/>
        </AdaptationSet>`;
}

function audioAdaptationSet(segmentTimeline, lang = 'en') {
    return `<AdaptationSet contentType="audio" mimeType="audio/mp4" codecs="mp4a.40.2" lang="${lang}">
            <SegmentTemplate timescale="48000" media="$RepresentationID$/$Time$.m4s">${segmentTimeline}</SegmentTemplate>
            <Representation id="a${lang}" bandwidth="128000"/>
        </AdaptationSet>`;
}

function period(content, { id = '0', start = 'PT0S' } = {}) {
    return content === null
        ? `<Period id="${id}" start="${start}"/>`
        : `<Period id="${id}" start="${start}">${content}</Period>`;
}

// The Period content of each case, or the complete list of Periods for multi-period cases
const PENDING_CASES = [
    { title: 'a Period without AdaptationSet', periods: period('') },
    {
        title: 'an AdaptationSet without Representation',
        periods: period('<AdaptationSet id="1" contentType="video" mimeType="video/mp4"/>')
    },
    { title: 'a SegmentTimeline without S element', periods: period(videoAdaptationSet(EMPTY)) },
    {
        title: 'a multi-period MPD in which no Period has content yet',
        periods: period(videoAdaptationSet(EMPTY)) + period(null, { id: '1', start: 'PT2S' })
    },
    {
        title: 'audio segments next to a video SegmentTimeline that is still empty',
        periods: period(videoAdaptationSet(EMPTY) + audioAdaptationSet('<SegmentTimeline><S t="0" d="96000"/></SegmentTimeline>'))
    },
    {
        title: 'an empty video SegmentTimeline next to a sidecar subtitle',
        periods: period(videoAdaptationSet(EMPTY) +
            `<AdaptationSet id="2" contentType="text" mimeType="text/vtt" lang="en">
                <Representation id="t1" bandwidth="256"><BaseURL>subs/en.vtt</BaseURL></Representation>
            </AdaptationSet>`)
    },
    {
        title: 'an empty video SegmentTimeline next to a SegmentBase subtitle',
        periods: period(videoAdaptationSet(EMPTY) +
            `<AdaptationSet id="2" contentType="text" mimeType="application/mp4" codecs="stpp">
                <Representation id="t1" bandwidth="256"><BaseURL>subs.mp4</BaseURL><SegmentBase indexRange="0-100"/></Representation>
            </AdaptationSet>`)
    }
];

const LISTED_CASES = [
    { title: 'a SegmentTimeline with segments', periods: period(videoAdaptationSet('<SegmentTimeline><S t="0" d="30720" r="2"/></SegmentTimeline>')) },
    {
        title: 'a SegmentTemplate with duration and no SegmentTimeline',
        periods: period(`<AdaptationSet id="1" contentType="video" mimeType="video/mp4">
            <SegmentTemplate timescale="1000" duration="2000" startNumber="1" media="$RepresentationID$/$Number$.m4s"/>
            <Representation id="v1" bandwidth="500000"/>
        </AdaptationSet>`)
    },
    {
        title: 'a video AdaptationSet with segments next to an alternative one that is still empty',
        periods: period(videoAdaptationSet(SEGMENTS, '1') + videoAdaptationSet(EMPTY, '2'))
    },
    {
        title: 'a multi-period MPD whose newest Period has no content yet',
        periods: period(videoAdaptationSet(SEGMENTS)) + period(null, { id: '1', start: 'PT2S' })
    },
    {
        title: 'a multi-period MPD whose newest Period lists all content and an older one does not',
        periods: period(null) + period(videoAdaptationSet(SEGMENTS), { id: '1', start: 'PT2S' })
    },
    {
        title: 'an AdaptationSet in which only one Representation has an empty SegmentTimeline',
        periods: period(`<AdaptationSet id="1" contentType="video" mimeType="video/mp4">
                <Representation id="v1" bandwidth="500000">
                    <SegmentTemplate timescale="1000" media="$RepresentationID$/$Time$.m4s">
                        <SegmentTimeline><S t="0" d="2000"/></SegmentTimeline>
                    </SegmentTemplate>
                </Representation>
                <Representation id="v2" bandwidth="1000000">
                    <SegmentTemplate timescale="1000" media="$RepresentationID$/$Time$.m4s"><SegmentTimeline/></SegmentTemplate>
                </Representation>
            </AdaptationSet>`)
    },
    {
        title: 'a subtitle SegmentTimeline that is still empty next to video segments',
        periods: period(videoAdaptationSet(SEGMENTS) +
            `<AdaptationSet id="2" contentType="text" mimeType="application/mp4" codecs="stpp">
                <SegmentTemplate timescale="1000" media="$RepresentationID$/$Time$.m4s"><SegmentTimeline/></SegmentTemplate>
                <Representation id="t1" bandwidth="256"/>
            </AdaptationSet>`)
    },
    {
        title: 'video segments and one of two audio languages with segments',
        periods: period(videoAdaptationSet(SEGMENTS) +
            audioAdaptationSet('<SegmentTimeline><S t="0" d="96000"/></SegmentTimeline>', 'en') +
            audioAdaptationSet(EMPTY, 'de'))
    },
    {
        title: 'video segments next to an AdaptationSet without Representation that is neither video nor audio',
        periods: period(videoAdaptationSet(SEGMENTS) + '<AdaptationSet id="2" mimeType="application/x-metadata"/>')
    },
    {
        title: 'a Period that only has a subtitle with content',
        periods: period(`<AdaptationSet id="1" contentType="text" mimeType="text/vtt">
                <Representation id="t1" bandwidth="256"><BaseURL>subs/en.vtt</BaseURL></Representation>
            </AdaptationSet>`)
    }
];

describe('DashManifestModel', () => {
    let dashManifestModel;
    let dashParser;

    function parseDynamic(periods) {
        return dashParser.parse(`${MPD_OPEN}${periods}</MPD>`);
    }

    beforeEach(() => {
        const context = {};
        dashManifestModel = DashManifestModel(context).getInstance();
        dashParser = DashParser(context).create({ debug: new DebugMock() });
    });

    describe('getIsContentPending', () => {
        it('returns false when no manifest is given', () => {
            expect(dashManifestModel.getIsContentPending()).toBe(false);
        });

        it('returns true for a dynamic MPD without Period', () => {
            expect(dashManifestModel.getIsContentPending(parseDynamic(''))).toBe(true);
        });

        PENDING_CASES.forEach(({ title, periods }) => {
            it(`returns true for ${title}`, () => {
                expect(dashManifestModel.getIsContentPending(parseDynamic(periods))).toBe(true);
            });
        });

        LISTED_CASES.forEach(({ title, periods }) => {
            it(`returns false for ${title}`, () => {
                expect(dashManifestModel.getIsContentPending(parseDynamic(periods))).toBe(false);
            });
        });

        [
            { title: 'returns true when the SegmentTimeline of the AdaptationSet is empty', sElements: [], expected: true },
            {
                title: 'returns false when the SegmentTimeline of the AdaptationSet lists segments',
                sElements: [{ t: 0, d: 2 }],
                expected: false
            }
        ].forEach(({ title, sElements, expected }) => {
            it(`${title} and the Representation has none, as after an MPD patch`, () => {
                const patchedManifest = {
                    type: 'dynamic',
                    Period: [{
                        id: '0',
                        AdaptationSet: [{
                            contentType: 'video',
                            mimeType: 'video/mp4',
                            SegmentTemplate: { SegmentTimeline: { S: sElements } },
                            Representation: [{ id: 'v1', bandwidth: 500000 }]
                        }]
                    }]
                };

                expect(dashManifestModel.getIsContentPending(patchedManifest)).toBe(expected);
            });
        });

        it('returns false for a static MPD without AdaptationSet', () => {
            const manifest = dashParser.parse('<MPD type="static"><Period id="0"/></MPD>');

            expect(dashManifestModel.getIsContentPending(manifest)).toBe(false);
        });

        // Playback starts in the Period of the live edge, so that Period must list the content
        describe('with the wall-clock time of the live edge', () => {
            const AVAILABILITY_START_TIME = '2026-01-01T00:00:00Z';
            // 20 s after availabilityStartTime
            const NOW = Date.parse(AVAILABILITY_START_TIME) + 20000;

            function parseDynamicWithAvailabilityStartTime(periods) {
                return dashParser.parse(
                    `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" minimumUpdatePeriod="PT2S"
                        availabilityStartTime="${AVAILABILITY_START_TIME}">${periods}</MPD>`
                );
            }

            [
                {
                    title: 'returns true when the Period of the live edge is empty and an earlier Period has segments',
                    periods: period(videoAdaptationSet(SEGMENTS)) + period(null, { id: '1', start: 'PT10S' }),
                    expected: true
                },
                {
                    title: 'returns true when the Period of the live edge has an empty SegmentTimeline',
                    periods: period(videoAdaptationSet(SEGMENTS)) +
                        period(videoAdaptationSet(EMPTY), { id: '1', start: 'PT10S' }),
                    expected: true
                },
                {
                    title: 'returns false when the Period of the live edge has segments and an earlier Period is empty',
                    periods: period(null) + period(videoAdaptationSet(SEGMENTS), { id: '1', start: 'PT10S' }),
                    expected: false
                },
                {
                    title: 'returns false when the Period of the live edge has segments and a later Period has not started',
                    periods: period(videoAdaptationSet(SEGMENTS)) + period(null, { id: '1', start: 'PT100S' }),
                    expected: false
                },
                {
                    title: 'checks all Periods when none has started yet',
                    periods: period(videoAdaptationSet(SEGMENTS), { start: 'PT100S' }),
                    expected: false
                }
            ].forEach(({ title, periods, expected }) => {
                it(title, () => {
                    const manifest = parseDynamicWithAvailabilityStartTime(periods);

                    expect(dashManifestModel.getIsContentPending(manifest, NOW)).toBe(expected);
                });
            });
        });
    });

    describe('getListsContent', () => {
        [
            { title: 'returns false for a static MPD without AdaptationSet', periods: '<Period id="0"/>', expected: false },
            {
                title: 'returns true for a static MPD with segments',
                periods: `<Period id="0">${videoAdaptationSet(SEGMENTS)}</Period>`,
                expected: true
            }
        ].forEach(({ title, periods, expected }) => {
            it(title, () => {
                const manifest = dashParser.parse(`<MPD type="static">${periods}</MPD>`);

                expect(dashManifestModel.getListsContent(manifest)).toBe(expected);
            });
        });
    });
});
