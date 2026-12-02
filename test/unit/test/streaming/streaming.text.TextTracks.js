import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import { CueIntervalTree } from '../../../../src/streaming/text/CueIntervalTree.js';
import TextTracks from '../../../../src/streaming/text/TextTracks.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import Settings from '../../../../src/core/Settings.js';
import VoHelper from '../../helpers/VOHelper.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';

describe('TextTracks', () => {
    const SUBTITLE_DATA = 'subtitle line 1';

    let context;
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
        textTracks = createUnderTest();
    });

    afterEach(() => {
        textTracks.deleteAllTextTracks();
    });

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
    });
});
