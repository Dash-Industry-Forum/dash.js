import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import MssFragmentMoofProcessor from '../../../../src/mss/MssFragmentMoofProcessor.js';
import MssErrors from '../../../../src/mss/errors/MssErrors.js';
import EventBus from '../../../../src/core/EventBus.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import DebugMock from '../../mocks/DebugMock.js';
import {
    addSaioBox,
    addSaizBox,
    addSencBox,
    addSepiffBox,
    addTfrfBox,
    addTfxdBox,
    buildFragment,
    readBoxes,
    SEPIFF_USER_TYPE,
    TFRF_USER_TYPE
} from '../../helpers/MssFragmentBuilder.js';

describe('MssFragmentMoofProcessor', () => {
    const TIMESCALE = 10000000;
    // Segment times in seconds, converted to the MSS timescale
    const ts = (seconds) => Math.round(seconds * TIMESCALE);
    let context;
    let eventBus;
    let errHandler;
    let dashMetrics;
    let playbackController;
    let manifestInfo;

    function createUnderTest() {
        return MssFragmentMoofProcessor(context).create({
            dashMetrics,
            playbackController,
            eventBus,
            debug: new DebugMock(),
            errHandler
        });
    }

    // segments: [[t, d], ...] in seconds, optionally [t, d, tManifest]
    function createStreamProcessor({ manifestType = 'dynamic', timeShiftBufferDepth, segments, type = 'video',
        periodDuration = Infinity }) {
        const S = segments.map(([t, d, tManifest]) => {
            const segment = { t: ts(t), d: ts(d) };
            if (tManifest !== undefined) {
                segment.tManifest = tManifest;
            }
            return segment;
        });
        const manifest = {
            type: manifestType,
            timeShiftBufferDepth,
            Period: [{ AdaptationSet: [{ SegmentTemplate: { timescale: TIMESCALE, SegmentTimeline: { S } } }] }]
        };
        const period = { index: 0, duration: periodDuration, mpd: { manifest } };
        const representation = { adaptation: { index: 0, period } };
        return {
            timeline: S,
            getType: () => type,
            getRepresentationController: () => ({ getCurrentRepresentation: () => representation }),
            getStreamInfo: () => ({ id: 'stream_0', manifestInfo })
        };
    }

    function createEvent(response, { startTime = 0, duration = 2, mediaType = 'video', mediaInfoIndex = 0 } = {}) {
        return {
            request: {
                type: 'MediaSegment',
                mediaType,
                startTime,
                duration,
                timescale: TIMESCALE,
                representation: { mediaInfo: { index: mediaInfoIndex } }
            },
            response
        };
    }

    // A live fragment with a tfdt box and a tfrf box announcing the given fragments ([t, d] in seconds)
    function liveFragment(baseMediaDecodeTime, tfrfEntries) {
        return buildFragment({
            baseMediaDecodeTime: ts(baseMediaDecodeTime),
            addBoxes: (traf) => {
                if (tfrfEntries) {
                    addTfrfBox(traf, { entries: tfrfEntries.map(([t, d]) => [ts(t), ts(d)]) });
                }
            }
        });
    }

    function timelineInSeconds(timeline) {
        return timeline.map((segment) => [segment.t / TIMESCALE, segment.d / TIMESCALE]);
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        errHandler = { error: vi.fn() };
        dashMetrics = { getCurrentDVRInfo: vi.fn(() => null), addDVRInfo: vi.fn() };
        playbackController = { isPaused: vi.fn(() => false), getTime: vi.fn(() => 1000), updateCurrentTime: vi.fn() };
        manifestInfo = { isDynamic: true };
    });

    describe('convertFragment', () => {
        describe('fragment conversion', () => {
            it('sets the track id, removes the tfxd and tfrf boxes and makes the data offset relative to the moof', () => {
                const response = buildFragment({
                    baseMediaDecodeTime: ts(1000),
                    addBoxes: (traf) => {
                        addTfxdBox(traf, { fragmentAbsoluteTime: ts(1000), fragmentDuration: ts(2) });
                        addTfrfBox(traf, { entries: [[ts(1002), ts(2)]] });
                    }
                });
                const e = createEvent(response, { mediaInfoIndex: 2 });
                const streamProcessor = createStreamProcessor({ segments: [[1000, 2]] });

                createUnderTest().convertFragment(e, streamProcessor);

                const fragment = readBoxes(e.response);
                const tfhd = fragment.find('tfhd');
                const trun = fragment.find('trun');
                expect(tfhd.trackId).toBe(3);
                expect(tfhd.flags & 0x000001).toBe(0);
                expect(tfhd.flags & 0x020000).toBe(0x020000);
                expect(tfhd.baseDataOffset).toBeUndefined();
                expect(fragment.childTypes('traf')).toEqual(['tfhd', 'tfdt', 'trun']);
                expect(trun.flags & 0x000001).toBe(1);
                expect(trun.dataOffset).toBe(fragment.size(['moof']) + 8);
                expect(Array.from(new Uint8Array(e.response, trun.dataOffset, 4))).toEqual([0xA0, 0xA1, 0xA2, 0xA3]);
            });

            it('adds a tfdt box after the tfhd box with the request start time when the fragment has none', () => {
                const e = createEvent(buildFragment(), { startTime: 12.34567899 });
                const streamProcessor = createStreamProcessor({ manifestType: 'static', segments: [[0, 2]] });

                createUnderTest().convertFragment(e, streamProcessor);

                const fragment = readBoxes(e.response);
                expect(fragment.find('tfdt')).toEqual({ type: 'tfdt', version: 1, flags: 0, baseMediaDecodeTime: 123456789 });
                expect(fragment.childTypes('traf')).toEqual(['tfhd', 'tfdt', 'trun']);
            });

            it('keeps an existing tfdt box', () => {
                const e = createEvent(buildFragment({ baseMediaDecodeTime: ts(1000) }), { startTime: 3 });
                const streamProcessor = createStreamProcessor({ manifestType: 'static', segments: [[0, 2]] });

                createUnderTest().convertFragment(e, streamProcessor);

                expect(readBoxes(e.response).find('tfdt').baseMediaDecodeTime).toBe(ts(1000));
            });
        });

        describe('tfrf handling of a dynamic stream', () => {
            it('appends the first tfrf entry to the timeline and updates the DVR window', () => {
                const streamProcessor = createStreamProcessor({ segments: [[1000, 2], [1002, 2]] });
                const e = createEvent(liveFragment(1002, [[1004, 2], [1006, 2]]), { startTime: 1002 });
                playbackController.getTime.mockReturnValue(1001);
                const moofProcessor = createUnderTest();

                moofProcessor.convertFragment(e, streamProcessor);

                expect(errHandler.error).not.toHaveBeenCalled();
                expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[1000, 2], [1002, 2], [1004, 2]]);
                expect(dashMetrics.getCurrentDVRInfo).toHaveBeenCalledWith('video');
                expect(dashMetrics.addDVRInfo).toHaveBeenCalledOnce();
                expect(dashMetrics.addDVRInfo).toHaveBeenCalledWith('video', 1001, manifestInfo, { start: 1000, end: 1004 });
                expect(playbackController.updateCurrentTime).toHaveBeenCalledWith('video');
                expect(moofProcessor.getType()).toBe('video');
            });

            it('patches the duration of the last segment when the new segment does not follow it directly', () => {
                const streamProcessor = createStreamProcessor({ segments: [[1000, 2], [1002, 2]] });
                const e = createEvent(liveFragment(1002, [[1004.5, 2]]), { startTime: 1002 });

                createUnderTest().convertFragment(e, streamProcessor);

                expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[1000, 2], [1002, 2.5], [1004.5, 2]]);
            });

            it('only updates the DVR window when the tfrf entry is already in the timeline', () => {
                const streamProcessor = createStreamProcessor({ segments: [[1000, 2], [1002, 2], [1004, 2]] });
                const e = createEvent(liveFragment(1002, [[1004, 2]]), { startTime: 1002 });

                createUnderTest().convertFragment(e, streamProcessor);

                expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[1000, 2], [1002, 2], [1004, 2]]);
                expect(dashMetrics.addDVRInfo).toHaveBeenCalledWith('video', 1000, manifestInfo, { start: 1000, end: 1004 });
            });

            it('compares the tfrf entry with the original manifest timestamp of the last segment', () => {
                const streamProcessor = createStreamProcessor({ segments: [[0, 2, String(ts(1000))]] });
                const e = createEvent(liveFragment(0, [[1000, 2]]), { startTime: 0 });

                createUnderTest().convertFragment(e, streamProcessor);

                expect(streamProcessor.timeline).toHaveLength(1);
                expect(dashMetrics.addDVRInfo).toHaveBeenCalledWith('video', 1000, manifestInfo, { start: 0, end: 2 });
            });

            it('maps a new segment to the timeline of a manifest whose timestamps were rebased', () => {
                const streamProcessor = createStreamProcessor({
                    segments: [[0, 2, String(ts(1000))], [2, 2, String(ts(1002))]]
                });
                const e = createEvent(liveFragment(2, [[1004, 2]]), { startTime: 2 });

                createUnderTest().convertFragment(e, streamProcessor);

                expect(streamProcessor.timeline[2]).toEqual({ t: ts(4), d: ts(2), tManifest: ts(1004) });
                expect(dashMetrics.addDVRInfo).toHaveBeenCalledWith('video', 1000, manifestInfo, { start: 0, end: 4 });
            });

            it('reads the 32-bit fields of a tfrf box of version 0', () => {
                const streamProcessor = createStreamProcessor({ segments: [[0, 2], [2, 2]] });
                const response = buildFragment({
                    baseMediaDecodeTime: ts(2),
                    addBoxes: (traf) => addTfrfBox(traf, { version: 0, entries: [[ts(4), ts(3)]] })
                });

                createUnderTest().convertFragment(createEvent(response, { startTime: 2 }), streamProcessor);

                expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[0, 2], [2, 2], [4, 3]]);
            });

            it('ignores a tfrf box without entries', () => {
                const streamProcessor = createStreamProcessor({ segments: [[1000, 2]] });
                const e = createEvent(liveFragment(1000, []), { startTime: 1000 });

                createUnderTest().convertFragment(e, streamProcessor);

                expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[1000, 2]]);
                expect(dashMetrics.addDVRInfo).not.toHaveBeenCalled();
                expect(errHandler.error).not.toHaveBeenCalled();
            });

            it('reports MSS_NO_TFRF and leaves the timeline unchanged when the fragment has no tfrf box', () => {
                const streamProcessor = createStreamProcessor({ segments: [[1000, 2]] });
                const e = createEvent(liveFragment(1000), { startTime: 1000 });

                createUnderTest().convertFragment(e, streamProcessor);

                expect(errHandler.error).toHaveBeenCalledOnce();
                expect(errHandler.error.mock.calls[0][0]).toMatchObject({
                    code: MssErrors.MSS_NO_TFRF_CODE,
                    message: MssErrors.MSS_NO_TFRF_MESSAGE
                });
                expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[1000, 2]]);
                expect(dashMetrics.addDVRInfo).not.toHaveBeenCalled();
            });
        });

        describe('DVR window of a dynamic stream', () => {
            [
                { description: 'no DVR info exists yet', dvrInfo: null, expectedUpdate: true },
                { description: 'the new range ends later', dvrInfo: { range: { start: 990, end: 1003.9 } }, expectedUpdate: true },
                { description: 'the new range ends at the same time', dvrInfo: { range: { start: 990, end: 1004 } }, expectedUpdate: false },
                { description: 'the new range ends earlier', dvrInfo: { range: { start: 990, end: 1010 } }, expectedUpdate: false }
            ].forEach(({ description, dvrInfo, expectedUpdate }) => {
                it(`${expectedUpdate ? 'updates' : 'keeps'} the DVR window when ${description}`, () => {
                    dashMetrics.getCurrentDVRInfo.mockReturnValue(dvrInfo);
                    const streamProcessor = createStreamProcessor({ segments: [[1000, 2], [1002, 2]] });
                    const e = createEvent(liveFragment(1002, [[1004, 2]]), { startTime: 1002 });

                    createUnderTest().convertFragment(e, streamProcessor);

                    expect(dashMetrics.addDVRInfo).toHaveBeenCalledTimes(expectedUpdate ? 1 : 0);
                    expect(playbackController.updateCurrentTime).toHaveBeenCalledTimes(expectedUpdate ? 1 : 0);
                });
            });

            it('updates the DVR window of an audio stream', () => {
                const streamProcessor = createStreamProcessor({ type: 'audio', segments: [[1000, 2]] });
                const e = createEvent(liveFragment(1000, [[1002, 2]]), { startTime: 1000, mediaType: 'audio' });

                createUnderTest().convertFragment(e, streamProcessor);

                expect(dashMetrics.addDVRInfo).toHaveBeenCalledWith('audio', 1000, manifestInfo, { start: 1000, end: 1002 });
                expect(playbackController.updateCurrentTime).toHaveBeenCalledWith('audio');
            });

            [
                { description: 'a new segment', segments: [[1000, 2]] },
                { description: 'a known segment', segments: [[1000, 2], [1002, 2]] }
            ].forEach(({ description, segments }) => {
                it(`does not update the DVR window of a text stream for ${description}`, () => {
                    const streamProcessor = createStreamProcessor({ type: 'text', segments });
                    const e = createEvent(liveFragment(1000, [[1002, 2]]), { startTime: 1000, mediaType: 'text' });

                    createUnderTest().convertFragment(e, streamProcessor);

                    expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[1000, 2], [1002, 2]]);
                    expect(dashMetrics.getCurrentDVRInfo).not.toHaveBeenCalled();
                    expect(dashMetrics.addDVRInfo).not.toHaveBeenCalled();
                });
            });

            it('removes the segments that end before the start of the DVR window', () => {
                // DVR window of 4 s, new last segment at 1006 s => window starts at 1002 s
                const streamProcessor = createStreamProcessor({
                    timeShiftBufferDepth: 4,
                    segments: [[998, 2], [1000, 2], [1002, 2], [1004, 2]]
                });
                const e = createEvent(liveFragment(1004, [[1006, 2]]), { startTime: 1004 });
                playbackController.getTime.mockReturnValue(1003);

                createUnderTest().convertFragment(e, streamProcessor);

                // The segment [1000, 1002] ends exactly at the window start and is kept
                expect(timelineInSeconds(streamProcessor.timeline))
                    .toEqual([[1000, 2], [1002, 2], [1004, 2], [1006, 2]]);
                expect(dashMetrics.addDVRInfo).toHaveBeenCalledWith('video', 1003, manifestInfo, { start: 1000, end: 1006 });
            });

            it('removes a segment that ends 1 s before the start of the DVR window', () => {
                // DVR window of 3 s, new last segment at 1006 s => window starts at 1003 s
                const streamProcessor = createStreamProcessor({
                    timeShiftBufferDepth: 3,
                    segments: [[998, 2], [1000, 2], [1002, 2], [1004, 2]]
                });
                const e = createEvent(liveFragment(1004, [[1006, 2]]), { startTime: 1004 });
                playbackController.getTime.mockReturnValue(1005);

                createUnderTest().convertFragment(e, streamProcessor);

                expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[1002, 2], [1004, 2], [1006, 2]]);
            });

            it('keeps the segments from the one being played on, while playing', () => {
                const streamProcessor = createStreamProcessor({
                    timeShiftBufferDepth: 4,
                    segments: [[996, 2], [998, 2], [1000, 2], [1002, 2], [1004, 2]]
                });
                const e = createEvent(liveFragment(1004, [[1006, 2]]), { startTime: 1004 });
                playbackController.getTime.mockReturnValue(999);

                createUnderTest().convertFragment(e, streamProcessor);

                expect(timelineInSeconds(streamProcessor.timeline)).toEqual(
                    [[998, 2], [1000, 2], [1002, 2], [1004, 2], [1006, 2]]
                );
                expect(dashMetrics.addDVRInfo).toHaveBeenCalledWith('video', 999, manifestInfo, { start: 998, end: 1006 });
            });

            it('removes the segment at the playback position when the playback is paused', () => {
                const streamProcessor = createStreamProcessor({
                    timeShiftBufferDepth: 4,
                    segments: [[996, 2], [998, 2], [1000, 2], [1002, 2], [1004, 2]]
                });
                const e = createEvent(liveFragment(1004, [[1006, 2]]), { startTime: 1004 });
                playbackController.isPaused.mockReturnValue(true);
                playbackController.getTime.mockReturnValue(997);

                createUnderTest().convertFragment(e, streamProcessor);

                expect(timelineInSeconds(streamProcessor.timeline))
                    .toEqual([[1000, 2], [1002, 2], [1004, 2], [1006, 2]]);
            });

            it('keeps all segments when the DVR window is infinite', () => {
                const streamProcessor = createStreamProcessor({
                    timeShiftBufferDepth: Infinity,
                    segments: [[0, 2], [2, 2]]
                });
                const e = createEvent(liveFragment(2, [[4, 2]]), { startTime: 2 });

                createUnderTest().convertFragment(e, streamProcessor);

                expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[0, 2], [2, 2], [4, 2]]);
            });
        });

        describe('tfrf handling of a static stream', () => {
            it('does not process tfrf boxes and does not require them without DVR window (VOD)', () => {
                const streamProcessor = createStreamProcessor({ manifestType: 'static', segments: [[0, 2]] });
                const e = createEvent(liveFragment(0), { startTime: 0 });

                createUnderTest().convertFragment(e, streamProcessor);

                expect(errHandler.error).not.toHaveBeenCalled();
                expect(dashMetrics.addDVRInfo).not.toHaveBeenCalled();
                expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[0, 2]]);
            });

            it('removes but ignores a tfrf box of a VOD fragment', () => {
                const streamProcessor = createStreamProcessor({ manifestType: 'static', segments: [[0, 2]] });
                const e = createEvent(liveFragment(0, [[2, 2]]), { startTime: 0 });

                createUnderTest().convertFragment(e, streamProcessor);

                expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[0, 2]]);
                expect(readBoxes(e.response).findUuid(TFRF_USER_TYPE)).toBeNull();
            });

            describe('start-over (timeShiftBufferDepth set to the initial duration)', () => {
                // Start-over manifest rebased by MssParser: timestamps start at 0, tManifest holds the original value
                function createStartOverStreamProcessor(options = {}) {
                    return createStreamProcessor({
                        manifestType: 'static',
                        timeShiftBufferDepth: 10,
                        periodDuration: 4,
                        segments: [[0, 2, String(ts(1000))], [2, 2, String(ts(1002))]],
                        ...options
                    });
                }

                it('appends the new segment and triggers MANIFEST_VALIDITY_CHANGED with the new video duration', () => {
                    const onValidityChanged = vi.fn();
                    eventBus.on(MediaPlayerEvents.MANIFEST_VALIDITY_CHANGED, onValidityChanged);
                    const streamProcessor = createStartOverStreamProcessor();
                    const e = createEvent(liveFragment(2, [[1004, 2]]), { startTime: 2 });

                    createUnderTest().convertFragment(e, streamProcessor);

                    expect(streamProcessor.timeline[2]).toEqual({ t: ts(4), d: ts(2), tManifest: ts(1004) });
                    expect(onValidityChanged).toHaveBeenCalledOnce();
                    expect(onValidityChanged.mock.calls[0][0].newDuration).toBe(6);
                    expect(dashMetrics.addDVRInfo).not.toHaveBeenCalled();
                });

                it('does not trigger MANIFEST_VALIDITY_CHANGED when the timeline does not exceed the period duration', () => {
                    const onValidityChanged = vi.fn();
                    eventBus.on(MediaPlayerEvents.MANIFEST_VALIDITY_CHANGED, onValidityChanged);
                    const streamProcessor = createStartOverStreamProcessor({ periodDuration: 6 });
                    const e = createEvent(liveFragment(2, [[1004, 2]]), { startTime: 2 });

                    createUnderTest().convertFragment(e, streamProcessor);

                    expect(streamProcessor.timeline).toHaveLength(3);
                    expect(onValidityChanged).not.toHaveBeenCalled();
                });

                it('does not trigger MANIFEST_VALIDITY_CHANGED for an audio stream', () => {
                    const onValidityChanged = vi.fn();
                    eventBus.on(MediaPlayerEvents.MANIFEST_VALIDITY_CHANGED, onValidityChanged);
                    const streamProcessor = createStartOverStreamProcessor({ type: 'audio' });
                    const e = createEvent(liveFragment(2, [[1004, 2]]), { startTime: 2, mediaType: 'audio' });

                    createUnderTest().convertFragment(e, streamProcessor);

                    expect(streamProcessor.timeline).toHaveLength(3);
                    expect(onValidityChanged).not.toHaveBeenCalled();
                });

                it('stops updating the timeline once the end of the initial duration is passed', () => {
                    const streamProcessor = createStartOverStreamProcessor();
                    // Initial duration 10 s from 1000 s => last accepted fragment time is 1010 s
                    const e = createEvent(liveFragment(2, [[1010.0000001, 2]]), { startTime: 2 });

                    createUnderTest().convertFragment(e, streamProcessor);

                    expect(streamProcessor.timeline).toHaveLength(2);
                    expect(dashMetrics.addDVRInfo).not.toHaveBeenCalled();
                });

                it('still appends a fragment that starts at the end of the initial duration', () => {
                    const streamProcessor = createStartOverStreamProcessor({
                        segments: [[0, 2, String(ts(1000))], [8, 2, String(ts(1008))]]
                    });
                    const e = createEvent(liveFragment(8, [[1010, 2]]), { startTime: 8 });

                    createUnderTest().convertFragment(e, streamProcessor);

                    expect(streamProcessor.timeline[2]).toEqual({ t: ts(10), d: ts(2), tManifest: ts(1010) });
                });

                it('uses the segment time when the first segment has no original manifest timestamp', () => {
                    const streamProcessor = createStartOverStreamProcessor({ segments: [[1000, 2], [1002, 2]] });
                    const e = createEvent(liveFragment(1002, [[1010.5, 2]]), { startTime: 1002 });

                    createUnderTest().convertFragment(e, streamProcessor);

                    expect(streamProcessor.timeline).toHaveLength(2);
                });

                it('updates the DVR window with the request media type when the entry is already in the timeline', () => {
                    const streamProcessor = createStartOverStreamProcessor();
                    const e = createEvent(liveFragment(0, [[1002, 2]]), { startTime: 0 });

                    createUnderTest().convertFragment(e, streamProcessor);

                    expect(streamProcessor.timeline).toHaveLength(2);
                    expect(dashMetrics.addDVRInfo).toHaveBeenCalledWith('video', 1000, manifestInfo, { start: 0, end: 2 });
                });

                it('reports MSS_NO_TFRF when the fragment has no tfrf box', () => {
                    const streamProcessor = createStartOverStreamProcessor();
                    const e = createEvent(liveFragment(2), { startTime: 2 });

                    createUnderTest().convertFragment(e, streamProcessor);

                    expect(errHandler.error).toHaveBeenCalledOnce();
                    expect(errHandler.error.mock.calls[0][0].code).toBe(MssErrors.MSS_NO_TFRF_CODE);
                });
            });
        });

        describe('sepiff (PIFF 1.1 sample encryption) conversion', () => {
            const IV_1 = [1, 2, 3, 4, 5, 6, 7, 8];
            const IV_2 = [9, 10, 11, 12, 13, 14, 15, 16];

            function convertProtectedFragment(addBoxes) {
                const e = createEvent(buildFragment({ baseMediaDecodeTime: 0, addBoxes }));
                const streamProcessor = createStreamProcessor({ manifestType: 'static', segments: [[0, 2]] });
                createUnderTest().convertFragment(e, streamProcessor);
                return e.response;
            }

            it('converts the sepiff box into a senc box and adds saio and saiz boxes for full sample encryption', () => {
                const response = convertProtectedFragment((traf) => {
                    addSepiffBox(traf, { entries: [{ iv: IV_1 }, { iv: IV_2 }] });
                });

                const fragment = readBoxes(response);
                expect(fragment.childTypes('traf')).toEqual(['tfhd', 'tfdt', 'trun', 'senc', 'saio', 'saiz']);
                expect(fragment.findUuid(SEPIFF_USER_TYPE)).toBeNull();
                expect(fragment.find('senc')).toEqual({
                    type: 'senc',
                    version: 0,
                    flags: 0,
                    ivSize: undefined,
                    entries: [{ iv: IV_1 }, { iv: IV_2 }]
                });
                expect(fragment.find('saiz')).toEqual({
                    type: 'saiz',
                    version: 0,
                    flags: 0,
                    defaultSampleInfoSize: 8,
                    sampleCount: 2,
                    sampleInfoSizes: []
                });
                const saio = fragment.find('saio');
                expect(saio).toMatchObject({ version: 0, flags: 0 });
                expect(saio.offsets).toHaveLength(1);
                // saio points from the start of the moof (default-base-is-moof) to the first IV
                expect(Array.from(new Uint8Array(response, saio.offsets[0], 8))).toEqual(IV_1);
            });

            it('sets the sample info size per sample for sub-sample encryption', () => {
                const response = convertProtectedFragment((traf) => {
                    addSepiffBox(traf, {
                        flags: 0x02,
                        entries: [{ iv: IV_1, subsamples: [[10, 100]] }, { iv: IV_2, subsamples: [[10, 100], [5, 50]] }]
                    });
                });

                const fragment = readBoxes(response);
                const saiz = fragment.find('saiz');
                expect(saiz.defaultSampleInfoSize).toBe(0);
                expect(saiz.sampleInfoSizes).toEqual([16, 22]);
                expect(fragment.find('senc')).toMatchObject({
                    flags: 2,
                    entries: [
                        { iv: IV_1, subsamples: [[10, 100]] },
                        { iv: IV_2, subsamples: [[10, 100], [5, 50]] }
                    ]
                });
                expect(Array.from(new Uint8Array(response, fragment.find('saio').offsets[0], 8))).toEqual(IV_1);
            });

            it('keeps existing saio and saiz boxes and updates the saio offset to the senc box', () => {
                const response = convertProtectedFragment((traf) => {
                    addSaioBox(traf, { offsets: [0] });
                    addSaizBox(traf, { defaultSize: 8, sampleCount: 2 });
                    addSepiffBox(traf, { entries: [{ iv: IV_1 }, { iv: IV_2 }] });
                });

                const fragment = readBoxes(response);
                expect(fragment.childTypes('traf')).toEqual(['tfhd', 'tfdt', 'trun', 'saio', 'saiz', 'senc']);
                expect(Array.from(new Uint8Array(response, fragment.find('saio').offsets[0], 8))).toEqual(IV_1);
            });

            it('does not add saio and saiz boxes to a clear fragment', () => {
                const response = convertProtectedFragment();

                expect(readBoxes(response).childTypes('traf')).toEqual(['tfhd', 'tfdt', 'trun']);
            });

            it('updates the saio offset to the senc box of a CENC fragment', () => {
                const response = convertProtectedFragment((traf) => {
                    addSencBox(traf, { entries: [{ iv: IV_1 }, { iv: IV_2 }] });
                    addSaizBox(traf, { defaultSize: 8, sampleCount: 2 });
                    addSaioBox(traf, { offsets: [0] });
                });

                const fragment = readBoxes(response);
                expect(fragment.childTypes('traf')).toEqual(['tfhd', 'tfdt', 'trun', 'senc', 'saiz', 'saio']);
                expect(Array.from(new Uint8Array(response, fragment.find('saio').offsets[0], 8))).toEqual(IV_1);
            });

            it('keeps the version and the aux_info_type fields of an existing saio box', () => {
                const response = convertProtectedFragment((traf) => {
                    addSencBox(traf, { entries: [{ iv: IV_1 }, { iv: IV_2 }] });
                    addSaizBox(traf, { defaultSize: 8, sampleCount: 2 });
                    addSaioBox(traf, {
                        version: 1,
                        flags: 1,
                        offsets: [0],
                        auxInfoType: 0x63656E63,
                        auxInfoTypeParameter: 7
                    });
                });

                const saio = readBoxes(response).find('saio');
                expect(saio).toMatchObject({ version: 1, flags: 1, auxInfoType: 0x63656E63, auxInfoTypeParameter: 7 });
                expect(Array.from(new Uint8Array(response, saio.offsets[0], 8))).toEqual(IV_1);
            });

            it('keeps the saio offset of a fragment without senc box', () => {
                const response = convertProtectedFragment((traf) => {
                    addSaizBox(traf, { defaultSize: 8, sampleCount: 2 });
                    addSaioBox(traf, { offsets: [1000] });
                });

                expect(readBoxes(response).find('saio').offsets).toEqual([1000]);
            });
        });
    });

    describe('updateSegmentList', () => {
        it('throws when the event has no response', () => {
            const moofProcessor = createUnderTest();

            expect(() => moofProcessor.updateSegmentList({ request: {} }, {})).toThrow('e.response parameter is missing');
        });

        it('appends the tfrf entry of a FragmentInfo to the timeline without changing the response', () => {
            const streamProcessor = createStreamProcessor({ segments: [[1000, 2], [1002, 2]] });
            const response = liveFragment(1002, [[1004, 2]]);
            const e = createEvent(response, { startTime: 1002 });

            createUnderTest().updateSegmentList(e, streamProcessor);

            expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[1000, 2], [1002, 2], [1004, 2]]);
            expect(dashMetrics.addDVRInfo).toHaveBeenCalledWith('video', 1000, manifestInfo, { start: 1000, end: 1004 });
            expect(e.response).toBe(response);
        });

        it('computes the DVR window end from the request start time when the FragmentInfo has no tfdt', () => {
            const streamProcessor = createStreamProcessor({ segments: [[1000, 2], [1002, 2]] });
            const response = buildFragment({ addBoxes: (traf) => addTfrfBox(traf, { entries: [[ts(1004), ts(2)]] }) });
            const e = createEvent(response, { startTime: 1002 });

            createUnderTest().updateSegmentList(e, streamProcessor);

            expect(timelineInSeconds(streamProcessor.timeline)).toEqual([[1000, 2], [1002, 2], [1004, 2]]);
            expect(dashMetrics.addDVRInfo).toHaveBeenCalledWith('video', 1000, manifestInfo, { start: 1000, end: 1004 });
        });

        it('reports MSS_NO_TFRF for a FragmentInfo of a dynamic stream without a tfrf box', () => {
            const streamProcessor = createStreamProcessor({ segments: [[1000, 2]] });
            const e = createEvent(liveFragment(1000), { startTime: 1000 });

            createUnderTest().updateSegmentList(e, streamProcessor);

            expect(errHandler.error).toHaveBeenCalledOnce();
            expect(errHandler.error.mock.calls[0][0].code).toBe(MssErrors.MSS_NO_TFRF_CODE);
        });
    });

    describe('getType', () => {
        it('returns an empty string before a fragment was processed', () => {
            expect(createUnderTest().getType()).toBe('');
        });
    });
});
