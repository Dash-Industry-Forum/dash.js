import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import MssFragmentProcessor from '../../../../src/mss/MssFragmentProcessor.js';
import EventBus from '../../../../src/core/EventBus.js';
import MssErrors from '../../../../src/mss/errors/MssErrors.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DebugMock from '../../mocks/DebugMock.js';
import FileLoader from '../../helpers/FileLoader.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import { TFRF_USER_TYPE, addTfrfBox, buildFragment, readBoxes } from '../../helpers/MssFragmentBuilder.js';

describe('MssFragmentProcessor', () => {
    const TIMESCALE = 10000000;
    let context;
    let errHandler;

    function createUnderTest() {
        return MssFragmentProcessor(context).create({
            playbackController: { isPaused: vi.fn(() => false), getTime: vi.fn(() => 0), updateCurrentTime: vi.fn() },
            eventBus: EventBus(context).getInstance(),
            errHandler,
            dashMetrics: { getCurrentDVRInfo: vi.fn(() => null), addDVRInfo: vi.fn() },
            debug: new DebugMock(),
            constants: Constants
        });
    }

    // A video stream processor whose current representation belongs to a live manifest
    function createLiveStreamProcessor(segments = [{ tManifest: 0 }]) {
        const segmentTemplate = { timescale: TIMESCALE, SegmentTimeline: { S: segments } };
        const manifest = { type: 'dynamic', Period: [{ AdaptationSet: [{ SegmentTemplate: segmentTemplate }] }] };
        const representation = { adaptation: { period: { mpd: { manifest }, index: 0 }, index: 0 } };
        return {
            getType: () => 'video',
            getRepresentationController: () => ({ getCurrentRepresentation: () => representation }),
            getStreamInfo: () => ({ id: 'id', manifestInfo: {} })
        };
    }

    function createMediaSegmentEvent(response, type = 'MediaSegment') {
        return {
            request: { type, mediaType: 'video', duration: 2, representation: { mediaInfo: { index: 0 } } },
            response
        };
    }

    function createRepresentation(type, codecs) {
        return {
            BaseURL: undefined,
            SegmentTemplate: {
                media: `QualityLevels($Bandwidth$)/Fragments(${type}=$Time$)`,
                timescale: TIMESCALE,
                SegmentTimeline: {}
            },
            audioChannels: NaN,
            audioSamplingRate: NaN,
            bandwidth: 64000,
            codecPrivateData: '1000',
            codecs,
            height: NaN,
            id: `${type}_0`,
            mimeType: `${type}/mp4`,
            width: NaN,
            adaptation: {
                period: {
                    mpd: { manifest: { Period: [{ AdaptationSet: [{ SegmentTemplate: { timescale: 0 } }] }] } },
                    index: 0
                },
                index: 0,
                type
            }
        };
    }

    beforeEach(() => {
        context = {};
        errHandler = { error: vi.fn() };
    });

    describe('processFragment', () => {
        [
            { description: 'no event', e: undefined },
            { description: 'an event without a request', e: {} },
            { description: 'an event without a response', e: { request: { type: 'MediaSegment' } } }
        ].forEach(({ description, e }) => {
            it(`throws for ${description}`, () => {
                const mssFragmentProcessor = createUnderTest();

                expect(() => mssFragmentProcessor.processFragment(e)).toThrow('e parameter is missing or malformed');
            });
        });

        it('reports MSS_NO_TFRF for a live media segment without a tfrf box', async () => {
            const mssFragmentProcessor = createUnderTest();
            const e = createMediaSegmentEvent(await FileLoader.loadArrayBufferFile('/data/mss/mss_moof_tfdt.mp4'));

            mssFragmentProcessor.processFragment(e, createLiveStreamProcessor());

            expect(errHandler.error).toHaveBeenCalledTimes(1);
            expect(errHandler.error.mock.calls[0][0]).toMatchObject({
                code: MssErrors.MSS_NO_TFRF_CODE,
                message: MssErrors.MSS_NO_TFRF_MESSAGE
            });
        });

        it('converts a live media segment with a tfrf box without an error', async () => {
            const mssFragmentProcessor = createUnderTest();
            const e = createMediaSegmentEvent(await FileLoader.loadArrayBufferFile('/data/mss/mss_moof.mp4'));
            expect(readBoxes(e.response).findUuid(TFRF_USER_TYPE)).not.toBeNull();

            mssFragmentProcessor.processFragment(e, createLiveStreamProcessor());

            expect(errHandler.error).not.toHaveBeenCalled();
            const converted = readBoxes(e.response);
            expect(converted.findUuid(TFRF_USER_TYPE)).toBeNull();
            expect(converted.find('tfdt')).not.toBeNull();
        });

        it('updates the timeline from a FragmentInfo segment and stops the propagation of the event', () => {
            const mssFragmentProcessor = createUnderTest();
            const segments = [{ t: 1000 * TIMESCALE, d: 2 * TIMESCALE }];
            const streamProcessor = createLiveStreamProcessor(segments);
            const response = buildFragment({
                baseMediaDecodeTime: 1000 * TIMESCALE,
                addBoxes: (traf) => addTfrfBox(traf, { entries: [[1002 * TIMESCALE, 2 * TIMESCALE]] })
            });
            const e = createMediaSegmentEvent(response, HTTPRequest.MSS_FRAGMENT_INFO_SEGMENT_TYPE);
            e.sender = {};

            mssFragmentProcessor.processFragment(e, streamProcessor);

            expect(segments).toEqual([
                { t: 1000 * TIMESCALE, d: 2 * TIMESCALE },
                { t: 1002 * TIMESCALE, d: 2 * TIMESCALE }
            ]);
            expect(e.sender).toBeNull();
            expect(e.response).toBe(response);
        });

        it('leaves other segment types untouched', () => {
            const mssFragmentProcessor = createUnderTest();
            const segments = [{ t: 1000 * TIMESCALE, d: 2 * TIMESCALE }];
            const response = buildFragment({
                addBoxes: (traf) => addTfrfBox(traf, { entries: [[1002 * TIMESCALE, 2 * TIMESCALE]] })
            });
            const sender = {};
            const e = { ...createMediaSegmentEvent(response, HTTPRequest.INIT_SEGMENT_TYPE), sender };

            mssFragmentProcessor.processFragment(e, createLiveStreamProcessor(segments));

            expect(segments).toHaveLength(1);
            expect(e.response).toBe(response);
            expect(e.sender).toBe(sender);
        });
    });

    describe('generateMoov', () => {
        [
            { type: 'audio', codecs: 'mp7a.58.2' },
            { type: 'video', codecs: 'avc7.4d401f' }
        ].forEach(({ type, codecs }) => {
            it(`throws MSS_UNSUPPORTED_CODEC for the ${type} codec ${codecs}`, () => {
                const mssFragmentProcessor = createUnderTest();

                const generate = () => mssFragmentProcessor.generateMoov(createRepresentation(type, codecs));

                expect(generate).toThrow(expect.objectContaining({
                    code: MssErrors.MSS_UNSUPPORTED_CODEC_CODE,
                    message: MssErrors.MSS_UNSUPPORTED_CODEC_MESSAGE
                }));
            });
        });

        [
            { type: 'audio', codecs: 'mp4a.58.2' },
            { type: 'video', codecs: 'avc1.4d401f' }
        ].forEach(({ type, codecs }) => {
            it(`returns an initialization segment with a moov box for the ${type} codec ${codecs}`, () => {
                const mssFragmentProcessor = createUnderTest();

                const initSegment = mssFragmentProcessor.generateMoov(createRepresentation(type, codecs));

                expect(initSegment).toBeInstanceOf(ArrayBuffer);
                expect(readBoxes(initSegment).find('moov')).not.toBeNull();
            });
        });
    });
});
