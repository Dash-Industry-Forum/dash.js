import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import MssFragmentProcessor from '../../../../src/mss/MssFragmentProcessor.js';
import EventBus from '../../../../src/core/EventBus.js';
import MssErrors from '../../../../src/mss/errors/MssErrors.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DebugMock from '../../mocks/DebugMock.js';
import ISOBoxer from 'codem-isoboxer';
import FileLoader from '../../helpers/FileLoader.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import {
    SEPIFF_USER_TYPE,
    TFRF_USER_TYPE,
    TFXD_USER_TYPE,
    addSaioBox,
    addSaizBox,
    addSencBox,
    addSepiffBox,
    addTfrfBox,
    addTfxdBox,
    buildFragment,
    createUuidBox
} from '../../helpers/MssFragmentBuilder.js';

describe('MssFragmentProcessor', () => {
    const TIMESCALE = 10000000;
    let context;
    let errHandler;

    function createUnderTest() {
        return MssFragmentProcessor(context).create({
            playbackController: { isPaused: vi.fn(() => false), getTime: vi.fn(() => 0), updateCurrentTime: vi.fn() },
            eventBus: EventBus(context).getInstance(),
            ISOBoxer,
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
            expect(ISOBoxer.parseBuffer(e.response).fetch('tfrf')).not.toBeNull();

            mssFragmentProcessor.processFragment(e, createLiveStreamProcessor());

            expect(errHandler.error).not.toHaveBeenCalled();
            const converted = ISOBoxer.parseBuffer(e.response);
            expect(converted.fetch('tfrf')).toBeNull();
            expect(converted.fetch('tfdt')).not.toBeNull();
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
                expect(ISOBoxer.parseBuffer(initSegment).fetch('moov')).not.toBeNull();
            });
        });
    });
    describe('box processors', () => {
        // Writes the boxes added by addBoxes into a file and parses it again with the registered box processors
        function roundTrip(addBoxes) {
            createUnderTest();
            const isoFile = ISOBoxer.createFile();
            const traf = ISOBoxer.createBox('traf', isoFile);
            addBoxes(traf);
            return ISOBoxer.parseBuffer(isoFile.write());
        }

        [0, 1].forEach((version) => {
            it(`parses a tfxd box of version ${version}`, () => {
                const isoFile = roundTrip((traf) => {
                    addTfxdBox(traf, {
                        version,
                        fragmentAbsoluteTime: 100 * TIMESCALE,
                        fragmentDuration: 2 * TIMESCALE
                    });
                });

                expect(isoFile.fetch('tfxd')).toMatchObject({
                    version,
                    usertype: TFXD_USER_TYPE,
                    fragment_absolute_time: 100 * TIMESCALE,
                    fragment_duration: 2 * TIMESCALE
                });
                expect(isoFile.fetch('traf').boxes[0].size).toBe(version === 1 ? 44 : 36);
            });

            it(`parses the entries of a tfrf box of version ${version}`, () => {
                const isoFile = roundTrip((traf) => {
                    addTfrfBox(traf, {
                        version,
                        entries: [[100 * TIMESCALE, 2 * TIMESCALE], [102 * TIMESCALE, 3 * TIMESCALE]]
                    });
                });

                const tfrf = isoFile.fetch('tfrf');
                expect(tfrf).toMatchObject({ version, usertype: TFRF_USER_TYPE, fragment_count: 2 });
                expect(tfrf.entry).toEqual([
                    { fragment_absolute_time: 100 * TIMESCALE, fragment_duration: 2 * TIMESCALE },
                    { fragment_absolute_time: 102 * TIMESCALE, fragment_duration: 3 * TIMESCALE }
                ]);
                expect(tfrf.size).toBe(version === 1 ? 61 : 45);
            });
        });

        it('parses a sepiff box with sub-sample encryption', () => {
            const isoFile = roundTrip((traf) => {
                addSepiffBox(traf, {
                    flags: 0x02,
                    entries: [{ iv: [1, 2, 3, 4, 5, 6, 7, 8], subsamples: [[10, 100]] }]
                });
            });

            const sepiff = isoFile.fetch('sepiff');
            expect(sepiff).toMatchObject({ usertype: SEPIFF_USER_TYPE, flags: 2, sample_count: 1 });
            expect(Array.from(sepiff.entry[0].InitializationVector)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
            expect(sepiff.entry[0].clearAndCryptedData).toEqual([{ BytesOfClearData: 10, BytesOfEncryptedData: 100 }]);
        });

        it('keeps the type and content of a uuid box with an unknown user type', () => {
            const userType = new Array(16).fill(0x42);
            const isoFile = roundTrip((traf) => {
                const uuid = createUuidBox(userType, traf);
                uuid._data = [1, 2, 3];
            });

            const uuid = isoFile.fetch('uuid');
            expect(uuid.usertype).toEqual(userType);
            expect(Array.from(uuid._data)).toEqual([1, 2, 3]);
        });

        [
            { description: 'version 0', version: 0, flags: 0, size: 20, auxInfo: [undefined, undefined] },
            { description: 'version 1 (64-bit offsets)', version: 1, flags: 0, size: 24, auxInfo: [undefined, undefined] },
            { description: 'the aux_info_type fields', version: 0, flags: 1, size: 28, auxInfo: [0x63656E63, 7] }
        ].forEach(({ description, version, flags, size, auxInfo }) => {
            it(`parses a saio box with ${description}`, () => {
                const isoFile = roundTrip((traf) => {
                    addSaioBox(traf, {
                        version,
                        flags,
                        offsets: [1234],
                        auxInfoType: 0x63656E63,
                        auxInfoTypeParameter: 7
                    });
                });

                const saio = isoFile.fetch('saio');
                expect(saio).toMatchObject({ version, flags, entry_count: 1, offset: [1234], size });
                expect([saio.aux_info_type, saio.aux_info_type_parameter]).toEqual(auxInfo);
            });
        });

        it('parses a saiz box with a default sample info size', () => {
            const isoFile = roundTrip((traf) => addSaizBox(traf, { defaultSize: 8, sampleCount: 3 }));

            const saiz = isoFile.fetch('saiz');
            expect(saiz).toMatchObject({ default_sample_info_size: 8, sample_count: 3, size: 17 });
            expect(saiz.sample_info_size).toBeUndefined();
        });

        it('parses a saiz box with a default sample info size other than 8', () => {
            const isoFile = roundTrip((traf) => addSaizBox(traf, { defaultSize: 16, sampleCount: 2 }));

            const saiz = isoFile.fetch('saiz');
            expect(saiz).toMatchObject({ default_sample_info_size: 16, sample_count: 2, size: 17 });
            expect(saiz.sample_info_size).toBeUndefined();
        });

        it('parses a saiz box with per-sample sizes and the aux_info_type fields', () => {
            const isoFile = roundTrip((traf) => {
                addSaizBox(traf, { flags: 1, defaultSize: 0, sizes: [16, 22], auxInfoType: 0x63656E63 });
            });

            expect(isoFile.fetch('saiz')).toMatchObject({
                flags: 1,
                aux_info_type: 0x63656E63,
                default_sample_info_size: 0,
                sample_count: 2,
                sample_info_size: [16, 22]
            });
        });

        [
            { description: 'without sub-samples', flags: 0, subsamples: undefined, size: 24 },
            { description: 'with the IV size field', flags: 1, subsamples: undefined, size: 25 },
            { description: 'with sub-samples', flags: 2, subsamples: [[10, 100], [20, 200]], size: 38 }
        ].forEach(({ description, flags, subsamples, size }) => {
            it(`parses a senc box ${description}`, () => {
                const isoFile = roundTrip((traf) => {
                    addSencBox(traf, { flags, ivSize: 8, entries: [{ iv: [8, 7, 6, 5, 4, 3, 2, 1], subsamples }] });
                });

                const senc = isoFile.fetch('senc');
                expect(senc).toMatchObject({ flags, sample_count: 1, size });
                expect(Array.from(senc.entry[0].InitializationVector)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
                expect(senc.IV_size).toBe(flags & 1 ? 8 : undefined);
                expect(senc.entry[0].clearAndCryptedData).toEqual(
                    flags & 2 ? [
                        { BytesOfClearData: 10, BytesOfEncryptedData: 100 },
                        { BytesOfClearData: 20, BytesOfEncryptedData: 200 }
                    ] : undefined
                );
            });
        });
    });
});
