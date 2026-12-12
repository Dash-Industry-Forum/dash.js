import { describe, it, beforeEach, expect } from 'vite-plus/test';
import DashManifestModel from '../../../../src/dash/models/DashManifestModel.js';
import DashParser from '../../../../src/dash/parser/DashParser.js';
import DebugMock from '../../mocks/DebugMock.js';

const MPD_OPEN = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" minimumUpdatePeriod="PT2S">';
const EMPTY_TIMELINE = '<SegmentTimeline/>';

function adaptationSet(contentType, mimeType, representation) {
    return `<AdaptationSet id="${contentType}" contentType="${contentType}" mimeType="${mimeType}">
            <SegmentTemplate timescale="1000" media="$Time$.m4s">${EMPTY_TIMELINE}</SegmentTemplate>
            ${representation}
        </AdaptationSet>`;
}

describe('DashManifestModel', () => {
    let dashManifestModel;
    let dashParser;

    function parse(periodContent) {
        return dashParser.parse(`${MPD_OPEN}<Period id="0" start="PT0S">${periodContent}</Period></MPD>`);
    }

    beforeEach(() => {
        const context = {};
        dashManifestModel = DashManifestModel(context).getInstance();
        dashParser = DashParser(context).create({ debug: new DebugMock() });
    });

    describe('getHasMediaRepresentations', () => {
        it('returns false when no manifest is given', () => {
            expect(dashManifestModel.getHasMediaRepresentations()).toBe(false);
        });

        [
            { title: 'an MPD without Period', periodContent: null },
            { title: 'a Period without AdaptationSet', periodContent: '' },
            {
                title: 'a video AdaptationSet without Representation',
                periodContent: adaptationSet('video', 'video/mp4', '')
            },
            {
                title: 'only a subtitle AdaptationSet',
                periodContent: adaptationSet('text', 'application/mp4', '<Representation id="t" bandwidth="1000" codecs="wvtt"/>')
            },
            {
                title: 'only a thumbnail AdaptationSet',
                periodContent: adaptationSet('image', 'image/jpeg', '<Representation id="i" bandwidth="1000"/>')
            }
        ].forEach(({ title, periodContent }) => {
            it(`returns false for ${title}`, () => {
                const manifest = periodContent === null
                    ? dashParser.parse(`${MPD_OPEN}</MPD>`)
                    : parse(periodContent);

                expect(dashManifestModel.getHasMediaRepresentations(manifest)).toBe(false);
            });
        });

        [
            { type: 'video', mimeType: 'video/mp4' },
            { type: 'audio', mimeType: 'audio/mp4' }
        ].forEach(({ type, mimeType }) => {
            it(`returns true for an AdaptationSet of type ${type} with a Representation, also before it lists segments`, () => {
                const manifest = parse(adaptationSet(type, mimeType, `<Representation id="${type}" bandwidth="1000"/>`));

                expect(dashManifestModel.getHasMediaRepresentations(manifest)).toBe(true);
            });
        });
    });
});
