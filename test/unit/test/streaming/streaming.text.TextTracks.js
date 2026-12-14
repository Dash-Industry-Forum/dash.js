import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import { fromXML, generateISD } from 'imsc';
import { CueIntervalTree } from '../../../../src/streaming/text/CueIntervalTree.js';
import TextTracks from '../../../../src/streaming/text/TextTracks.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import Settings from '../../../../src/core/Settings.js';
import Debug from '../../../../src/core/Debug.js';
import VoHelper from '../../helpers/VOHelper.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';

describe('TextTracks', () => {
    const SUBTITLE_DATA = 'subtitle line 1';

    let context;
    let logger;
    let cleanups;
    let resizeObservers;
    let eventBus;
    let settings;
    let streamInfo;
    let videoModelMock;
    let textTracks;

    function createUnderTest(overrides = {}) {
        const underTest = TextTracks(context).create({
            videoModel: videoModelMock,
            streamInfo,
            settings,
            ...overrides
        });
        underTest.initialize();
        return underTest;
    }

    // Adds the default English TTML subtitle track and returns its native TextTrack
    function addEnglishTrack() {
        textTracks.addTextTrackInfo({
            index: 0,
            kind: 'subtitles',
            id: 'eng',
            defaultTrack: true,
            isTTML: true
        }, 1);
        textTracks.createTracks();
        return videoModelMock.getTextTrack('subtitles', 'eng');
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        settings = Settings(context).getInstance();
        // Explicitly configure buffer settings, for testing virtual scrolling
        settings.update({
            streaming: {
                buffer: {
                    bufferToKeep: 20,
                    bufferPruningInterval: 10
                }
            }
        });
        streamInfo = new VoHelper().getDummyStreamInfo();
        videoModelMock = new VideoModelMock();
        logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() };
        vi.spyOn(Debug(context).getInstance(), 'getLogger').mockReturnValue(logger);
        cleanups = [];
        resizeObservers = [];
        vi.stubGlobal('ResizeObserver', FakeResizeObserver);
        textTracks = createUnderTest();
    });

    afterEach(() => {
        textTracks.deleteAllTextTracks();
        cleanups.reverse().forEach((cleanup) => cleanup());
        const nativeCueStyle = document.getElementById('native-cue-style');
        if (nativeCueStyle) {
            nativeCueStyle.remove();
        }
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    // Records the observers, the tests call their callback to simulate a resize of the video element
    class FakeResizeObserver {
        constructor(callback) {
            this.callback = callback;
            this.observe = vi.fn();
            this.unobserve = vi.fn();
            resizeObservers.push(this);
        }
    }

    function attachToDocument(element) {
        document.body.appendChild(element);
        cleanups.push(() => element.remove());
        return element;
    }

    // Attaches a TTML rendering div to the document, so that layout dependent values like offsetWidth are set
    function useCaptionContainer() {
        const container = attachToDocument(document.createElement('div'));
        videoModelMock.getTTMLRenderingDiv = () => container;
        return container;
    }

    function setVideoSize(width, height) {
        vi.spyOn(videoModelMock, 'getVideoWidth').mockReturnValue(width);
        vi.spyOn(videoModelMock, 'getVideoHeight').mockReturnValue(height);
    }

    // Shadows document properties (e.g. the fullscreen API) until the end of the test
    function defineDocumentProperties(properties) {
        Object.entries(properties).forEach(([name, value]) => {
            Object.defineProperty(document, name, { value, configurable: true, writable: true });
            cleanups.push(() => delete document[name]);
        });
    }

    function addTrackInfo(info = {}) {
        textTracks.addTextTrackInfo({
            index: 0,
            kind: 'subtitles',
            id: 'eng',
            defaultTrack: true,
            isTTML: true,
            ...info
        });
    }

    function getContainerBox(container) {
        return ['left', 'top', 'width', 'height'].map((property) => parseFloat(container.style[property]));
    }

    describe('getTrackIdxForId', () => {
        it('returns -1 when the text track queue is empty', () => {
            const trackIdx = textTracks.getTrackIdxForId(0);

            expect(trackIdx).toBe(-1);
        });
    });

    describe('addTextTrackInfo', () => {
        it('triggers TEXT_TRACK_ADDED and TEXT_TRACKS_QUEUE_INITIALIZED and selects the default track when the tracks are created', () => {
            const onTrackAdded = vi.fn();
            const onTracksQueueInitialized = vi.fn();
            eventBus.on(Events.TEXT_TRACK_ADDED, onTrackAdded);
            eventBus.on(Events.TEXT_TRACKS_QUEUE_INITIALIZED, onTracksQueueInitialized);

            textTracks.addTextTrackInfo({
                index: 0,
                kind: 'subtitles',
                label: 'eng',
                defaultTrack: true,
                isTTML: true
            }, 1);
            textTracks.createTracks();

            expect(textTracks.getCurrentTrackIdx()).toBe(0);
            expect(onTrackAdded).toHaveBeenCalled();
            expect(onTracksQueueInitialized).toHaveBeenCalled();
        });
    });

    describe('addCaptions', () => {
        it('adds the cue to the native TextTrack', () => {
            const track = addEnglishTrack();

            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            // Update the TextTrack window so that the test cue is added to the TextTrack
            textTracks.updateTextTrackWindow(0);

            expect(videoModelMock.getCurrentCue(track).text).toBe(SUBTITLE_DATA);
        });

        it('adds the timeOffset to non-html cue times', () => {
            const track = addEnglishTrack();

            // Period-local cue times plus the MSE timestamp offset of a later period
            textTracks.addCaptions(0, 100, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 5, end: 7 }]);
            textTracks.updateTextTrackWindow(105);

            const cue = videoModelMock.getCurrentCue(track);
            expect(cue.startTime).toBe(105);
            expect(cue.endTime).toBe(107);
        });

        it('eliminates duplicate cues within and across calls', () => {
            const track = addEnglishTrack();

            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'unique cue', start: 0, end: 2 },
                { type: 'noHtml', data: 'duplicated cue', start: 2, end: 4 },
                { type: 'noHtml', data: 'duplicated cue', start: 2, end: 4 }
            ]);
            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'duplicated cue', start: 2, end: 4 },
                { type: 'noHtml', data: 'another unique cue', start: 4, end: 6 }
            ]);
            // Update the TextTrack window so that all test cues are added to the TextTrack
            textTracks.updateTextTrackWindow(0);

            expect(track.cues.length).toBe(3);
        });

        it('keeps cues with the same timing but different text', () => {
            const track = addEnglishTrack();

            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'First cue', start: 0, end: 2 },
                { type: 'noHtml', data: 'Second cue', start: 0, end: 2 }
            ]);
            // Update the TextTrack window so that all test cues are added to the TextTrack
            textTracks.updateTextTrackWindow(0);

            const allCues = track.cues;
            expect(allCues.length).toBe(2);
            expect(allCues[0].text).toBe('First cue');
            expect(allCues[1].text).toBe('Second cue');
            expect(allCues[0].cueID).not.toBe(allCues[1].cueID);
        });

        it('extends adjacent cues with identical content when streaming.text.extendSegmentedCues is enabled', () => {
            settings.update({ streaming: { text: { extendSegmentedCues: true } } });
            const track = addEnglishTrack();

            // Cues with adjacent timing and identical content
            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'Same text', start: 0, end: 2 },
                { type: 'noHtml', data: 'Same text', start: 2, end: 4 },
                { type: 'noHtml', data: 'Same text', start: 4, end: 6 },
                { type: 'noHtml', data: 'Different text', start: 6, end: 8 },
                { type: 'noHtml', data: 'Same text', start: 8, end: 10 },
                { type: 'noHtml', data: 'Same text', start: 10, end: 12 }
            ]);
            // Update window to include all cues
            textTracks.updateTextTrackWindow(0, true);

            expect(track.cues.length).toBe(3);
            // First cue is extended from 0-6 (merged 0-2, 2-4, 4-6)
            expect(track.cues[0].text).toBe('Same text');
            expect(track.cues[0].startTime).toBe(0);
            expect(track.cues[0].endTime).toBe(6);
            // Second cue is the different content
            expect(track.cues[1].text).toBe('Different text');
            expect(track.cues[1].startTime).toBe(6);
            expect(track.cues[1].endTime).toBe(8);
            // Third cue is the non-adjacent same content
            expect(track.cues[2].text).toBe('Same text');
            expect(track.cues[2].startTime).toBe(8);
            expect(track.cues[2].endTime).toBe(12);
        });

        it('does not extend adjacent cues when streaming.text.extendSegmentedCues is disabled', () => {
            settings.update({ streaming: { text: { extendSegmentedCues: false } } });
            const track = addEnglishTrack();

            // Cues with adjacent timing and identical content
            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'Same text', start: 0, end: 2 },
                { type: 'noHtml', data: 'Same text', start: 2, end: 4 }
            ]);
            // Update window to include all cues
            textTracks.updateTextTrackWindow(0, true);

            expect(track.cues.length).toBe(2);
            expect(track.cues[0].text).toBe('Same text');
            expect(track.cues[0].startTime).toBe(0);
            expect(track.cues[0].endTime).toBe(2);
            expect(track.cues[1].text).toBe('Same text');
            expect(track.cues[1].startTime).toBe(2);
            expect(track.cues[1].endTime).toBe(4);
        });

        // CEA-608 uses a paint-on model: every screen is a self-contained,
        // explicitly-timed caption that was never split across segments, so the
        // extendSegmentedCues logic must never coalesce 608 cues. Previously it
        // did, because the rendered content of a 608 cue lives in cueHTMLElement
        // (a DOM node the cue-equality check does not inspect), so all 608 cues
        // compared as equal and only the first caption of each segment was shown.
        describe('with CEA-608 captions', () => {
            function makeCea608Item(html, cueID, start, end) {
                const cueHTMLElement = document.createElement('div');
                cueHTMLElement.innerHTML = html;
                return {
                    type: 'html',
                    start,
                    end,
                    cueHTMLElement,
                    cueID,
                    cellResolution: [32, 15],
                    isFromCEA608: true,
                    fontSize: { bodyStyle: ['%', 90] },
                    lineHeight: {},
                    linePadding: {}
                };
            }

            function addCea608Track() {
                // A real DOM container is required for the HTML caption path.
                videoModelMock.getTTMLRenderingDiv = () => document.createElement('div');
                textTracks.addTextTrackInfo({
                    index: 0,
                    kind: 'captions',
                    id: 'eng',
                    defaultTrack: true,
                    isEmbedded: true
                }, 1);
                textTracks.createTracks();
                return videoModelMock.getTextTrack('captions', 'eng');
            }

            [
                {
                    title: 'different content',
                    items: () => [
                        makeCea608Item('<span>00:00:00.000</span><br><span>SEG 0</span>', 'sub_cea608_0', 0, 1),
                        makeCea608Item('<span>00:00:01.000</span><br><span>SEG 0</span>', 'sub_cea608_1', 1, 2),
                        makeCea608Item('<span>00:00:02.000</span><br><span>SEG 1</span>', 'sub_cea608_2', 2, 3)
                    ],
                    expectedCueCount: 3
                },
                {
                    // TTML/WebVTT would coalesce these, but 608 is paint-on so each screen stays its own caption
                    title: 'identical content',
                    items: () => [
                        makeCea608Item('<span>Same caption</span>', 'sub_cea608_0', 0, 2),
                        makeCea608Item('<span>Same caption</span>', 'sub_cea608_1', 2, 4)
                    ],
                    expectedCueCount: 2
                }
            ].forEach(({ title, items, expectedCueCount }) => {
                it(`does not merge adjacent cues with ${title} when extendSegmentedCues is enabled`, () => {
                    settings.update({ streaming: { text: { extendSegmentedCues: true } } });
                    const track = addCea608Track();

                    textTracks.addCaptions(0, 0, items());
                    textTracks.updateTextTrackWindow(0, true);

                    expect(track.cues.length).toBe(expectedCueCount);
                });
            });

            it('deduplicates a re-appended caption with identical timing and content but a fresh cueID', () => {
                const track = addCea608Track();

                // Seeking back past the buffer re-downloads the text segment; the
                // 608 parser re-emits the same caption with a new cueID. Only one
                // copy may live in the track or it renders stacked.
                textTracks.addCaptions(0, 0, [makeCea608Item('<span>Same caption</span>', 'sub_cea608_0', 0, 2)]);
                textTracks.addCaptions(0, 0, [makeCea608Item('<span>Same caption</span>', 'sub_cea608_5', 0, 2)]);
                textTracks.updateTextTrackWindow(0, true);

                expect(track.cues.length).toBe(1);
            });
        });
    });

    // With dispatchForManualRendering the cues of every track are added to their native
    // TextTrack (all of them hidden, none disabled), so the native enter/exit events keep
    // firing for tracks that are not selected anymore.
    describe('cue events with streaming.text.dispatchForManualRendering', () => {
        let enterEvents;
        let exitEvents;

        // Returns the native TextTracks of a selected English and a non selected German track
        function addTwoTracks() {
            textTracks.addTextTrackInfo({
                index: 0,
                kind: 'subtitles',
                id: 'eng',
                defaultTrack: true,
                isTTML: true
            }, 1);
            textTracks.addTextTrackInfo({
                index: 1,
                kind: 'subtitles',
                id: 'deu',
                defaultTrack: false,
                isTTML: true
            }, 1);
            textTracks.createTracks();

            return [
                videoModelMock.getTextTrack('subtitles', 'eng'),
                videoModelMock.getTextTrack('subtitles', 'deu')
            ];
        }

        // The rendered content of an HTML cue lives in its isd, which is what the cue
        // equality check compares. Without distinct content the adjacent cues below would
        // be merged into a single one.
        function makeHtmlItem(cueID, text, start, end) {
            return {
                type: 'html',
                cueID,
                start,
                end,
                isd: { contents: [{ kind: 'text', text }] }
            };
        }

        beforeEach(() => {
            enterEvents = [];
            exitEvents = [];
            eventBus.on(MediaPlayerEvents.CUE_ENTER, (cue) => enterEvents.push(cue.cueID));
            eventBus.on(MediaPlayerEvents.CUE_EXIT, (e) => exitEvents.push(e.cueID));
            settings.update({ streaming: { text: { dispatchForManualRendering: true } } });
        });

        it('dispatches CUE_ENTER and CUE_EXIT for cues of the selected track', () => {
            const [engTrack] = addTwoTracks();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            textTracks.updateTextTrackWindow(0, true);
            const cue = engTrack.cues[0];

            cue.onenter();
            cue.onexit();

            expect(enterEvents.length).toBe(1);
            expect(exitEvents).toEqual([cue.cueID]);
        });

        it('exits a deleted active cue and does not enter it again in manual cue processing', () => {
            const [engTrack] = addTwoTracks();
            engTrack.manualMode = 'showing';
            videoModelMock.tracks = [engTrack];
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            textTracks.manualCueProcessing(1);
            expect(enterEvents.length).toBe(1);
            const cueID = enterEvents[0];

            textTracks.deleteCuesFromTrackIdx(0, 0, 5);
            textTracks.manualCueProcessing(1);

            expect(exitEvents).toContain(cueID);
            expect(enterEvents.length).toBe(1);
        });

        it('exits the active cues when all cues of the track are deleted', () => {
            const [engTrack] = addTwoTracks();
            engTrack.manualMode = 'showing';
            videoModelMock.tracks = [engTrack];
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            textTracks.manualCueProcessing(1);
            const cueID = enterEvents[0];

            textTracks.deleteCuesFromTrackIdx(0);

            expect(exitEvents).toContain(cueID);
        });

        it('does not dispatch CUE_ENTER for cues of a track that is not selected', () => {
            const [, deuTrack] = addTwoTracks();
            textTracks.addCaptions(1, 0, [{ type: 'noHtml', data: 'German subtitle', start: 0, end: 2 }]);
            textTracks.updateTextTrackWindow(0, true);

            deuTrack.cues[0].onenter();

            expect(enterEvents.length).toBe(0);
        });

        it('does not dispatch CUE_EXIT for cues of a track that is not selected', () => {
            const [, deuTrack] = addTwoTracks();
            textTracks.addCaptions(1, 0, [{ type: 'noHtml', data: 'German subtitle', start: 0, end: 2 }]);
            textTracks.updateTextTrackWindow(0, true);
            const cue = deuTrack.cues[0];

            cue.onenter();
            // The application never received the enter event of this cue
            cue.onexit();

            expect(exitEvents.length).toBe(0);
        });

        it('stops dispatching cue events for a track once another track has been selected', () => {
            const [engTrack] = addTwoTracks();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            textTracks.updateTextTrackWindow(0, true);

            textTracks.setCurrentTrackIdx(1);
            const cue = engTrack.cues[0];
            cue.onenter();
            cue.onexit();

            expect(enterEvents.length).toBe(0);
            expect(exitEvents.length).toBe(0);
        });

        it('dispatches CUE_EXIT only once per dispatched CUE_ENTER', () => {
            const [engTrack] = addTwoTracks();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            textTracks.updateTextTrackWindow(0, true);
            const cue = engTrack.cues[0];

            cue.onenter();
            cue.onexit();
            cue.onexit();

            expect(exitEvents.length).toBe(1);
        });

        it('keeps track of the current HTML cue when a stale cue exits', () => {
            const [engTrack] = addTwoTracks();
            // HTML tracks don't trigger the exit event of the previous cue when a new cue is
            // entered, so entering a cue exits the one currently dispatched. The late native
            // exit event of that already exited cue must not clear the cue that is displayed
            // now, otherwise the following cue never exits it.
            textTracks.addCaptions(0, 0, [
                makeHtmlItem('cue-1', 'First cue', 0, 2),
                makeHtmlItem('cue-2', 'Second cue', 2, 4),
                makeHtmlItem('cue-3', 'Third cue', 4, 6)
            ]);
            textTracks.updateTextTrackWindow(0, true);
            const [firstCue, secondCue, thirdCue] = engTrack.cues;

            firstCue.onenter();
            secondCue.onenter();
            firstCue.onexit();
            thirdCue.onenter();

            expect(enterEvents).toEqual(['cue-1', 'cue-2', 'cue-3']);
            // The late native exit event of cue-1 must not dispatch a second CUE_EXIT for it
            expect(exitEvents).toEqual(['cue-1', 'cue-2']);
        });

        it('dispatches CUE_EXIT for the cue on screen when another track is selected', () => {
            const [, deuTrack] = addTwoTracks();
            textTracks.addCaptions(1, 0, [{ type: 'noHtml', data: 'German subtitle', start: 0, end: 2 }]);
            textTracks.updateTextTrackWindow(0, true);
            textTracks.setCurrentTrackIdx(1);
            const cue = deuTrack.cues[0];
            cue.onenter();

            // The application only renders the cues of the selected track, so it has to remove
            // this cue right away and not when the cue ends
            textTracks.setCurrentTrackIdx(0);

            expect(exitEvents).toEqual([cue.cueID]);

            // The native exit event of the cue follows later and must not be dispatched again
            cue.onexit();

            expect(enterEvents.length).toBe(1);
            expect(exitEvents).toEqual([cue.cueID]);
        });

        it('dispatches CUE_EXIT for the cue on screen when subtitles are turned off', () => {
            const [engTrack] = addTwoTracks();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            textTracks.updateTextTrackWindow(0, true);
            const cue = engTrack.cues[0];
            cue.onenter();

            textTracks.setCurrentTrackIdx(-1);

            expect(exitEvents).toEqual([cue.cueID]);
        });

        it('exits the HTML cue of the previous track when a cue of the newly selected track enters', () => {
            const [engTrack, deuTrack] = addTwoTracks();
            textTracks.addCaptions(0, 0, [makeHtmlItem('eng-cue', 'English subtitle', 2, 4)]);
            textTracks.addCaptions(1, 0, [makeHtmlItem('deu-cue', 'German subtitle', 0, 2)]);
            textTracks.updateTextTrackWindow(0, true);
            textTracks.setCurrentTrackIdx(1);
            deuTrack.cues[0].onenter();

            textTracks.setCurrentTrackIdx(0);

            expect(exitEvents).toEqual(['deu-cue']);

            // The cue of the previous track is not exited a second time
            engTrack.cues[0].onenter();

            expect(enterEvents).toEqual(['deu-cue', 'eng-cue']);
            expect(exitEvents).toEqual(['deu-cue']);
        });

        it('dispatches CUE_ENTER for the active cue of a track that is selected mid-cue', () => {
            const [, deuTrack] = addTwoTracks();
            textTracks.addCaptions(1, 0, [{ type: 'noHtml', data: 'German subtitle', start: 0, end: 4 }]);
            textTracks.updateTextTrackWindow(0, true);
            videoModelMock.time = 1;
            // The cue enters while the track is not selected and does not enter again once it is
            const cue = deuTrack.cues[0];
            cue.onenter();
            expect(enterEvents.length).toBe(0);

            textTracks.setCurrentTrackIdx(1);

            expect(enterEvents).toEqual([cue.cueID]);

            cue.onexit();

            expect(exitEvents).toEqual([cue.cueID]);
        });

        it('dispatches CUE_ENTER for an active cue that is not in the cue window of the selected track yet', () => {
            const [, deuTrack] = addTwoTracks();
            // While paused the cue window is not refreshed, so the cue is not added to the native TextTrack
            textTracks.addCaptions(1, 0, [{ type: 'noHtml', data: 'German subtitle', start: 0, end: 4 }]);
            videoModelMock.time = 1;
            expect(deuTrack.cues.length).toBe(0);

            textTracks.setCurrentTrackIdx(1);

            expect(enterEvents.length).toBe(1);
        });

        it('dispatches CUE_EXIT when a dispatched cue that is not in the native TextTrack is deleted', () => {
            const [, deuTrack] = addTwoTracks();
            // While paused the cue window is not refreshed, so the dispatched cue is not in the native TextTrack
            textTracks.addCaptions(1, 0, [{ type: 'noHtml', data: 'German subtitle', start: 0, end: 4 }]);
            videoModelMock.time = 1;
            textTracks.setCurrentTrackIdx(1);
            expect(deuTrack.cues.length).toBe(0);
            expect(enterEvents.length).toBe(1);

            textTracks.deleteCuesFromTrackIdx(1, 0, 10);

            expect(exitEvents).toEqual(enterEvents);
        });

        it('does not dispatch CUE_EXIT for dispatched cues outside of the deleted range', () => {
            addTwoTracks();
            textTracks.addCaptions(1, 0, [{ type: 'noHtml', data: 'German subtitle', start: 0, end: 4 }]);
            videoModelMock.time = 1;
            textTracks.setCurrentTrackIdx(1);

            textTracks.deleteCuesFromTrackIdx(1, 10, 20);

            expect(exitEvents).toEqual([]);
        });

        it('does not dispatch CUE_ENTER when a track is selected at the end time of its cue', () => {
            addTwoTracks();
            textTracks.addCaptions(1, 0, [{ type: 'noHtml', data: 'German subtitle', start: 0, end: 2 }]);
            videoModelMock.time = 2;

            textTracks.setCurrentTrackIdx(1);

            expect(enterEvents.length).toBe(0);
        });

        it('dispatches CUE_ENTER for the active cue when subtitles are enabled again mid-cue', () => {
            const [engTrack] = addTwoTracks();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 4 }]);
            textTracks.updateTextTrackWindow(0, true);
            videoModelMock.time = 1;
            textTracks.setCurrentTrackIdx(-1);
            const cue = engTrack.cues[0];
            cue.onenter();

            textTracks.setCurrentTrackIdx(0);

            expect(enterEvents).toEqual([cue.cueID]);
        });

        it('does not dispatch CUE_ENTER when a track is selected for cues that are not active', () => {
            addTwoTracks();
            textTracks.addCaptions(1, 0, [
                { type: 'noHtml', data: 'Past German subtitle', start: 0, end: 2 },
                { type: 'noHtml', data: 'Future German subtitle', start: 6, end: 8 }
            ]);
            textTracks.updateTextTrackWindow(0, true);
            videoModelMock.time = 4;

            textTracks.setCurrentTrackIdx(1);

            expect(enterEvents.length).toBe(0);
        });

        it('does not dispatch CUE_ENTER again when the cue window refresh re-adds an active cue', () => {
            const [engTrack] = addTwoTracks();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 4 }]);
            textTracks.updateTextTrackWindow(0, true);
            const cue = engTrack.cues[0];
            cue.onenter();

            // The refresh removes all cues from the native TextTrack and adds them again, which
            // fires the enter event of the active cue another time
            textTracks.updateTextTrackWindow(1, true);
            expect(engTrack.cues[0]).toBe(cue);
            cue.onenter();

            expect(enterEvents).toEqual([cue.cueID]);
            expect(exitEvents.length).toBe(0);
        });

        it('dispatches the active cue again when its track is selected again', () => {
            const [engTrack] = addTwoTracks();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 4 }]);
            textTracks.updateTextTrackWindow(0, true);
            videoModelMock.time = 1;
            const cue = engTrack.cues[0];
            cue.onenter();

            textTracks.setCurrentTrackIdx(1);
            textTracks.setCurrentTrackIdx(0);

            expect(enterEvents).toEqual([cue.cueID, cue.cueID]);
            expect(exitEvents).toEqual([cue.cueID]);
        });

        it('does not dispatch CUE_ENTER twice when the native enter event follows the replay', () => {
            const [, deuTrack] = addTwoTracks();
            textTracks.addCaptions(1, 0, [{ type: 'noHtml', data: 'German subtitle', start: 0, end: 4 }]);
            textTracks.updateTextTrackWindow(0, true);
            videoModelMock.time = 1;

            // The native TextTrack has not fired the enter event of the cue yet when the track is selected
            textTracks.setCurrentTrackIdx(1);
            const cue = deuTrack.cues[0];
            cue.onenter();

            expect(enterEvents).toEqual([cue.cueID]);
        });

        it('dispatches CUE_EXIT for the cue on screen when the text tracks are deleted', () => {
            const [engTrack] = addTwoTracks();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            textTracks.updateTextTrackWindow(0, true);
            const cue = engTrack.cues[0];
            cue.onenter();

            textTracks.deleteAllTextTracks();
            cue.onexit();

            expect(exitEvents).toEqual([cue.cueID]);
        });

        it('does not dispatch cue events for cues that outlive their text track', () => {
            const [engTrack] = addTwoTracks();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            textTracks.updateTextTrackWindow(0, true);
            const cue = engTrack.cues[0];

            textTracks.deleteAllTextTracks();
            cue.onenter();
            cue.onexit();

            expect(enterEvents.length).toBe(0);
            expect(exitEvents.length).toBe(0);
        });
    });

    describe('updateTextTrackWindow', () => {
        function clearTrack(track) {
            while (track.cues.length > 0) {
                track.removeCue(track.cues[0]);
            }
        }

        it('only adds the cues within a window around the current time to the TextTrack', () => {
            const track = addEnglishTrack();
            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'Cue at 0s', start: 0, end: 2 },
                { type: 'noHtml', data: 'Cue at 30s', start: 30, end: 32 },
                { type: 'noHtml', data: 'Cue at 40s', start: 40, end: 42 },
                { type: 'noHtml', data: 'Cue at 60s', start: 60, end: 62 },
                { type: 'noHtml', data: 'Cue at 100s', start: 100, end: 102 },
                { type: 'noHtml', data: 'Cue at 120s', start: 120, end: 122 }
            ]);

            // Update window at time 0 - window is [0, 20)
            textTracks.updateTextTrackWindow(0, true);

            expect(track.cues.length).toBe(1);
            expect(track.cues[0].text).toBe('Cue at 0s');

            // Update window at time 20 - window is [0, 40)
            textTracks.updateTextTrackWindow(20, true);

            expect(track.cues.length).toBe(2);
            expect(track.cues[0].text).toBe('Cue at 0s');
            expect(track.cues[1].text).toBe('Cue at 30s');

            // Update window at time 30 - window is [10, 50)
            textTracks.updateTextTrackWindow(30, true);

            expect(track.cues.length).toBe(2);
            expect(track.cues[0].text).toBe('Cue at 30s');
            expect(track.cues[1].text).toBe('Cue at 40s');

            // Update window at time 60 - window is [40, 80)
            textTracks.updateTextTrackWindow(60, true);

            expect(track.cues.length).toBe(2);
            expect(track.cues[0].text).toBe('Cue at 40s');
            expect(track.cues[1].text).toBe('Cue at 60s');

            // Update window at time 100 - window is [80, 120)
            textTracks.updateTextTrackWindow(100, true);

            expect(track.cues.length).toBe(1);
            expect(track.cues[0].text).toBe('Cue at 100s');
        });

        it('only updates the TextTrack when the pruning interval has passed since the last update', () => {
            const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(0);
            const track = addEnglishTrack();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: 'Test cue', start: 0, end: 10 }]);

            // The first update adds the cue
            textTracks.updateTextTrackWindow(5);

            expect(track.cues.length).toBe(1);

            // An update within 10 seconds of the last one does not touch the TextTrack
            clearTrack(track);
            textTracks.updateTextTrackWindow(5);

            expect(track.cues.length).toBe(0);

            // At 9999ms - still within the interval
            nowSpy.mockReturnValue(9999);
            textTracks.updateTextTrackWindow(5);

            expect(track.cues.length).toBe(0);

            // At 10000ms (exactly at the interval) - the TextTrack is updated
            nowSpy.mockReturnValue(10000);
            textTracks.updateTextTrackWindow(5);

            expect(track.cues.length).toBe(1);
        });

        it('always updates the TextTrack when the force parameter is true', () => {
            const track = addEnglishTrack();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: 'Test cue', start: 0, end: 10 }]);
            textTracks.updateTextTrackWindow(5);
            expect(track.cues.length).toBe(1);
            clearTrack(track);
            // A normal update is ignored, since not enough time has passed
            textTracks.updateTextTrackWindow(5);
            expect(track.cues.length).toBe(0);

            textTracks.updateTextTrackWindow(5, true);

            expect(track.cues.length).toBe(1);
        });
    });

    describe('deleteCuesFromTrackIdx', () => {
        let track;

        beforeEach(() => {
            track = addEnglishTrack();
        });

        it('does not add deleted cues back to the TextTrack on the next window update', () => {
            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'Cue at 10s', start: 10, end: 12 },
                { type: 'noHtml', data: 'Cue at 20s', start: 20, end: 22 }
            ]);
            textTracks.updateTextTrackWindow(20, true);
            expect(track.cues.length).toBe(2);

            textTracks.deleteCuesFromTrackIdx(0, 0, 15);
            textTracks.updateTextTrackWindow(20, true);

            expect(track.cues.length).toBe(1);
            expect(track.cues[0].text).toBe('Cue at 20s');
        });

        it('keeps cues that extend beyond the deleted range', () => {
            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'Inside', start: 2, end: 4 },
                { type: 'noHtml', data: 'Overlapping end', start: 9, end: 11 }
            ]);

            textTracks.deleteCuesFromTrackIdx(0, 0, 10);
            textTracks.updateTextTrackWindow(10, true);

            expect(track.cues.length).toBe(1);
            expect(track.cues[0].text).toBe('Overlapping end');
        });

        it('does not re-add deleted cues on a forced window update covering their range', () => {
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: 'Old cue', start: 0, end: 2 }]);
            textTracks.updateTextTrackWindow(1, true);

            textTracks.deleteCuesFromTrackIdx(0, 0, 5);
            // A later window update for a range that covers the deleted cue
            textTracks.updateTextTrackWindow(0, true);

            expect(track.cues.length).toBe(0);
        });

        it('deletes zero-duration cues on the boundaries of the range', () => {
            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'At start', start: 10, end: 10 },
                { type: 'noHtml', data: 'At end', start: 20, end: 20 }
            ]);

            textTracks.deleteCuesFromTrackIdx(0, 10, 20);
            textTracks.updateTextTrackWindow(15, true);

            expect(track.cues.length).toBe(0);
        });

        it('deletes all cues of the track when no range is given', () => {
            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'First cue', start: 0, end: 2 },
                { type: 'noHtml', data: 'Second cue', start: 4, end: 6 }
            ]);

            textTracks.deleteCuesFromTrackIdx(0);
            textTracks.updateTextTrackWindow(4, true);

            expect(track.cues.length).toBe(0);
        });
    });

    describe('deleteAllTextTracks', () => {
        it('does not remove cues one by one from the interval tree', () => {
            addEnglishTrack();
            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'First cue', start: 0, end: 2 },
                { type: 'noHtml', data: 'Second cue', start: 4, end: 6 }
            ]);
            const removeCueSpy = vi.spyOn(CueIntervalTree.prototype, 'removeCue');
            // Range of a live stream
            streamInfo.start = 0;
            streamInfo.duration = Infinity;

            textTracks.deleteAllTextTracks();

            expect(removeCueSpy).not.toHaveBeenCalled();
        });

        it('removes the cues of the period from the native TextTrack', () => {
            const track = addEnglishTrack();
            textTracks.addCaptions(0, 0, [
                { type: 'noHtml', data: 'First cue', start: 0, end: 2 },
                { type: 'noHtml', data: 'Second cue', start: 4, end: 6 },
                { type: 'noHtml', data: 'After the period', start: 15, end: 17 }
            ]);
            streamInfo.start = 0;
            streamInfo.duration = 10;
            textTracks.updateTextTrackWindow(0, true);
            expect(Array.from(track.cues).map((cue) => cue.text)).toEqual(['First cue', 'Second cue', 'After the period']);

            textTracks.deleteAllTextTracks();

            expect(Array.from(track.cues).map((cue) => cue.text)).toEqual(['After the period']);
        });
    });

    describe('initialize', () => {
        // Hides all fullscreen APIs, the tests then enable the one they check
        const NO_FULLSCREEN_API = {
            fullscreenElement: undefined,
            webkitIsFullScreen: undefined,
            msFullscreenElement: undefined,
            mozFullScreen: undefined
        };

        [
            { api: 'fullscreenElement', properties: { fullscreenElement: document.documentElement } },
            { api: 'webkitIsFullScreen', properties: { ...NO_FULLSCREEN_API, webkitIsFullScreen: true } },
            { api: 'msFullscreenElement', properties: { ...NO_FULLSCREEN_API, msFullscreenElement: document.documentElement } },
            { api: 'mozFullScreen', properties: { ...NO_FULLSCREEN_API, mozFullScreen: true } }
        ].forEach(({ api, properties }) => {
            it(`puts the caption container on top when ${api} reports fullscreen`, () => {
                defineDocumentProperties(properties);
                textTracks = createUnderTest();
                const container = useCaptionContainer();
                setVideoSize(1600, 900);
                addTrackInfo();

                textTracks.createTracks();

                expect(container.style.zIndex).toBe('2147483647');
            });
        });

        [
            { title: 'the document is not in fullscreen', properties: { fullscreenElement: null } },
            { title: 'the browser has no fullscreen API', properties: NO_FULLSCREEN_API }
        ].forEach(({ title, properties }) => {
            it(`does not put the caption container on top when ${title}`, () => {
                defineDocumentProperties(properties);
                textTracks = createUnderTest();
                const container = useCaptionContainer();
                setVideoSize(1600, 900);
                addTrackInfo();

                textTracks.createTracks();

                expect(container.style.zIndex).toBe('');
            });
        });
    });

    describe('getStreamId', () => {
        it('returns the id of the stream', () => {
            expect(textTracks.getStreamId()).toBe(streamInfo.id);
        });
    });

    describe('createTracks', () => {
        [
            { title: 'a TTML track', info: { isTTML: true }, hasContainer: true, renderingType: 'html' },
            { title: 'an embedded track', info: { isTTML: false, isEmbedded: true }, hasContainer: true, renderingType: 'html' },
            { title: 'a WebVTT track', info: { isTTML: false }, hasContainer: true, renderingType: 'default' },
            { title: 'a TTML track without TTML rendering div', info: { isTTML: true }, hasContainer: false, renderingType: 'default' }
        ].forEach(({ title, info, hasContainer, renderingType }) => {
            it(`sets the rendering type of ${title} to ${renderingType}`, () => {
                videoModelMock.getTTMLRenderingDiv = () => hasContainer ? document.createElement('div') : null;
                addTrackInfo(info);

                textTracks.createTracks();

                expect(videoModelMock.getTextTrack('subtitles', 'eng').renderingType).toBe(renderingType);
            });
        });

        it('sorts the track infos by their index and dispatches them with TEXT_TRACKS_QUEUE_INITIALIZED', () => {
            const onQueueInitialized = vi.fn();
            eventBus.on(Events.TEXT_TRACKS_QUEUE_INITIALIZED, onQueueInitialized);
            addTrackInfo({ index: 1, id: 'deu', defaultTrack: false });
            addTrackInfo({ index: 0, id: 'eng', defaultTrack: true });

            textTracks.createTracks();

            const { index, tracks, streamId } = onQueueInitialized.mock.calls[0][0];
            expect(index).toBe(0);
            expect(tracks.map((track) => track.id)).toEqual(['eng', 'deu']);
            expect(streamId).toBe(streamInfo.id);
        });

        it('does not select a track when no track is the default one', () => {
            const onQueueInitialized = vi.fn();
            eventBus.on(Events.TEXT_TRACKS_QUEUE_INITIALIZED, onQueueInitialized);
            addTrackInfo({ defaultTrack: false });

            textTracks.createTracks();

            expect(textTracks.getCurrentTrackIdx()).toBe(-1);
            expect(onQueueInitialized).toHaveBeenCalledWith(expect.objectContaining({ index: -1 }));
        });

        [
            { dispatchForManualRendering: false, defaultMode: 'showing' },
            { dispatchForManualRendering: true, defaultMode: 'hidden' }
        ].forEach(({ dispatchForManualRendering, defaultMode }) => {
            it(`sets the default track to ${defaultMode} and the other tracks to hidden when dispatchForManualRendering is ${dispatchForManualRendering}`, () => {
                settings.update({ streaming: { text: { dispatchForManualRendering } } });
                addTrackInfo({ index: 0, id: 'eng', defaultTrack: false });
                addTrackInfo({ index: 1, id: 'deu', defaultTrack: true });

                textTracks.createTracks();

                const engTrack = videoModelMock.getTextTrack('subtitles', 'eng');
                const deuTrack = videoModelMock.getTextTrack('subtitles', 'deu');
                expect(deuTrack.mode).toBe(defaultMode);
                expect(deuTrack.manualMode).toBe('showing');
                expect(deuTrack.default).toBe(true);
                expect(engTrack.mode).toBe('hidden');
                expect(engTrack.manualMode).toBe('hidden');
            });
        });

        it('adds the caption data of the track info to the new track', () => {
            addTrackInfo({ captionData: [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }] });

            textTracks.createTracks();
            textTracks.updateTextTrackWindow(0, true);

            const track = videoModelMock.getTextTrack('subtitles', 'eng');
            expect(track.cues.length).toBe(1);
            expect(track.cues[0].text).toBe(SUBTITLE_DATA);
        });

        it('redraws the caption container of the default track once when the video metadata is loaded', () => {
            const onResize = vi.fn();
            eventBus.on(MediaPlayerEvents.CAPTION_CONTAINER_RESIZE, onResize);
            useCaptionContainer();
            setVideoSize(1600, 900);
            addTrackInfo();
            textTracks.createTracks();
            expect(onResize).toHaveBeenCalledOnce();

            eventBus.trigger(MediaPlayerEvents.PLAYBACK_METADATA_LOADED);
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_METADATA_LOADED);

            expect(onResize).toHaveBeenCalledTimes(2);
        });

        it('does not redraw the caption container when the video metadata of a default track dash.js does not render is loaded', () => {
            const onResize = vi.fn();
            eventBus.on(MediaPlayerEvents.CAPTION_CONTAINER_RESIZE, onResize);
            useCaptionContainer();
            setVideoSize(1600, 900);
            addTrackInfo({ isTTML: false });
            textTracks.createTracks();

            eventBus.trigger(MediaPlayerEvents.PLAYBACK_METADATA_LOADED);

            expect(onResize).not.toHaveBeenCalled();
        });
    });

    describe('getTrackIdxForId', () => {
        [
            { id: 'eng', idx: 0 },
            { id: 'deu', idx: 1 },
            { id: 'fra', idx: -1 }
        ].forEach(({ id, idx }) => {
            it(`returns ${idx} for the track id ${id}`, () => {
                addTrackInfo({ index: 0, id: 'eng' });
                addTrackInfo({ index: 1, id: 'deu', defaultTrack: false });
                textTracks.createTracks();

                expect(textTracks.getTrackIdxForId(id)).toBe(idx);
            });
        });
    });

    describe('getCurrentTextTrackInfo', () => {
        it('returns the info of the selected track', () => {
            addTrackInfo({ index: 0, id: 'eng', defaultTrack: false });
            addTrackInfo({ index: 1, id: 'deu', defaultTrack: true });
            textTracks.createTracks();

            expect(textTracks.getCurrentTextTrackInfo().id).toBe('deu');
            expect(textTracks.getTextTrackInfos().map((info) => info.id)).toEqual(['eng', 'deu']);
        });

        it('returns undefined when no track is selected', () => {
            addTrackInfo({ defaultTrack: false });
            textTracks.createTracks();

            expect(textTracks.getCurrentTextTrackInfo()).toBeUndefined();
        });
    });

    describe('setModeForTrackIdx', () => {
        it('sets the mode and the manual mode of the track', () => {
            addTrackInfo();
            textTracks.createTracks();
            const track = videoModelMock.getTextTrack('subtitles', 'eng');

            textTracks.setModeForTrackIdx(0, 'disabled');

            expect(track.mode).toBe('disabled');
            expect(track.manualMode).toBe('disabled');
        });

        it('ignores an unknown track index', () => {
            addTrackInfo();
            textTracks.createTracks();
            const track = videoModelMock.getTextTrack('subtitles', 'eng');

            textTracks.setModeForTrackIdx(3, 'disabled');

            expect(track.mode).toBe('showing');
            expect(track.manualMode).toBe('showing');
        });
    });

    describe('setCurrentTrackIdx', () => {
        function addTwoTracks(deuInfo = {}) {
            addTrackInfo({ index: 0, id: 'eng' });
            addTrackInfo({ index: 1, id: 'deu', defaultTrack: false, ...deuInfo });
            textTracks.createTracks();
        }

        it('does not clear the caption container when the selected track is selected again', () => {
            const container = useCaptionContainer();
            addTwoTracks();
            container.appendChild(document.createElement('div'));

            textTracks.setCurrentTrackIdx(0);

            expect(container.childNodes.length).toBe(1);
        });

        it('clears the caption container when another track is selected', () => {
            const container = useCaptionContainer();
            addTwoTracks();
            container.appendChild(document.createElement('div'));
            container.appendChild(document.createElement('div'));

            textTracks.setCurrentTrackIdx(1);

            expect(textTracks.getCurrentTrackIdx()).toBe(1);
            expect(container.childNodes.length).toBe(0);
        });

        describe('native cue style', () => {
            function getNativeCueStyleRules() {
                return Array.from(document.getElementById('native-cue-style').sheet.cssRules);
            }

            [
                { title: 'the id of the video element', setUp: (video) => video.id = 'player', selector: '#player::cue' },
                { title: 'the class of the video element', setUp: (video) => video.className = 'player-video', selector: '.player-video::cue' },
                { title: 'the video type', setUp: () => {}, selector: 'video::cue' }
            ].forEach(({ title, setUp, selector }) => {
                it(`hides the native cues of a track dash.js renders with a style rule for ${title}`, () => {
                    setUp(videoModelMock.getElement());
                    useCaptionContainer();

                    addTwoTracks();

                    const rules = getNativeCueStyleRules();
                    expect(rules.length).toBe(1);
                    expect(rules[0].selectorText).toBe(selector);
                    expect(rules[0].style.backgroundColor).toBe('transparent');
                });
            });

            it('logs the error and adds no rule when the selector is invalid', () => {
                videoModelMock.getElement().id = '1-invalid';
                useCaptionContainer();

                addTwoTracks();

                expect(getNativeCueStyleRules().length).toBe(0);
                expect(logger.info).toHaveBeenCalledOnce();
            });

            it('adds no rule when there is no video element', () => {
                vi.spyOn(videoModelMock, 'getElement').mockReturnValue(null);
                useCaptionContainer();

                addTwoTracks();

                expect(getNativeCueStyleRules().length).toBe(0);
            });

            it('does not add the style a second time when another track dash.js renders is selected', () => {
                useCaptionContainer();
                addTwoTracks();

                textTracks.setCurrentTrackIdx(1);

                expect(document.querySelectorAll('#native-cue-style').length).toBe(1);
                expect(getNativeCueStyleRules().length).toBe(1);
            });

            [
                { title: 'a track dash.js does not render is selected', idx: 1 },
                { title: 'subtitles are turned off', idx: -1 }
            ].forEach(({ title, idx }) => {
                it(`removes the style when ${title}`, () => {
                    useCaptionContainer();
                    addTwoTracks({ isTTML: false });
                    expect(document.getElementById('native-cue-style')).not.toBeNull();

                    textTracks.setCurrentTrackIdx(idx);

                    expect(document.getElementById('native-cue-style')).toBeNull();
                });
            });
        });

        describe('caption container size', () => {
            [
                { title: 'letterboxes a wide video', video: [1600, 900], offset: [0, 0], box: [0, 75, 800, 450] },
                { title: 'pillarboxes a tall video', video: [600, 800], offset: [0, 0], box: [175, 0, 450, 600] },
                { title: 'adds the offset of the video element', video: [1600, 900], offset: [10, 20], box: [10, 95, 800, 450] }
            ].forEach(({ title, video, offset, box }) => {
                it(`${title} when a track dash.js renders is selected`, () => {
                    const onResize = vi.fn();
                    eventBus.on(MediaPlayerEvents.CAPTION_CONTAINER_RESIZE, onResize);
                    const container = useCaptionContainer();
                    setVideoSize(...video);
                    vi.spyOn(videoModelMock, 'getVideoRelativeOffsetLeft').mockReturnValue(offset[0]);
                    vi.spyOn(videoModelMock, 'getVideoRelativeOffsetTop').mockReturnValue(offset[1]);
                    addTrackInfo();

                    textTracks.createTracks();

                    expect(getContainerBox(container)).toEqual(box);
                    expect(onResize).toHaveBeenCalledOnce();
                });
            });

            it('does not size the caption container when the video size is not known yet', () => {
                const onResize = vi.fn();
                eventBus.on(MediaPlayerEvents.CAPTION_CONTAINER_RESIZE, onResize);
                const container = useCaptionContainer();
                setVideoSize(0, 0);
                addTrackInfo();

                textTracks.createTracks();

                expect(container.style.width).toBe('');
                expect(onResize).not.toHaveBeenCalled();
            });

            it('does not dispatch CAPTION_CONTAINER_RESIZE when the TTML rendering div has no style', () => {
                const onResize = vi.fn();
                eventBus.on(MediaPlayerEvents.CAPTION_CONTAINER_RESIZE, onResize);
                videoModelMock.getTTMLRenderingDiv = () => ({});
                setVideoSize(1600, 900);
                addTrackInfo();

                textTracks.createTracks();

                expect(onResize).not.toHaveBeenCalled();
            });

            it('observes the video element and redraws the caption container when it is resized', () => {
                const container = useCaptionContainer();
                setVideoSize(1600, 900);
                addTrackInfo();
                textTracks.createTracks();
                expect(resizeObservers[0].observe).toHaveBeenCalledWith(videoModelMock.getElement());

                videoModelMock.setClientWidth(400);
                resizeObservers[0].callback();

                expect(getContainerBox(container)).toEqual([0, 187.5, 400, 225]);
            });

            it('stops observing the video element when the text tracks are deleted', () => {
                useCaptionContainer();
                setVideoSize(1600, 900);
                addTrackInfo();
                textTracks.createTracks();

                textTracks.deleteAllTextTracks();

                expect(resizeObservers[0].unobserve).toHaveBeenCalledWith(videoModelMock.getElement());
            });

            describe('without ResizeObserver', () => {
                let onResize;
                let container;

                beforeEach(() => {
                    vi.stubGlobal('ResizeObserver', undefined);
                    vi.useFakeTimers();
                    onResize = vi.fn();
                    eventBus.on(MediaPlayerEvents.CAPTION_CONTAINER_RESIZE, onResize);
                    container = useCaptionContainer();
                    setVideoSize(1600, 900);
                    addTrackInfo({ index: 0, id: 'eng' });
                    addTrackInfo({ index: 1, id: 'deu', defaultTrack: false });
                    textTracks.createTracks();
                });

                it('checks the video size every 500 ms and redraws the caption container when it has changed', () => {
                    videoModelMock.setClientWidth(400);

                    vi.advanceTimersByTime(499);
                    expect(container.style.width).toBe('800px');

                    vi.advanceTimersByTime(1);
                    expect(getContainerBox(container)).toEqual([0, 187.5, 400, 225]);
                    expect(onResize).toHaveBeenCalledTimes(2);
                });

                it('does not redraw the caption container when the video size has not changed', () => {
                    vi.advanceTimersByTime(2000);

                    expect(onResize).toHaveBeenCalledOnce();
                });

                [
                    { title: 'subtitles are turned off', act: () => textTracks.setCurrentTrackIdx(-1) },
                    { title: 'the text tracks are deleted', act: () => textTracks.deleteAllTextTracks() }
                ].forEach(({ title, act }) => {
                    it(`stops checking the video size when ${title}`, () => {
                        act();
                        videoModelMock.setClientWidth(400);

                        vi.advanceTimersByTime(2000);

                        expect(container.style.width).toBe('800px');
                        expect(vi.getTimerCount()).toBe(0);
                    });
                });

                it('replaces the check of the previous track when another track is selected', () => {
                    textTracks.setCurrentTrackIdx(1);

                    expect(vi.getTimerCount()).toBe(1);
                });
            });
        });
    });

    describe('updateTextTrackWindow with other settings and tracks', () => {
        it('only updates the embedded tracks when custom WebVTT rendering is enabled', () => {
            settings.update({ streaming: { text: { webvtt: { customRenderingEnabled: true } } } });
            addTrackInfo({ index: 0, id: 'eng', isTTML: false });
            addTrackInfo({ index: 1, kind: 'captions', id: 'cc', defaultTrack: false, isTTML: false, isEmbedded: true });
            textTracks.createTracks();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: 'WebVTT cue', start: 0, end: 2 }]);
            textTracks.addCaptions(1, 0, [{ type: 'noHtml', data: 'Embedded cue', start: 0, end: 2 }]);

            textTracks.updateTextTrackWindow(0, true);

            expect(videoModelMock.getTextTrack('subtitles', 'eng').cues.length).toBe(0);
            expect(videoModelMock.getTextTrack('captions', 'cc').cues[0].text).toBe('Embedded cue');
        });

        [
            { playbackRate: 1, texts: ['Cue at 32s', 'Cue at 45s', 'Cue at 65s'] },
            { playbackRate: 2, texts: ['Cue at 45s'] },
            // An unknown playback rate is treated as normal speed
            { playbackRate: 0, texts: ['Cue at 32s', 'Cue at 45s', 'Cue at 65s'] },
            { playbackRate: 0.5, texts: ['Cue at 12s', 'Cue at 32s', 'Cue at 45s', 'Cue at 65s', 'Cue at 85s'] }
        ].forEach(({ playbackRate, texts }) => {
            it(`scales the cue window by the playback rate ${playbackRate}`, () => {
                videoModelMock.playbackRate = playbackRate;
                const track = addEnglishTrack();
                textTracks.addCaptions(0, 0, [
                    { type: 'noHtml', data: 'Cue at 2s', start: 2, end: 4 },
                    { type: 'noHtml', data: 'Cue at 12s', start: 12, end: 14 },
                    { type: 'noHtml', data: 'Cue at 32s', start: 32, end: 34 },
                    { type: 'noHtml', data: 'Cue at 45s', start: 45, end: 47 },
                    { type: 'noHtml', data: 'Cue at 65s', start: 65, end: 67 },
                    { type: 'noHtml', data: 'Cue at 85s', start: 85, end: 87 },
                    { type: 'noHtml', data: 'Cue at 95s', start: 95, end: 97 }
                ]);

                textTracks.updateTextTrackWindow(50, true);

                expect(Array.from(track.cues).map((cue) => cue.text)).toEqual(texts);
            });
        });

        it('adds no cues to a disabled track and adds them again once it is enabled', () => {
            const track = addEnglishTrack();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            textTracks.setModeForTrackIdx(0, 'disabled');

            textTracks.updateTextTrackWindow(0, true);

            expect(track.cues).toBeNull();

            textTracks.setModeForTrackIdx(0, 'hidden');

            expect(track.cues.length).toBe(0);

            textTracks.updateTextTrackWindow(0, true);

            expect(track.cues.length).toBe(1);
        });

        [
            { title: 'captions were added', act: () => textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: 'New cue', start: 2, end: 4 }]) },
            { title: 'the cue window was invalidated', act: () => textTracks.invalidateCueWindow() }
        ].forEach(({ title, act }) => {
            it(`updates the TextTrack within the pruning interval when ${title}`, () => {
                const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(0);
                const track = addEnglishTrack();
                textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
                textTracks.updateTextTrackWindow(0);
                track.removeCue(track.cues[0]);
                nowSpy.mockReturnValue(1000);

                act();
                textTracks.updateTextTrackWindow(0);

                expect(track.cues.length).toBeGreaterThan(0);
                expect(track.cues[0].text).toBe(SUBTITLE_DATA);
            });
        });

        it('skips a track info that has no native TextTrack', () => {
            const track = addEnglishTrack();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            // Added after createTracks, so no native TextTrack exists for it
            addTrackInfo({ index: 1, id: 'deu', defaultTrack: false });

            textTracks.updateTextTrackWindow(0, true);

            expect(track.cues.length).toBe(1);
        });
    });

    describe('addCaptions with invalid input', () => {
        [
            { title: 'undefined', captionData: undefined },
            { title: 'not an array', captionData: 'caption' },
            { title: 'empty', captionData: [] }
        ].forEach(({ title, captionData }) => {
            it(`adds nothing when the caption data is ${title}`, () => {
                const track = addEnglishTrack();

                textTracks.addCaptions(0, 0, captionData);
                textTracks.updateTextTrackWindow(0, true);

                expect(track.cues.length).toBe(0);
                expect(logger.error).not.toHaveBeenCalled();
            });
        });

        it('adds nothing when the track index is unknown', () => {
            const track = addEnglishTrack();

            textTracks.addCaptions(5, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            textTracks.updateTextTrackWindow(0, true);

            expect(track.cues.length).toBe(0);
            expect(logger.error).not.toHaveBeenCalled();
        });

        [
            { title: 'has no start time', item: { type: 'noHtml', data: SUBTITLE_DATA, start: NaN, end: 2 } },
            { title: 'has no end time', item: { type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: NaN } },
            { title: 'is not HTML and has no data', item: { type: 'noHtml', start: 0, end: 2 } }
        ].forEach(({ title, item }) => {
            it(`logs an error and skips a caption that ${title}`, () => {
                const track = addEnglishTrack();

                textTracks.addCaptions(0, 0, [item]);
                textTracks.updateTextTrackWindow(0, true);

                expect(track.cues.length).toBe(0);
                expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Impossible to display subtitles'));
            });
        });

        it('logs an error and skips an HTML caption when no TTML rendering div is attached', () => {
            videoModelMock.getTTMLRenderingDiv = () => null;
            const track = addEnglishTrack();

            textTracks.addCaptions(0, 0, [{ type: 'html', cueID: 'cue-1', start: 0, end: 2, cueHTMLElement: document.createElement('div') }]);
            textTracks.updateTextTrackWindow(0, true);

            expect(track.cues.length).toBe(0);
            expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('attachTTMLRenderingDiv'));
        });
    });

    describe('addCaptions with non-HTML cues', () => {
        it('applies the styles of the caption to the cue', () => {
            const track = addEnglishTrack();
            const styles = {
                align: 'left',
                line: 2,
                lineAlign: 'center',
                snapToLines: false,
                position: 30,
                positionAlign: 'line-left',
                size: 50
            };

            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2, styles }]);
            textTracks.updateTextTrackWindow(0, true);

            const cue = track.cues[0];
            Object.entries(styles).forEach(([property, value]) => {
                expect(cue[property]).toBe(value);
            });
        });

        it('logs the error and keeps the default of the remaining styles when a style is invalid', () => {
            const track = addEnglishTrack();

            // The position must be between 0 and 100, the cue throws for other values
            textTracks.addCaptions(0, 0, [{
                type: 'noHtml',
                data: SUBTITLE_DATA,
                start: 0,
                end: 2,
                styles: { align: 'left', position: 150, size: 50 }
            }]);
            textTracks.updateTextTrackWindow(0, true);

            const cue = track.cues[0];
            expect(logger.error).toHaveBeenCalledOnce();
            expect(cue.align).toBe('left');
            expect(cue.position).toBe('auto');
            expect(cue.size).toBe(100);
        });

        [
            { mode: 'showing', dispatched: true },
            { mode: 'hidden', dispatched: false }
        ].forEach(({ mode, dispatched }) => {
            it(`${dispatched ? 'dispatches' : 'does not dispatch'} CAPTION_RENDERED when a cue of a ${mode} track enters`, () => {
                const onCaptionRendered = vi.fn();
                eventBus.on(MediaPlayerEvents.CAPTION_RENDERED, onCaptionRendered);
                const track = addEnglishTrack();
                textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
                textTracks.updateTextTrackWindow(0, true);
                textTracks.setModeForTrackIdx(0, mode);

                track.cues[0].onenter();

                if (dispatched) {
                    expect(onCaptionRendered).toHaveBeenCalledWith(expect.objectContaining({ currentTrackIdx: 0 }));
                } else {
                    expect(onCaptionRendered).not.toHaveBeenCalled();
                }
            });
        });

        [
            { title: 'merges cues separated by a gap shorter than 0.1 s', second: [6.05, 8], expected: [[4, 8]] },
            { title: 'merges a cue that precedes an existing cue', second: [2, 4], expected: [[2, 6]] },
            { title: 'does not merge cues separated by a larger gap', second: [6.2, 8], expected: [[4, 6], [6.2, 8]] }
        ].forEach(({ title, second, expected }) => {
            it(`${title} when extendSegmentedCues is enabled`, () => {
                const track = addEnglishTrack();
                textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: 'Same text', start: 4, end: 6 }]);

                textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: 'Same text', start: second[0], end: second[1] }]);
                textTracks.updateTextTrackWindow(0, true);

                expect(Array.from(track.cues).map((cue) => [cue.startTime, cue.endTime])).toEqual(expected);
            });
        });
    });

    describe('HTML captions', () => {
        const TTML = '<?xml version="1.0" encoding="UTF-8"?>' +
            '<tt xmlns="http://www.w3.org/ns/ttml" xml:lang="en"><body><div>' +
            '<p begin="0s" end="2s">First caption</p><p begin="2s" end="4s">Second caption</p>' +
            '</div></body></tt>';

        let container;
        let track;
        let onCaptionRendered;

        function makeIsdItem(cueID, start, end) {
            return { type: 'html', cueID, start, end, isd: generateISD(fromXML(TTML), start) };
        }

        function makeElementItem(cueID, start, end) {
            const cueHTMLElement = document.createElement('div');
            cueHTMLElement.id = cueID;
            cueHTMLElement.textContent = 'Element caption';
            return { type: 'html', cueID, start, end, cueHTMLElement };
        }

        function addCuesAndGetThem(items) {
            textTracks.addCaptions(0, 0, items);
            textTracks.updateTextTrackWindow(0, true);
            return Array.from(track.cues);
        }

        function setUpTrack() {
            container = useCaptionContainer();
            setVideoSize(1600, 900);
            onCaptionRendered = vi.fn();
            eventBus.on(MediaPlayerEvents.CAPTION_RENDERED, onCaptionRendered);
            track = addEnglishTrack();
        }

        it('positions the caption container at the video box when captions are added', () => {
            setUpTrack();
            container.style.left = '999px';

            textTracks.addCaptions(0, 0, [makeElementItem('cue-1', 0, 2)]);

            expect(getContainerBox(container)).toEqual([0, 75, 800, 450]);
        });

        it('appends the cue element to the caption container when a cue without isd enters', () => {
            setUpTrack();
            const [cue] = addCuesAndGetThem([makeElementItem('cue-1', 0, 2)]);

            cue.onenter();

            expect(container.childNodes.length).toBe(1);
            expect(container.firstChild).toBe(cue.cueHTMLElement);
            expect(onCaptionRendered).toHaveBeenCalledWith(
                expect.objectContaining({ captionDiv: cue.cueHTMLElement, currentTrackIdx: 0 })
            );
        });

        it('does not render a cue that enters when the track is not showing', () => {
            setUpTrack();
            const [cue] = addCuesAndGetThem([makeElementItem('cue-1', 0, 2)]);
            textTracks.setModeForTrackIdx(0, 'hidden');

            cue.onenter();

            expect(container.childNodes.length).toBe(0);
            expect(onCaptionRendered).not.toHaveBeenCalled();
        });

        it('removes all elements of the cue from the caption container when the cue exits', () => {
            setUpTrack();
            const [cue] = addCuesAndGetThem([makeElementItem('cue-1', 0, 2)]);
            const otherElement = document.createElement('div');
            otherElement.id = 'cue-2';
            const duplicateElement = document.createElement('div');
            duplicateElement.id = 'cue-1';
            cue.onenter();
            container.appendChild(duplicateElement);
            container.appendChild(otherElement);

            cue.onexit();

            expect(Array.from(container.childNodes)).toEqual([otherElement]);
        });

        it('removes the element of a deleted cue from the caption container', () => {
            setUpTrack();
            const [cue] = addCuesAndGetThem([makeElementItem('cue-1', 0, 2)]);
            cue.onenter();

            textTracks.deleteCuesFromTrackIdx(0, 0, 5);

            expect(container.childNodes.length).toBe(0);
            expect(track.cues.length).toBe(0);
        });

        describe('with isd', () => {
            const TT_NAMESPACES = 'xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling" ' +
                'xmlns:itts="http://www.w3.org/ns/ttml/profile/imsc1#styling" ' +
                'xmlns:smpte="http://www.smpte-ra.org/schemas/2052-1/2010/smpte-tt"';

            let frameCallbacks;

            function runAnimationFrames() {
                const callbacks = frameCallbacks;
                frameCallbacks = [];
                callbacks.forEach((callback) => callback());
            }

            function makeTtmlIsdItem(ttml, cueID, start, end, extra = {}) {
                return { type: 'html', cueID, start, end, isd: generateISD(fromXML(ttml), start), ...extra };
            }

            // Lets the cues enter one after the other, each rendered in its own animation frame
            function enterAndRender(cues) {
                cues.forEach((cue) => {
                    cue.onenter();
                    runAnimationFrames();
                });
            }

            function findElementWithText(text) {
                return Array.from(container.querySelectorAll('span')).find((span) => span.textContent === text);
            }

            beforeEach(() => {
                frameCallbacks = [];
                vi.stubGlobal('requestAnimationFrame', (callback) => frameCallbacks.push(callback));
            });

            it('renders the isd in the next animation frame when the cue enters', () => {
                setUpTrack();
                const [cue] = addCuesAndGetThem([makeIsdItem('cue-1', 0, 2)]);

                cue.onenter();

                expect(container.childNodes.length).toBe(0);

                runAnimationFrames();

                const finalCue = container.firstChild;
                expect(container.childNodes.length).toBe(1);
                expect(finalCue.id).toBe('cue-1');
                expect(finalCue.textContent).toBe('First caption');
                expect(onCaptionRendered).toHaveBeenCalledWith(
                    expect.objectContaining({ captionDiv: finalCue, currentTrackIdx: 0 })
                );
            });

            it('renders the isd with the size of the caption container', () => {
                setUpTrack();
                const [cue] = addCuesAndGetThem([makeIsdItem('cue-1', 0, 2)]);

                enterAndRender([cue]);

                // The root element of the rendered isd
                const root = container.firstChild.firstChild;
                expect(root.style.width).toBe(container.clientWidth + 'px');
                expect(root.style.height).toBe(container.clientHeight + 'px');
            });

            it('replaces the rendered isd when the next cue enters', () => {
                setUpTrack();
                const cues = addCuesAndGetThem([makeIsdItem('cue-1', 0, 2), makeIsdItem('cue-2', 2, 4)]);

                enterAndRender(cues);

                expect(container.childNodes.length).toBe(1);
                expect(container.firstChild.id).toBe('cue-2');
                expect(container.firstChild.textContent).toBe('Second caption');
            });

            [
                { displayForcedOnlyMode: true, visibility: 'hidden' },
                { displayForcedOnlyMode: false, visibility: 'visible' }
            ].forEach(({ displayForcedOnlyMode, visibility }) => {
                it(`shows content that is not forced as ${visibility} when displayForcedOnlyMode is ${displayForcedOnlyMode}`, () => {
                    settings.update({ streaming: { text: { imsc: { displayForcedOnlyMode } } } });
                    const ttml = `<tt ${TT_NAMESPACES}><body><div>` +
                        '<p begin="0s" end="2s"><span>Not forced</span> <span itts:forcedDisplay="true">Forced</span></p>' +
                        '</div></body></tt>';
                    setUpTrack();
                    const [cue] = addCuesAndGetThem([makeTtmlIsdItem(ttml, 'cue-1', 0, 2)]);

                    enterAndRender([cue]);

                    expect(getComputedStyle(findElementWithText('Not forced')).visibility).toBe(visibility);
                    expect(getComputedStyle(findElementWithText('Forced')).visibility).toBe('visible');
                });
            });

            // Roll-up moves the lines of the previous rendering up, which needs the state of the previous rendering
            [
                { enableRollUp: true, rolledUp: true },
                { enableRollUp: false, rolledUp: false }
            ].forEach(({ enableRollUp, rolledUp }) => {
                it(`${rolledUp ? 'rolls up' : 'does not roll up'} the lines of the previous cue when enableRollUp is ${enableRollUp}`, () => {
                    settings.update({ streaming: { text: { imsc: { enableRollUp } } } });
                    const ttml = `<tt ${TT_NAMESPACES}>` +
                        '<head><layout><region xml:id="r1" tts:origin="10% 10%" tts:extent="80% 80%" tts:displayAlign="after"/></layout></head>' +
                        '<body region="r1"><div>' +
                        '<p begin="0s" end="4s">Line one</p><p begin="2s" end="4s">Line two</p>' +
                        '</div></body></tt>';
                    setUpTrack();
                    const cues = addCuesAndGetThem([
                        makeTtmlIsdItem(ttml, 'cue-1', 0, 2),
                        makeTtmlIsdItem(ttml, 'cue-2', 2, 4)
                    ]);

                    enterAndRender(cues);

                    const rolledUpElement = Array.from(container.querySelectorAll('div'))
                        .find((element) => element.style.transform.startsWith('translateY'));
                    expect(container.firstChild.id).toBe('cue-2');
                    expect(rolledUpElement !== undefined).toBe(rolledUp);
                });
            });

            it('does not roll up the lines of a cue that is rendered first', () => {
                settings.update({ streaming: { text: { imsc: { enableRollUp: true } } } });
                const ttml = `<tt ${TT_NAMESPACES}>` +
                    '<head><layout><region xml:id="r1" tts:origin="10% 10%" tts:extent="80% 80%" tts:displayAlign="after"/></layout></head>' +
                    '<body region="r1"><div>' +
                    '<p begin="0s" end="4s">Line one</p><p begin="2s" end="4s">Line two</p>' +
                    '</div></body></tt>';
                setUpTrack();
                const [, secondCue] = addCuesAndGetThem([
                    makeTtmlIsdItem(ttml, 'cue-1', 0, 2),
                    makeTtmlIsdItem(ttml, 'cue-2', 2, 4)
                ]);

                enterAndRender([secondCue]);

                const rolledUpElement = Array.from(container.querySelectorAll('div'))
                    .find((element) => element.style.transform.startsWith('translateY'));
                expect(rolledUpElement).toBeUndefined();
            });

            it('renders the valid elements of an isd that the renderer reports an error for', () => {
                setUpTrack();
                const item = makeIsdItem('cue-1', 0, 2);
                // imsc reports "Error processing ISD element kind" for an element it cannot render and skips it
                item.isd.contents[0].contents.push({ kind: 'unknown', styleAttrs: {}, contents: [] });
                const [cue] = addCuesAndGetThem([item]);

                enterAndRender([cue]);

                expect(container.firstChild.textContent).toBe('First caption');
                // Current behaviour, not the intended one (#5265): imsc expects an error handler object with an error
                // method, dash.js passes a function, so the errors of the renderer are never logged
                expect(logger.info).not.toHaveBeenCalled();
            });

            [
                {
                    title: 'an IMSC 1 image URN from the images of the cue',
                    background: 'urn:mpeg:14496-30:subs:2',
                    expected: 'data:image/png;base64,' + btoa('second image')
                },
                {
                    title: 'a SMPTE image reference from the embedded images of the cue',
                    background: '#image-1',
                    expected: 'data:image/png;base64,ZW1iZWRkZWQ='
                }
            ].forEach(({ title, background, expected }) => {
                it(`renders the image of ${title}`, () => {
                    const ttml = `<tt ${TT_NAMESPACES}><body>` +
                        `<div begin="0s" end="2s" smpte:backgroundImage="${background}"/>` +
                        '</body></tt>';
                    setUpTrack();
                    const [cue] = addCuesAndGetThem([makeTtmlIsdItem(ttml, 'cue-1', 0, 2, {
                        images: ['first image', 'second image'],
                        embeddedImages: { 'image-1': 'ZW1iZWRkZWQ=' }
                    })]);

                    enterAndRender([cue]);

                    const images = container.querySelectorAll('img');
                    expect(images.length).toBe(1);
                    expect(images[0].getAttribute('src')).toBe(expected);
                });
            });
        });

        // The window has the method as own property in browsers that implement it
        const canRemoveRequestAnimationFrame = Object.getOwnPropertyDescriptor(window, 'requestAnimationFrame')?.configurable === true;

        it.skipIf(!canRemoveRequestAnimationFrame)('renders the isd at once when the browser has no requestAnimationFrame', () => {
            const descriptor = Object.getOwnPropertyDescriptor(window, 'requestAnimationFrame');
            delete window.requestAnimationFrame;
            cleanups.push(() => Object.defineProperty(window, 'requestAnimationFrame', descriptor));
            textTracks = createUnderTest();
            setUpTrack();
            const [cue] = addCuesAndGetThem([makeIsdItem('cue-1', 0, 2)]);

            cue.onenter();

            expect(container.childNodes.length).toBe(1);
            expect(container.firstChild.id).toBe('cue-1');
            expect(container.firstChild.textContent).toBe('First caption');
        });

        [
            {
                title: 'an IMSC 1 image URN',
                src: 'urn:mpeg:14496-30:subs:2',
                expected: 'data:image/png;base64,' + btoa('second image')
            },
            { title: 'a SMPTE image reference', src: '#image-1', expected: 'data:image/png;base64,ZW1iZWRkZWQ=' },
            { title: 'any other source', src: 'https://example.com/image.png', expected: 'https://example.com/image.png' }
        ].forEach(({ title, src, expected }) => {
            it(`resolves the source of ${title} in the isd`, () => {
                setUpTrack();
                const image = { kind: 'image', src };
                const text = { kind: 'span', contents: [{ kind: 'text' }] };

                textTracks.addCaptions(0, 0, [{
                    type: 'html',
                    cueID: 'cue-1',
                    start: 0,
                    end: 2,
                    images: ['first image', 'second image'],
                    embeddedImages: { 'image-1': 'ZW1iZWRkZWQ=' },
                    isd: { contents: [{ kind: 'div', contents: [image, text] }] }
                }]);

                expect(image.src).toBe(expected);
                expect(text.src).toBeUndefined();
            });
        });
    });

    describe('CEA-608 caption scaling', () => {
        // Video box of a 1600x900 video in the 800x600 element, reduced to the 608 safe area of 420x360 px,
        // so a cell of the 32x15 grid is 13.125x24 px
        const CELL_WIDTH = 13.125;
        const CELL_HEIGHT = 24;

        let container;
        let track;

        function makeCea608Item(html, { cueID = 'cue-1', fontSize = { bodyStyle: ['%', 90] }, lineHeight = {}, linePadding = {}, isFromCEA608 = true } = {}) {
            const cueHTMLElement = document.createElement('div');
            cueHTMLElement.id = cueID;
            cueHTMLElement.innerHTML = html;
            return { type: 'html', start: 0, end: 2, cueHTMLElement, cueID, cellResolution: [32, 15], isFromCEA608, fontSize, lineHeight, linePadding };
        }

        // Adds the caption and lets its cue enter, which appends it to the caption container and scales it
        function enterCaption(item) {
            textTracks.addCaptions(0, 0, [item]);
            textTracks.updateTextTrackWindow(0, true);
            const cue = track.cues[0];
            cue.onenter();
            return cue;
        }

        beforeEach(() => {
            container = useCaptionContainer();
            setVideoSize(1600, 900);
            addTrackInfo({ kind: 'captions', id: 'cc', isTTML: false, isEmbedded: true });
            textTracks.createTracks();
            track = videoModelMock.getTextTrack('captions', 'cc');
        });

        it('sizes the caption container to the 608 safe area when the first CEA-608 caption of the selected track is added', () => {
            const onResize = vi.fn();
            eventBus.on(MediaPlayerEvents.CAPTION_CONTAINER_RESIZE, onResize);

            textTracks.addCaptions(0, 0, [makeCea608Item('<span>Caption</span>')]);

            const [left, top, width, height] = getContainerBox(container);
            expect(left).toBeCloseTo(190);
            expect(top).toBeCloseTo(120);
            expect(width).toBeCloseTo(420);
            expect(height).toBeCloseTo(360);
            expect(onResize).toHaveBeenCalledOnce();
        });

        it('does not resize the caption container for CEA-608 captions of a track that is not selected', () => {
            textTracks.deleteAllTextTracks();
            addTrackInfo({ index: 0, kind: 'captions', id: 'cc', isTTML: false, isEmbedded: true });
            addTrackInfo({ index: 1, kind: 'captions', id: 'cc3', defaultTrack: false, isTTML: false, isEmbedded: true });
            textTracks.createTracks();
            const onResize = vi.fn();
            eventBus.on(MediaPlayerEvents.CAPTION_CONTAINER_RESIZE, onResize);

            textTracks.addCaptions(1, 0, [makeCea608Item('<span>Caption</span>')]);

            expect(onResize).not.toHaveBeenCalled();
            expect(videoModelMock.getTextTrack('captions', 'cc3').isFromCEA608).toBe(true);
        });

        [
            { title: 'a percentage', fontSize: { bodyStyle: ['%', 90] }, className: 'bodyStyle', expected: 0.9 * CELL_HEIGHT },
            { title: 'cells', fontSize: { bodyStyle: ['c', 1] }, className: 'bodyStyle', expected: CELL_HEIGHT },
            { title: 'the default font size', fontSize: { defaultFontSize: ['%', 50] }, className: 'paragraph', expected: 0.5 * CELL_HEIGHT }
        ].forEach(({ title, fontSize, className, expected }) => {
            it(`scales the font size given in ${title} to the cell height`, () => {
                const cue = enterCaption(makeCea608Item(`<div class="${className}" style="font-size: 10px;">Caption</div>`, { fontSize }));

                const element = cue.cueHTMLElement.getElementsByClassName(className)[0];
                expect(parseFloat(element.style.fontSize)).toBeCloseTo(expected);
            });
        });

        it('scales the line padding to the cell width', () => {
            const cue = enterCaption(makeCea608Item(
                '<span class="spanPadding" style="padding-left: 2px; padding-right: 2px;">Caption</span>',
                { linePadding: { bodyStyle: 0.5 } }
            ));

            const span = cue.cueHTMLElement.getElementsByClassName('spanPadding')[0];
            expect(parseFloat(span.style.paddingLeft)).toBeCloseTo(0.5 * CELL_WIDTH);
            expect(parseFloat(span.style.paddingRight)).toBeCloseTo(0.5 * CELL_WIDTH);
        });

        [
            { title: 'a percentage', fontSize: { bodyStyle: ['%', 90] }, lineHeight: { bodyStyle: ['%', 125] }, expected: 1.25 * CELL_HEIGHT },
            { title: 'cells', fontSize: { bodyStyle: ['c', 1] }, lineHeight: { bodyStyle: ['c', 2] }, expected: 2 * CELL_HEIGHT },
            // Current behaviour: the line height is only scaled together with a font size
            { title: 'a percentage without font size', fontSize: null, lineHeight: { bodyStyle: ['%', 125] }, expected: 10 }
        ].forEach(({ title, fontSize, lineHeight, expected }) => {
            it(`scales the line height given in ${title} to ${expected} px`, () => {
                const cue = enterCaption(makeCea608Item(
                    '<div class="bodyStyle" style="line-height: 10px;">Caption</div>',
                    { fontSize, lineHeight }
                ));

                const element = cue.cueHTMLElement.getElementsByClassName('bodyStyle')[0];
                expect(parseFloat(element.style.lineHeight)).toBeCloseTo(expected);
            });
        });

        [
            { title: 'its only row', rows: '<span>ABCDEFGH</span>', columns: 8 },
            { title: 'its widest row when it is the last one', rows: '<span>ABC</span><br><span>ABCDEFGH</span>', columns: 8 },
            { title: 'its widest row when it is the first one', rows: '<span>ABCDEFGH</span><br><span>AB</span><br><span>A</span><span>BC</span>', columns: 8 }
        ].forEach(({ title, rows, columns }) => {
            it(`stretches the caption to the grid columns of ${title}`, () => {
                const cue = enterCaption(makeCea608Item(`<div class="cueUniWrapper" style="display: inline-block;">${rows}</div>`));

                const wrapper = cue.cueHTMLElement.getElementsByClassName('cueUniWrapper')[0];
                const scale = parseFloat(wrapper.style.transform.match(/scaleX\(([^)]+)\)/)[1]);
                expect(wrapper.style.transformOrigin).toContain('left');
                expect(scale).toBeCloseTo(columns * CELL_WIDTH / wrapper.offsetWidth, 4);
            });
        });

        [
            { title: 'it has no text', html: '<div class="cueUniWrapper" style="display: inline-block;"></div>' },
            { title: 'it is not rendered', html: '<div class="cueUniWrapper" style="display: none;"><span>ABC</span></div>' }
        ].forEach(({ title, html }) => {
            it(`does not stretch the caption when ${title}`, () => {
                const cue = enterCaption(makeCea608Item(html));

                const wrapper = cue.cueHTMLElement.getElementsByClassName('cueUniWrapper')[0];
                expect(wrapper.style.transform).toBe('');
                expect(wrapper.style.transformOrigin).toBe('');
            });
        });

        it('does not stretch a caption that is not from CEA-608', () => {
            const cue = enterCaption(makeCea608Item(
                '<div class="cueUniWrapper" style="display: inline-block;"><span>ABC</span></div>',
                { isFromCEA608: false }
            ));

            const wrapper = cue.cueHTMLElement.getElementsByClassName('cueUniWrapper')[0];
            expect(wrapper.style.transform).toBe('');
            expect(wrapper.style.transformOrigin).toBe('');
        });

        it('scales the active cues again when the video element is resized', () => {
            const cue = enterCaption(makeCea608Item('<div class="bodyStyle" style="font-size: 10px;">Caption</div>'));
            Object.defineProperty(track, 'activeCues', { value: [cue], configurable: true });
            const element = cue.cueHTMLElement.getElementsByClassName('bodyStyle')[0];
            expect(parseFloat(element.style.fontSize)).toBeCloseTo(0.9 * CELL_HEIGHT);

            // Half the width halves the video box
            videoModelMock.setClientWidth(400);
            resizeObservers[0].callback();

            expect(parseFloat(element.style.fontSize)).toBeCloseTo(0.9 * CELL_HEIGHT / 2);
        });

        it('renders an active isd cue again when the video element is resized', () => {
            vi.stubGlobal('requestAnimationFrame', (callback) => callback());
            const ttml = '<?xml version="1.0" encoding="UTF-8"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="0s" end="2s">Caption</p></div></body></tt>';
            textTracks.addCaptions(0, 0, [{ type: 'html', cueID: 'isd-cue', start: 0, end: 2, isd: generateISD(fromXML(ttml), 0) }]);
            textTracks.updateTextTrackWindow(0, true);
            const cue = track.cues[0];
            cue.onenter();
            Object.defineProperty(track, 'activeCues', { value: [cue], configurable: true });
            const firstRendering = container.firstChild;

            // Half the width halves the video box
            videoModelMock.setClientWidth(400);
            resizeObservers[0].callback();

            expect(container.childNodes.length).toBe(1);
            expect(container.firstChild).not.toBe(firstRendering);
            expect(container.firstChild.id).toBe('isd-cue');
            expect(container.firstChild.firstChild.style.width).toBe('400px');
        });
    });

    describe('manual rendering of WebVTT cues', () => {
        let vttContainer;
        let processCues;
        let track;

        function addRenderedElement(cueID) {
            const element = document.createElement('div');
            element.id = cueID;
            vttContainer.appendChild(element);
        }

        beforeEach(() => {
            vttContainer = attachToDocument(document.createElement('div'));
            videoModelMock.getVttRenderingDiv = () => vttContainer;
            processCues = vi.fn();
            vi.stubGlobal('WebVTT', { processCues });
            track = addEnglishTrack();
            videoModelMock.tracks = [track];
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
        });

        it('renders a cue once when it becomes active', () => {
            textTracks.manualCueProcessing(1);
            textTracks.manualCueProcessing(1.5);

            expect(processCues).toHaveBeenCalledOnce();
            const [win, cues, overlay, cueID] = processCues.mock.calls[0];
            expect(win).toBe(window);
            expect(cues.length).toBe(1);
            expect(cues[0].text).toBe(SUBTITLE_DATA);
            expect(overlay).toBe(vttContainer);
            expect(cueID).toBe(cues[0].cueID);
        });

        it('removes the rendered elements of a cue that is no longer active', () => {
            textTracks.manualCueProcessing(1);
            const cueID = processCues.mock.calls[0][3];
            addRenderedElement(cueID);
            addRenderedElement(cueID);
            addRenderedElement('other-cue');

            textTracks.manualCueProcessing(3);

            expect(Array.from(vttContainer.childNodes).map((element) => element.id)).toEqual(['other-cue']);
        });

        it('does not fail to remove a cue when no WebVTT rendering div is attached', () => {
            videoModelMock.getVttRenderingDiv = () => null;
            textTracks.deleteAllTextTracks();
            track = addEnglishTrack();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);
            textTracks.manualCueProcessing(1);

            expect(() => textTracks.manualCueProcessing(3)).not.toThrow();
            expect(processCues).toHaveBeenCalledWith(window, expect.any(Array), null, expect.any(String));
        });

        it('does not render cues when no track is shown manually', () => {
            textTracks.setModeForTrackIdx(0, 'hidden');

            textTracks.manualCueProcessing(1);

            expect(processCues).not.toHaveBeenCalled();
        });

        it('ignores a manually shown track that dash.js has not created', () => {
            videoModelMock.tracks = [{ manualMode: 'showing' }];

            textTracks.manualCueProcessing(1);
            textTracks.disableManualTracks();

            expect(processCues).not.toHaveBeenCalled();
        });

        it('removes the rendered elements of the active cues and renders them again later when the track is disabled', () => {
            textTracks.manualCueProcessing(1);
            addRenderedElement(processCues.mock.calls[0][3]);

            textTracks.disableManualTracks();

            expect(vttContainer.childNodes.length).toBe(0);

            textTracks.manualCueProcessing(1);

            expect(processCues).toHaveBeenCalledTimes(2);
        });

        it('does nothing on disable when no track is shown manually', () => {
            textTracks.manualCueProcessing(1);
            addRenderedElement(processCues.mock.calls[0][3]);
            textTracks.setModeForTrackIdx(0, 'hidden');

            textTracks.disableManualTracks();

            expect(vttContainer.childNodes.length).toBe(1);
        });

        it('dispatches CUE_EXIT for the active cues when the track is disabled with dispatchForManualRendering', () => {
            settings.update({ streaming: { text: { dispatchForManualRendering: true } } });
            const onCueEnter = vi.fn();
            const onCueExit = vi.fn();
            eventBus.on(MediaPlayerEvents.CUE_ENTER, onCueEnter);
            eventBus.on(MediaPlayerEvents.CUE_EXIT, onCueExit);
            textTracks.manualCueProcessing(1);
            const cueID = onCueEnter.mock.calls[0][0].cueID;

            textTracks.disableManualTracks();

            expect(onCueExit).toHaveBeenCalledWith(expect.objectContaining({ cueID }));
            expect(processCues).not.toHaveBeenCalled();
        });

        it('dispatches CUE_EXIT for a cue that is no longer active with dispatchForManualRendering', () => {
            settings.update({ streaming: { text: { dispatchForManualRendering: true } } });
            const onCueExit = vi.fn();
            eventBus.on(MediaPlayerEvents.CUE_EXIT, onCueExit);
            textTracks.manualCueProcessing(1);

            textTracks.manualCueProcessing(3);

            expect(onCueExit).toHaveBeenCalledOnce();
        });

        it('removes the rendered elements of an active cue that is deleted', () => {
            textTracks.manualCueProcessing(1);
            addRenderedElement(processCues.mock.calls[0][3]);

            textTracks.deleteCuesFromTrackIdx(0, 0, 5);

            expect(vttContainer.childNodes.length).toBe(0);
        });
    });

    describe('deleteCuesFromTrackIdx with an open range', () => {
        [
            { title: 'only the end', start: NaN, end: 5, texts: ['Cue at 10s'] },
            { title: 'only the start', start: 5, end: NaN, texts: ['Cue at 0s'] }
        ].forEach(({ title, start, end, texts }) => {
            it(`deletes the cues within the range when ${title} is given`, () => {
                const track = addEnglishTrack();
                textTracks.addCaptions(0, 0, [
                    { type: 'noHtml', data: 'Cue at 0s', start: 0, end: 2 },
                    { type: 'noHtml', data: 'Cue at 10s', start: 10, end: 12 }
                ]);

                textTracks.deleteCuesFromTrackIdx(0, start, end);
                textTracks.updateTextTrackWindow(5, true);

                expect(Array.from(track.cues).map((cue) => cue.text)).toEqual(texts);
            });
        });

        it('ignores an unknown track index', () => {
            const track = addEnglishTrack();
            textTracks.addCaptions(0, 0, [{ type: 'noHtml', data: SUBTITLE_DATA, start: 0, end: 2 }]);

            textTracks.deleteCuesFromTrackIdx(3);
            textTracks.updateTextTrackWindow(0, true);

            expect(track.cues.length).toBe(1);
        });
    });

    describe('deleteAllTextTracks state', () => {
        it('resets the tracks, the selection and the caption container', () => {
            const container = useCaptionContainer();
            addEnglishTrack();
            container.appendChild(document.createElement('div'));

            textTracks.deleteAllTextTracks();

            expect(textTracks.getTextTrackInfos()).toEqual([]);
            expect(textTracks.getCurrentTrackIdx()).toBe(-1);
            expect(container.childNodes.length).toBe(0);
        });

        it('resets the state of an instance that was not initialized', () => {
            const notInitialized = TextTracks(context).create({ videoModel: videoModelMock, streamInfo, settings });

            notInitialized.deleteAllTextTracks();

            expect(notInitialized.getCurrentTrackIdx()).toBe(-1);
            expect(notInitialized.getTextTrackInfos()).toEqual([]);
        });
    });
});
