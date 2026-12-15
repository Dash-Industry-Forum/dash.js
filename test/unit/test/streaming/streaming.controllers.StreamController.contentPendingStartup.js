import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import { Cta608Parser } from '@svta/cml-608';
import StreamController from '../../../../src/streaming/controllers/StreamController.js';
import MediaController from '../../../../src/streaming/controllers/MediaController.js';
import TimelineSegmentsGetter from '../../../../src/dash/utils/TimelineSegmentsGetter.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import DashAdapter from '../../../../src/dash/DashAdapter.js';
import DashParser from '../../../../src/dash/parser/DashParser.js';
import TimelineConverter from '../../../../src/dash/utils/TimelineConverter.js';
import CapabilitiesFilter from '../../../../src/streaming/utils/CapabilitiesFilter.js';
import Capabilities from '../../../../src/streaming/utils/Capabilities.js';
import ManifestModel from '../../../../src/streaming/models/ManifestModel.js';
import ServiceDescriptionController from '../../../../src/dash/controllers/ServiceDescriptionController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Events from '../../../../src/core/events/Events.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import BASE64 from '../../../../externals/base64.js';
import DebugMock from '../../mocks/DebugMock.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';
import ManifestLoaderMock from '../../mocks/ManifestLoaderMock.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import BaseURLControllerMock from '../../mocks/BaseURLControllerMock.js';
import TextControllerMock from '../../mocks/TextControllerMock.js';
import ContentSteeringControllerMock from '../../mocks/ContentSteeringControllerMock.js';
import URIFragmentModelMock from '../../mocks/URIFragmentModelMock.js';
import DomStorageMock from '../../mocks/DomStorageMock.js';

// Startup of a live MPD whose content may not be listed yet, through the real MPD parser, DashAdapter, capability
// filter, TimelineConverter and StreamController, up to the switch to the first stream. Each MPD must end in exactly
// one outcome:
// - pending: StreamController waits for an MPD update that lists the content
// - starts: the first stream is switched to, with video or audio
// - no media: the first stream is switched to without any supported video or audio. Its activation then raises
//   MANIFEST_ERROR_ID_NOSTREAMS_CODE (see streaming.Stream.js), as for any MPD without supported content.
// - error: StreamController raises an error before the switch
// A startup that fails although the MPD lists playable content, or that waits for content which is listed but not
// supported, means the content check accepts or rejects MPDs differently than the startup handles them. A start must
// also find a segment at the start time for the track that each media type selects initially.

const PENDING = 'pending';
const STARTS = 'starts';
const NO_MEDIA = 'no media';
const ERROR = 'error';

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

function video(timeline, { id = '1', codecs = 'avc1.64001f' } = {}) {
    return adaptationSet({ id, contentType: 'video', mimeType: 'video/mp4', codecs, timeline });
}

function audio(timeline, { id = '2', codecs = 'mp4a.40.2', lang = 'en' } = {}) {
    return adaptationSet({ id, contentType: 'audio', mimeType: 'audio/mp4', codecs, timeline, lang });
}

function period(content, { id = '0', start = 'PT0S' } = {}) {
    return `<Period id="${id}" start="${start}">${content}</Period>`;
}

// The segments 0 s to 16 s are available, the MPD was published 20 s after availabilityStartTime
function mpd(periods) {
    const availabilityStartTime = new Date(Date.now() - 20000).toISOString();
    return `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" profiles="urn:mpeg:dash:profile:isoff-live:2011"
            availabilityStartTime="${availabilityStartTime}" minimumUpdatePeriod="PT2S" timeShiftBufferDepth="PT40S"
            maxSegmentDuration="PT2S" minBufferTime="PT4S">${periods}</MPD>`;
}

const CASES = [
    {
        title: 'a Period without AdaptationSet',
        periods: period(''),
        expected: PENDING
    },
    {
        title: 'video and audio SegmentTimelines without S element',
        periods: period(video(EMPTY) + audio(EMPTY)),
        expected: PENDING
    },
    {
        title: 'audio segments and a video SegmentTimeline without S element',
        periods: period(video(EMPTY) + audio(SEGMENTS)),
        expected: PENDING
    },
    {
        title: 'video and audio segments',
        periods: period(video(SEGMENTS) + audio(SEGMENTS)),
        expected: STARTS
    },
    {
        title: 'an empty audio language that the settings prefer',
        periods: period(video(SEGMENTS) + audio(SEGMENTS) + audio(EMPTY, { id: '3', lang: 'de' })),
        initialSettings: { audio: { lang: 'de' } },
        expected: STARTS
    },
    {
        title: 'an empty second audio language',
        periods: period(video(SEGMENTS) + audio(SEGMENTS) + audio(EMPTY, { id: '3', lang: 'de' })),
        expected: STARTS
    },
    {
        title: 'an empty first video AdaptationSet next to one with segments',
        periods: period(video(EMPTY) + video(SEGMENTS, { id: '4' }) + audio(SEGMENTS)),
        expected: STARTS
    },
    {
        title: 'a Period with segments and an empty Period announced for the future',
        periods: period(video(SEGMENTS) + audio(SEGMENTS)) + period('', { id: '1', start: 'PT1000S' }),
        expected: STARTS
    },
    {
        title: 'segments in an earlier Period and an empty Period of the live edge',
        periods: period(video(SEGMENTS) + audio(SEGMENTS)) + period('', { id: '1', start: 'PT10S' }),
        expected: PENDING
    },
    {
        title: 'segments of unsupported codecs only',
        periods: period(video(SEGMENTS, { codecs: 'xyz1.0' }) + audio(SEGMENTS, { codecs: 'xyz2.0' })),
        expected: NO_MEDIA
    },
    {
        title: 'empty SegmentTimelines of unsupported codecs only',
        periods: period(video(EMPTY, { codecs: 'xyz1.0' }) + audio(EMPTY, { codecs: 'xyz2.0' })),
        expected: NO_MEDIA
    }
];

describe('StreamController', () => {
    let context;
    let eventBus;
    let errHandler;
    let adapter;
    let streamController;
    let outcomes;
    let startTime;

    function stubFactories() {
        const mediaSource = { readyState: 'open', addEventListener: vi.fn(), removeEventListener: vi.fn() };
        FactoryMaker.extend('MediaSourceController', () => ({
            setConfig: vi.fn(),
            createMediaSource: vi.fn(() => mediaSource),
            attachMediaSource: vi.fn().mockReturnValue('blob:media-source'),
            detachMediaSource: vi.fn(),
            setDuration: vi.fn(),
            setSeekable: vi.fn(),
            clearSeekableRange: vi.fn(),
            signalEndOfStream: vi.fn()
        }), false, context);
        // Time synchronization completes at once, without UTC timing requests
        FactoryMaker.extend('TimeSyncController', () => ({
            setConfig: vi.fn(),
            initialize: vi.fn(),
            reset: vi.fn(),
            attemptSync: () => setTimeout(() => eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED), 0)
        }), false, context);
        // No MPD refreshes, the MPD under test is the only one
        FactoryMaker.extend('ManifestUpdater', () => ({
            setConfig: vi.fn(),
            initialize: vi.fn(),
            setManifest: vi.fn(),
            reset: vi.fn(),
            getIsUpdating: vi.fn().mockReturnValue(false),
            refreshManifest: vi.fn()
        }), false, context);
    }

    function createUnderTest() {
        const settings = Settings(context).getInstance();
        adapter = DashAdapter(context).getInstance();
        adapter.setConfig({ constants: Constants, cea608parser: new Cta608Parser(), errHandler, BASE64 });
        const capabilities = Capabilities(context).getInstance();
        capabilities.setConfig({ settings });
        const capabilitiesFilter = CapabilitiesFilter(context).getInstance();
        capabilitiesFilter.setConfig({
            adapter,
            capabilities,
            settings,
            customParametersModel: { getCustomCapabilitiesFilters: () => [] }
        });
        const timelineConverter = TimelineConverter(context).getInstance();
        timelineConverter.initialize();

        const controller = StreamController(context).getInstance();
        controller.setConfig({
            adapter,
            capabilities,
            capabilitiesFilter,
            timelineConverter,
            manifestLoader: new ManifestLoaderMock(),
            manifestModel: ManifestModel(context).getInstance(),
            errHandler,
            dashMetrics: new DashMetricsMock(),
            protectionController: null,
            videoModel: new VideoModelMock(),
            playbackController: new PlaybackControllerMock(),
            baseURLController: new BaseURLControllerMock(),
            textController: new TextControllerMock(),
            contentSteeringController: new ContentSteeringControllerMock(),
            uriFragmentModel: new URIFragmentModelMock(),
            serviceDescriptionController: ServiceDescriptionController(context).getInstance(),
            customParametersModel: { getUTCTimingSources: () => [] },
            settings
        });
        controller.initialize(false);
        return controller;
    }

    function load(xml) {
        const dashParser = DashParser(context).create({ debug: new DebugMock() });
        const manifest = dashParser.parse(xml);
        manifest.url = 'https://cdn.example.com/live.mpd';
        manifest.loadedTime = new Date();
        ManifestModel(context).getInstance().setValue(manifest);
        eventBus.trigger(Events.MANIFEST_UPDATED, { manifest });
    }

    // Resolves with the first outcome, and with all outcomes so that a second one is noticed
    async function getOutcome() {
        await vi.waitFor(() => {
            if (errHandler.errorCode !== undefined) {
                outcomes.add(ERROR);
            }
            expect(outcomes.size).toBeGreaterThan(0);
        }, { timeout: 2000, interval: 10 });
        // Let a failure that follows a pending report or the stream switch show up as well
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (errHandler.errorCode !== undefined) {
            outcomes.add(ERROR);
        }
        return [...outcomes];
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        errHandler = new ErrorHandlerMock();
        outcomes = new Set();
        stubFactories();
        streamController = createUnderTest();
        eventBus.on(Events.MANIFEST_CONTENT_PENDING, () => outcomes.add(PENDING));
        eventBus.on(Events.INITIAL_STREAM_SWITCH, (e) => {
            startTime = e.startTime;
            const streamInfo = adapter.getStreamsInfo()[0];
            const hasMedia = [Constants.VIDEO, Constants.AUDIO].some((type) => {
                return adapter.getAllMediaInfoForType(streamInfo, type).length > 0;
            });
            outcomes.add(hasMedia ? STARTS : NO_MEDIA);
        });
    });

    afterEach(() => {
        streamController.reset();
    });

    // For each media type of the Period at the start time, the first Representation of the initially selected track
    // and the segment it has at the start time
    function getStartSegmentsOfSelectedTracks(initialSettings = {}) {
        const streamInfo = adapter.getStreamsInfo().filter((info) => info.start <= startTime).pop();
        const mediaController = MediaController(context).getInstance();
        mediaController.setConfig({
            adapter,
            settings: Settings(context).getInstance(),
            domStorage: new DomStorageMock(),
            customParametersModel: CustomParametersModel(context).getInstance(),
            mediaPlayerModel: { getAbrBitrateParameter: () => -1 }
        });
        const segmentsGetter = TimelineSegmentsGetter(context).create({
            timelineConverter: TimelineConverter(context).getInstance()
        }, true);
        return [Constants.VIDEO, Constants.AUDIO]
            .filter((type) => adapter.getAllMediaInfoForType(streamInfo, type).length > 0)
            .map((type) => {
                if (initialSettings[type]) {
                    mediaController.setInitialSettings(type, initialSettings[type]);
                }
                adapter.getAllMediaInfoForType(streamInfo, type).forEach((track) => mediaController.addTrack(track));
                mediaController.setInitialMediaSettingsForType(type, streamInfo);
                const track = mediaController.getCurrentTrackFor(type, streamInfo.id);
                const representation = adapter.getVoRepresentations(track)[0];
                return { type, lang: track.lang, segment: segmentsGetter.getSegmentByTime(representation, startTime) };
            });
    }

    describe('startup of a live MPD whose content may not be listed yet', () => {
        CASES.forEach(({ title, periods, initialSettings, expected }) => {
            it(`ends in "${expected}" for ${title}`, async () => {
                load(mpd(periods));

                const result = await getOutcome();

                expect(result).toEqual([expected]);
                expect(errHandler.errorCode).toBeUndefined();
                if (expected === STARTS) {
                    getStartSegmentsOfSelectedTracks(initialSettings).forEach(({ type, lang, segment }) => {
                        expect(segment, `segment of the selected ${type} track ${lang} at ${startTime}`).not.toBeNull();
                    });
                }
            });
        });
    });
});
