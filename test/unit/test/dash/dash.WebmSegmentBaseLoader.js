import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import WebmSegmentBaseLoader from '../../../../src/dash/WebmSegmentBaseLoader.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Errors from '../../../../src/core/errors/Errors.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import BaseURLControllerMock from '../../mocks/BaseURLControllerMock.js';
import DebugMock from '../../mocks/DebugMock.js';

// The URLLoader is a stub, so each request is answered by the test through its success or error callback.
describe('WebmSegmentBaseLoader', () => {
    let context;
    let urlLoaderStub;
    let webmSegmentBaseLoader;

    function createUnderTest(overrides = {}) {
        const loader = WebmSegmentBaseLoader(context).getInstance();
        loader.setConfig({
            baseURLController: new BaseURLControllerMock(),
            dashMetrics: new DashMetricsMock(),
            mediaPlayerModel: new MediaPlayerModelMock(),
            errHandler: new ErrorHandlerMock(),
            debug: new DebugMock(),
            errors: Errors,
            ...overrides
        });
        loader.initialize();
        return loader;
    }

    function requests() {
        return urlLoaderStub.load.mock.calls.map(([config]) => config);
    }

    function requestedRanges() {
        return requests().map(({ request }) => request.range);
    }

    beforeEach(() => {
        context = {};
        urlLoaderStub = { load: vi.fn(), abort: vi.fn() };
        FactoryMaker.extend('URLLoader', () => urlLoaderStub, false, context);
    });

    afterEach(() => {
        webmSegmentBaseLoader?.reset();
        webmSegmentBaseLoader = null;
    });

    describe('setConfig', () => {
        it('throws the missing config error when the config has no dependencies', () => {
            webmSegmentBaseLoader = WebmSegmentBaseLoader(context).getInstance();

            expect(() => webmSegmentBaseLoader.setConfig({})).toThrow(Constants.MISSING_CONFIG_ERROR);
        });
    });

    describe('reset', () => {
        it('aborts the pending requests', () => {
            webmSegmentBaseLoader = createUnderTest();

            webmSegmentBaseLoader.reset();

            expect(urlLoaderStub.abort).toHaveBeenCalledOnce();
        });
    });

    describe('without a representation', () => {
        beforeEach(() => {
            webmSegmentBaseLoader = createUnderTest();
        });

        it('loadInitialization requests no URL and resolves without a representation', async () => {
            const loading = webmSegmentBaseLoader.loadInitialization();

            expect(requests()).toHaveLength(1);
            expect(requests()[0].request.url).toBeNull();
            requests()[0].success();

            await expect(loading).resolves.toBeUndefined();
        });

        [
            { title: 'no data', response: null },
            { title: 'empty data', response: new ArrayBuffer(0) }
        ].forEach(({ title, response }) => {
            it(`loadSegments resolves with a loader error when the header response holds ${title}`, async () => {
                const loading = webmSegmentBaseLoader.loadSegments();

                expect(requests()[0].request.url).toBeNull();
                requests()[0].success(response);
                const result = await loading;

                expect(result.segments).toBeNull();
                expect(result.error.code).toBe(Errors.SEGMENT_BASE_LOADER_ERROR_CODE);
                expect(result.error.message).toBe(Errors.SEGMENT_BASE_LOADER_ERROR_MESSAGE);
            });
        });
    });

    describe('Info', () => {
        const duration = [0x44, 0x89, 0x84, 0x47, 0x1c, 0x40, 0x00]; // 40000 ticks
        const timecodeScale = [0x2a, 0xd7, 0xb1, 0x83, 0x01, 0x86, 0xa0]; // 100000 ns
        const muxingApp = [0x4d, 0x80, 0x81, 0x78];
        const CUES_RANGE = '900-932';

        // Size field of an EBML element: one byte below 127, two bytes up to 16382, four bytes above
        function sizeField(size) {
            if (size < 0x7f) {
                return [0x80 | size];
            }
            if (size < 0x3fff) {
                return [0x40 | (size >> 8), size & 0xff];
            }
            return [0x10 | (size >>> 24), (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff];
        }

        // Void element of the given total length (length 3 to 16385 or above 16388)
        function padding(length) {
            const size = length <= 0x3fff + 2 ? length - 3 : length - 5;
            return [0xec, ...sizeField(size), ...new Array(size).fill(0)];
        }

        // Info data starts at byte 17 of the header (byte 19 for Info above 16382 bytes), so this Void runs
        // Info past the first 8193 byte header response
        const largeVoid = padding(9003);
        const cues = new Uint8Array([
            0x1c, 0x53, 0xbb, 0x6b, 0x9c, // Cues
            0xbb, 0x8c, 0xb3, 0x82, 0x00, 0x00, 0xb7, 0x86, 0xf7, 0x81, 0x01, 0xf1, 0x81, 0x64,
            0xbb, 0x8c, 0xb3, 0x82, 0x4e, 0x20, 0xb7, 0x86, 0xf7, 0x81, 0x01, 0xf1, 0x81, 0xc8
        ]).buffer;

        // EBML header, then a Segment of 1024 bytes starting at byte 11, holding Info and Tracks
        function buildHeader(info) {
            return new Uint8Array([
                0x1a, 0x45, 0xdf, 0xa3, 0x80, // EBML header
                0x18, 0x53, 0x80, 0x67, 0x44, 0x00, // Segment
                0x15, 0x49, 0xa9, 0x66, ...sizeField(info.length), ...info,
                0x16, 0x54, 0xae, 0x6b, 0x80 // Tracks, outside Info
            ]);
        }

        // Answers the requests in order
        function respondWith(responses) {
            urlLoaderStub.load.mockImplementation((config) => config.success(responses.shift()));
        }

        // Answers each request from the header bytes in its range, and the Cues range with the Cues
        function serve(header) {
            urlLoaderStub.load.mockImplementation((config) => {
                const range = config.request.range;
                const [start, end] = range.split('-').map(Number);
                config.success(range === CUES_RANGE ? cues : header.slice(start, end + 1).buffer);
            });
        }

        function loadSegments() {
            return webmSegmentBaseLoader.loadSegments({ path: { url: '/video.webm' } }, 'video', CUES_RANGE);
        }

        function expectLoaderError(result) {
            expect(result.segments).toBeFalsy();
            expect(result.error.code).toBe(Errors.SEGMENT_BASE_LOADER_ERROR_CODE);
        }

        beforeEach(() => {
            webmSegmentBaseLoader = createUnderTest();
        });

        [
            { name: 'omitted', info: duration, timescale: 1000 },
            // An empty TimecodeScale takes the default of 1000000 ns
            { name: 'empty', info: [0x2a, 0xd7, 0xb1, 0x80, ...duration], timescale: 1000 },
            { name: 'before Duration', info: [...timecodeScale, ...duration], timescale: 10000 },
            { name: 'after Duration', info: [...duration, ...timecodeScale], timescale: 10000 },
            // Padding after both values is not loaded
            {
                name: 'before padding beyond the first header response',
                info: [...timecodeScale, ...duration, ...largeVoid],
                timescale: 10000
            },
            // Only the TimecodeScale element after the padding is loaded, from its start at byte 9027
            {
                name: 'beyond the first header response',
                info: [...duration, ...largeVoid, ...timecodeScale],
                timescale: 10000,
                windows: ['9027-9033']
            },
            // The size of the padding tells that Info ends after it, without loading it
            {
                name: 'omitted, with padding beyond the first header response',
                info: [...duration, ...largeVoid],
                timescale: 1000
            },
            // The first response ends after the first byte of the TimecodeScale ID, which starts at byte 8192
            {
                name: 'with its ID cut off by the first header response',
                info: [...duration, ...padding(8168), ...timecodeScale],
                timescale: 10000,
                windows: ['8192-8198']
            },
            // The first response ends after the first byte of the TimecodeScale value, the element starts at byte 8188
            {
                name: 'with its value cut off by the first header response',
                info: [...duration, ...padding(8164), ...timecodeScale],
                timescale: 10000,
                windows: ['8188-8194']
            },
            // After each padding the next 8192 bytes are loaded: the second padding from byte 10026, which
            // does not hold all of it, then TimecodeScale from byte 20026
            {
                name: 'after two paddings',
                info: [...duration, ...padding(10000), ...padding(10000), ...timecodeScale],
                timescale: 10000,
                windows: ['10026-18217', '20026-20032']
            },
            // A padding of 1 MB is not loaded, only the element after it from byte 1000026 on
            {
                name: 'omitted, with an element after 1 MB of padding',
                info: [...duration, ...padding(1000000), ...muxingApp],
                timescale: 1000,
                windows: ['1000026-1000029']
            }
        ].forEach(({ name, info, timescale, windows = [] }) => {
            it(`uses the TimecodeScale ${name} in Info for cue timestamps and durations`, async () => {
                serve(buildHeader(info));

                const result = await loadSegments();

                expect(result.error).toBeUndefined();
                expect(requestedRanges()).toEqual(['0-8192', ...windows, CUES_RANGE]);
                expect(result.segments).toEqual([
                    { duration: 20000, startTime: 0, timescale, mediaRange: '111-210', media: null },
                    { duration: 20000, startTime: 20000, timescale, mediaRange: '211-1034', media: null }
                ]);
            });
        });

        it('resolves with a loader error when a loaded part of Info does not hold the element it was loaded for',
            async () => {
                const header = buildHeader([...duration, ...largeVoid, ...timecodeScale]);
                respondWith([header.slice(0, 8193).buffer, new ArrayBuffer(0)]);

                const result = await loadSegments();

                expectLoaderError(result);
                expect(requestedRanges()).toEqual(['0-8192', '9027-9033']);
            });

        [
            { name: 'TimecodeScale is 0', info: [0x2a, 0xd7, 0xb1, 0x81, 0x00, ...duration] },
            // TimecodeScale declares 8 bytes, but Info ends 2 bytes after its size field
            { name: 'an element exceeds Info', info: [0x2a, 0xd7, 0xb1, 0x88, 0x00, 0x00] },
            { name: 'Info has no Duration', info: timecodeScale },
            { name: 'Duration is a 3 byte float', info: [0x44, 0x89, 0x83, 0x00, 0x00, 0x00, ...timecodeScale] },
            { name: 'Duration is empty', info: [0x44, 0x89, 0x80, ...timecodeScale] },
            { name: 'Duration is negative', info: [0x44, 0x89, 0x84, 0xbf, 0x80, 0x00, 0x00, ...timecodeScale] },
            { name: 'Duration is NaN', info: [0x44, 0x89, 0x84, 0x7f, 0xc0, 0x00, 0x00, ...timecodeScale] },
            { name: 'Duration is infinite', info: [0x44, 0x89, 0x84, 0x7f, 0x80, 0x00, 0x00, ...timecodeScale] }
        ].forEach(({ name, info }) => {
            it(`resolves with a loader error without loading the Cues when ${name}`, async () => {
                respondWith([buildHeader(info).buffer]);

                const result = await loadSegments();

                expectLoaderError(result);
                expect(requests()).toHaveLength(1);
            });
        });

        it('resolves with a loader error when the Cues hold no cue point', async () => {
            respondWith([buildHeader(duration).buffer, new Uint8Array([0x1c, 0x53, 0xbb, 0x6b, 0x80]).buffer]);

            const result = await loadSegments();

            expectLoaderError(result);
            expect(requestedRanges()).toEqual(['0-8192', CUES_RANGE]);
        });
    });

    describe('loadSegments', () => {
        const MEDIA_URL = 'http://example.com/media.webm';
        // Two cue points, so the test covers both the duration taken from the following cue and
        // the final cue, whose duration and range run to the end of the segment.
        const DURATION = 5000;
        const CUES = [
            { time: 0, clusterPosition: 20 },
            { time: 2000, clusterPosition: 35 }
        ];

        // EBML variable length integer, as read back by EBMLParser.getMatroskaCodedNum()
        function vint(value, width) {
            const bytes = uintBytes(value, width);
            bytes[0] |= 0x80 >> (width - 1);
            return bytes;
        }

        function uintBytes(value, width) {
            const bytes = new Uint8Array(width);
            let remaining = value;
            for (let i = width - 1; i >= 0; i--) {
                bytes[i] = remaining & 0xff;
                remaining = Math.floor(remaining / 256);
            }
            return bytes;
        }

        function tagBytes(tag) {
            const width = tag > 0xFFFFFF ? 4 : tag > 0xFFFF ? 3 : tag > 0xFF ? 2 : 1;
            return uintBytes(tag, width);
        }

        function concat(chunks) {
            const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
            const out = new Uint8Array(total);
            let offset = 0;
            chunks.forEach((chunk) => {
                out.set(chunk, offset);
                offset += chunk.length;
            });
            return out;
        }

        function element(tag, payload, sizeWidth) {
            return concat([tagBytes(tag), vint(payload.length, sizeWidth || 1), payload]);
        }

        function float64Bytes(value) {
            const bytes = new Uint8Array(8);
            new DataView(bytes.buffer).setFloat64(0, value);
            return bytes;
        }

        // EBML header (skipped), then a Segment holding Info with a Duration, then the Cues.
        function buildWebmFile() {
            const ebml = element(0x1A45DFA3, new Uint8Array([0x01]));
            const info = element(0x1549A966, element(0x4489, float64Bytes(DURATION)));
            const cuePoints = CUES.map((cue) => element(0xBB, concat([
                element(0xB3, uintBytes(cue.time, 2)),
                element(0xB7, concat([
                    element(0xF7, uintBytes(1, 1)),
                    element(0xF1, uintBytes(cue.clusterPosition, 2))
                ]))
            ])));
            const cues = element(0x1C53BB6B, concat(cuePoints));
            const segmentPayload = concat([info, cues]);
            // Four byte size field, so the offsets below do not shift with the payload length
            const segment = element(0x18538067, segmentPayload, 4);

            const segmentStart = ebml.length + tagBytes(0x18538067).length + 4;
            const cuesStart = segmentStart + info.length;
            return {
                bytes: concat([ebml, segment]),
                segmentStart,
                segmentEnd: segmentStart + segmentPayload.length,
                cuesStart,
                cuesEnd: cuesStart + cues.length - 1
            };
        }

        beforeEach(() => {
            webmSegmentBaseLoader = createUnderTest({
                // resolve() must hand back an object carrying a url, the loader reads baseUrl.url
                baseURLController: { resolve: vi.fn(() => ({ url: MEDIA_URL, serviceLocation: '' })) }
            });
        });

        it('turns the cue points into index records carrying the fields their consumers read', async () => {
            const { bytes, segmentStart, segmentEnd, cuesStart, cuesEnd } = buildWebmFile();
            const representation = { path: MEDIA_URL };

            const loading = webmSegmentBaseLoader.loadSegments(representation, 'video', `${cuesStart}-${cuesEnd}`);
            // The loader reads the header first, then comes back for the cues once that response
            // has been handled. The cues response carries only the requested range, which is what
            // parseCues() expects to find at offset zero.
            requests()[0].success(bytes.buffer);
            requests()[1].success(bytes.slice(cuesStart, cuesEnd + 1).buffer);
            const result = await loading;

            expect(requests().map(({ request }) => request.url)).toEqual([MEDIA_URL, MEDIA_URL]);
            expect(requestedRanges()).toEqual(['0-8192', `${cuesStart}-${cuesEnd}`]);
            expect(result.error).toBeUndefined();
            expect(result.representation).toBe(representation);
            // Cluster positions are relative to the start of the Segment element. The final cue runs to the
            // end of the segment, for both duration and range.
            expect(result.segments).toEqual([
                {
                    duration: CUES[1].time - CUES[0].time,
                    startTime: CUES[0].time,
                    timescale: 1000,
                    mediaRange: `${CUES[0].clusterPosition + segmentStart}-${CUES[1].clusterPosition + segmentStart - 1}`,
                    media: null
                },
                {
                    duration: DURATION - CUES[1].time,
                    startTime: CUES[1].time,
                    timescale: 1000,
                    mediaRange: `${CUES[1].clusterPosition + segmentStart}-${segmentEnd - 1}`,
                    media: null
                }
            ]);
        });

        it('resolves with a loader error when the Cues request fails', async () => {
            const { bytes, cuesStart, cuesEnd } = buildWebmFile();

            const loading = webmSegmentBaseLoader.loadSegments({ path: MEDIA_URL }, 'video', `${cuesStart}-${cuesEnd}`);
            requests()[0].success(bytes.buffer);
            requests()[1].error();
            const result = await loading;

            expect(result.segments).toBeNull();
            expect(result.error.code).toBe(Errors.SEGMENT_BASE_LOADER_ERROR_CODE);
        });
    });
});
