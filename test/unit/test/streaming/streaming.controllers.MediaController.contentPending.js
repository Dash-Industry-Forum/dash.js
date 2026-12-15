import { describe, it, beforeEach, afterEach, expect } from 'vite-plus/test';
import { Cta608Parser } from '@svta/cml-608';
import MediaController from '../../../../src/streaming/controllers/MediaController.js';
import DashAdapter from '../../../../src/dash/DashAdapter.js';
import DashParser from '../../../../src/dash/parser/DashParser.js';
import TimelineConverter from '../../../../src/dash/utils/TimelineConverter.js';
import TimelineSegmentsGetter from '../../../../src/dash/utils/TimelineSegmentsGetter.js';
import Settings from '../../../../src/core/Settings.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import BASE64 from '../../../../externals/base64.js';
import DebugMock from '../../mocks/DebugMock.js';
import DomStorageMock from '../../mocks/DomStorageMock.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';

// Initial track selection of a live MPD whose alternative tracks are not all published yet, through the real MPD
// parser, DashAdapter and MediaController, down to the segment the selected track has at the start of the Period.

const SEGMENTS = '<SegmentTimeline><S t="0" d="2000" r="7"/></SegmentTimeline>';
const EMPTY = '<SegmentTimeline/>';

function adaptationSet({ id, contentType, mimeType, codecs, timeline, lang = '' }) {
    const langAttribute = lang ? ` lang="${lang}"` : '';
    return `<AdaptationSet id="${id}" contentType="${contentType}" mimeType="${mimeType}" codecs="${codecs}"${langAttribute}>
            <SegmentTemplate timescale="1000" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/$Time$.m4s">
                ${timeline}
            </SegmentTemplate>
            <Representation id="${contentType}${id}" bandwidth="500000"/>
        </AdaptationSet>`;
}

function video(timeline) {
    return adaptationSet({ id: '1', contentType: 'video', mimeType: 'video/mp4', codecs: 'avc1.64001f', timeline });
}

function audio(timeline, { id, lang }) {
    return adaptationSet({ id, contentType: 'audio', mimeType: 'audio/mp4', codecs: 'mp4a.40.2', timeline, lang });
}

// The segments 0 s to 16 s are available, the MPD was published 20 s after availabilityStartTime
function mpd(content) {
    const availabilityStartTime = new Date(Date.now() - 20000).toISOString();
    return `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" profiles="urn:mpeg:dash:profile:isoff-live:2011"
            availabilityStartTime="${availabilityStartTime}" minimumUpdatePeriod="PT2S" timeShiftBufferDepth="PT40S"
            maxSegmentDuration="PT2S" minBufferTime="PT4S"><Period id="0" start="PT0S">${content}</Period></MPD>`;
}

describe('MediaController', () => {
    let context;
    let adapter;
    let mediaController;
    let segmentsGetter;

    beforeEach(() => {
        context = {};
        const settings = Settings(context).getInstance();
        adapter = DashAdapter(context).getInstance();
        adapter.setConfig({
            constants: Constants,
            cea608parser: new Cta608Parser(),
            errHandler: new ErrorHandlerMock(),
            BASE64
        });
        const timelineConverter = TimelineConverter(context).getInstance();
        timelineConverter.initialize();
        segmentsGetter = TimelineSegmentsGetter(context).create({ timelineConverter }, true);
        mediaController = MediaController(context).getInstance();
        mediaController.setConfig({
            adapter,
            domStorage: new DomStorageMock(),
            settings,
            customParametersModel: CustomParametersModel(context).getInstance(),
            mediaPlayerModel: { getAbrBitrateParameter: () => -1 }
        });
    });

    afterEach(() => {
        mediaController.reset();
        adapter.reset();
    });

    // Parses the MPD, adds its audio tracks and selects the initial audio track for the preferred language
    function selectInitialAudioTrack(xml, preferredLang) {
        const manifest = DashParser(context).create({ debug: new DebugMock() }).parse(xml);
        adapter.updatePeriods(manifest);
        const streamInfo = adapter.getStreamsInfo()[0];
        adapter.getAllMediaInfoForType(streamInfo, Constants.AUDIO).forEach((mediaInfo) => {
            mediaController.addTrack(mediaInfo);
        });
        mediaController.setInitialSettings(Constants.AUDIO, { lang: preferredLang });
        mediaController.setInitialMediaSettingsForType(Constants.AUDIO, streamInfo);
        return mediaController.getCurrentTrackFor(Constants.AUDIO, streamInfo.id);
    }

    function getFirstSegment(mediaInfo) {
        return segmentsGetter.getSegmentByTime(adapter.getVoRepresentations(mediaInfo)[0], 0);
    }

    describe('initial track selection of a live MPD whose alternative tracks are not all published yet', () => {
        it('selects a track with segments instead of an empty track of the preferred language', () => {
            const xml = mpd(video(SEGMENTS) + audio(SEGMENTS, { id: '2', lang: 'en' }) + audio(EMPTY, { id: '3', lang: 'de' }));

            const track = selectInitialAudioTrack(xml, 'de');

            expect(track.lang).toBe('en');
            expect(getFirstSegment(track)).not.toBeNull();
        });

        it('selects the track of the preferred language once it has segments', () => {
            const xml = mpd(video(SEGMENTS) + audio(SEGMENTS, { id: '2', lang: 'en' }) + audio(SEGMENTS, { id: '3', lang: 'de' }));

            const track = selectInitialAudioTrack(xml, 'de');

            expect(track.lang).toBe('de');
            expect(getFirstSegment(track)).not.toBeNull();
        });
    });
});
