import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import SegmentBaseLoader from '../../../../src/dash/SegmentBaseLoader.js';
import BoxParser from '../../../../src/streaming/utils/BoxParser.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Errors from '../../../../src/core/errors/Errors.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import BaseURLControllerMock from '../../mocks/BaseURLControllerMock.js';
import DebugMock from '../../mocks/DebugMock.js';

// The URLLoader is a stub, so each request is answered by the test through its success or error callback.
describe('SegmentBaseLoader', () => {
    let context;
    let urlLoaderStub;
    let segmentBaseLoader;

    function createUnderTest(overrides = {}) {
        const loader = SegmentBaseLoader(context).getInstance();
        loader.setConfig({
            baseURLController: new BaseURLControllerMock(),
            boxParser: BoxParser(context).getInstance(),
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

    function requestedRanges(from = 0) {
        return requests().slice(from).map(({ request }) => request.range);
    }

    function respond(index, data) {
        requests()[index].success(data);
    }

    function toBuffer(words) {
        const data = new DataView(new ArrayBuffer(words.length * 4));
        words.forEach((word, index) => data.setUint32(index * 4, word));
        return data.buffer;
    }

    beforeEach(() => {
        context = {};
        urlLoaderStub = { load: vi.fn(), abort: vi.fn() };
        FactoryMaker.extend('URLLoader', () => urlLoaderStub, false, context);
    });

    afterEach(() => {
        segmentBaseLoader.reset();
    });

    describe('reset', () => {
        it('aborts the pending requests', () => {
            segmentBaseLoader = createUnderTest();

            segmentBaseLoader.reset();

            expect(urlLoaderStub.abort).toHaveBeenCalledOnce();
        });
    });

    describe('without a representation', () => {
        beforeEach(() => {
            segmentBaseLoader = createUnderTest();
        });

        it('loadInitialization resolves without a representation once the request without URL fails', async () => {
            const loading = segmentBaseLoader.loadInitialization();

            expect(requests()).toHaveLength(1);
            expect(requests()[0].request).toBeUndefined();
            requests()[0].error();

            await expect(loading).resolves.toBeUndefined();
        });

        it('loadSegments resolves with a loader error once the request without URL fails', async () => {
            const loading = segmentBaseLoader.loadSegments();

            expect(requests()[0].request).toBeUndefined();
            requests()[0].error();
            const result = await loading;

            expect(result.segments).toBeNull();
            expect(result.error.code).toBe(Errors.SEGMENT_BASE_LOADER_ERROR_CODE);
            expect(result.error.message).toBe(Errors.SEGMENT_BASE_LOADER_ERROR_MESSAGE);
        });
    });

    describe('multi-SIDX', () => {
        let parent;
        let firstChild;
        let secondChild;

        function loadSegments(range) {
            return segmentBaseLoader.loadSegments({ path: { url: 'video.mp4' } }, 'video', range);
        }

        beforeEach(() => {
            segmentBaseLoader = createUnderTest();
            // Version 0 SIDX boxes: a parent referencing two child indexes, each with one media segment.
            [parent, firstChild, secondChild] = [
                [56, 0x73696478, 0, 1, 1000, 0, 0, 2, 0x8000002c, 1000, 0, 0x8000002c, 1000, 0],
                [44, 0x73696478, 0, 1, 1000, 0, 44, 1, 100, 1000, 0],
                [44, 0x73696478, 0, 1, 1000, 1000, 100, 1, 100, 1000, 0]
            ].map(toBuffer);
        });

        it('keeps the segments in parent reference order when child requests complete out of order', async () => {
            const loading = loadSegments('0-55');
            respond(0, parent);

            expect(requestedRanges(1)).toEqual(['56-99', '100-143']);

            respond(2, secondChild);
            respond(1, firstChild);
            const { segments, error } = await loading;

            expect(error).toBeUndefined();
            expect(segments.map((segment) => segment.startTime)).toEqual([0, 1000]);
            expect(segments.map((segment) => segment.mediaRange)).toEqual(['144-243', '244-343']);
        });

        it('keeps collecting child results when an incomplete child SIDX is reloaded', async () => {
            const loading = loadSegments('0-55');
            respond(0, parent);
            respond(1, firstChild.slice(0, 40));

            expect(requests()[3].request.range).toBe('56-99');

            respond(2, secondChild);
            respond(3, firstChild);
            const { segments, error } = await loading;

            expect(error).toBeUndefined();
            expect(segments.map((segment) => segment.mediaRange)).toEqual(['144-243', '244-343']);
        });

        it('requests the child SIDX boxes relative to the parent SIDX position and first_offset', async () => {
            // A free box, then a parent SIDX with first_offset 16 referencing two child indexes.
            const offsetParent = toBuffer([
                8, 0x66726565, 56, 0x73696478, 0, 1, 1000, 0, 16, 2, 0x8000002c, 1000, 0, 0x8000002c, 1000, 0
            ]);

            const loading = loadSegments('100-163');
            respond(0, offsetParent);

            // 100 (index range start) + 8 (free box) + 56 (parent size) + 16 (first_offset)
            expect(requestedRanges(1)).toEqual(['180-223', '224-267']);

            respond(1, firstChild);
            respond(2, secondChild);
            const { segments, error } = await loading;

            expect(error).toBeUndefined();
            expect(segments.map((segment) => segment.mediaRange)).toEqual(['268-367', '368-467']);
        });

        it('reloads an incomplete SIDX relative to the index range start', async () => {
            // A free box, then a parent SIDX with first_offset 16; the index range only covers its first 32 bytes.
            const offsetParent = toBuffer([
                8, 0x66726565, 56, 0x73696478, 0, 1, 1000, 0, 16, 2, 0x8000002c, 1000, 0, 0x8000002c, 1000, 0
            ]);

            const loading = loadSegments('100-139');
            respond(0, offsetParent.slice(0, 40));

            // 100 (index range start) + 8 (free box), up to the end of the 56 byte parent
            expect(requests()[1].request.range).toBe('108-163');

            respond(1, offsetParent.slice(8));

            expect(requestedRanges(2)).toEqual(['180-223', '224-267']);

            respond(2, firstChild);
            respond(3, secondChild);
            const { segments, error } = await loading;

            expect(error).toBeUndefined();
            expect(segments.map((segment) => segment.mediaRange)).toEqual(['268-367', '368-467']);
        });

        it('continues the SIDX search from the end of the last box in the current chunk', async () => {
            // Search chunks are 1500 bytes; each starts with a box that extends past the chunk end.
            const chunkStartingWithBox = (size) => {
                const data = new DataView(new ArrayBuffer(1501));
                data.setUint32(0, size);
                data.setUint32(4, 0x66726565);
                return data.buffer;
            };

            const loading = loadSegments();
            expect(requests()[0].request.range).toBe('0-1500');
            respond(0, chunkStartingWithBox(2000));
            expect(requests()[1].request.range).toBe('2000-3500');
            respond(1, chunkStartingWithBox(3000));
            // 2000 (chunk start) + 3000 (box size)
            expect(requests()[2].request.range).toBe('5000-6500');
            respond(2, parent);
            expect(requestedRanges(3)).toEqual(['5056-5099', '5100-5143']);
            respond(3, firstChild);
            respond(4, secondChild);
            const { segments, error } = await loading;

            expect(error).toBeUndefined();
            expect(segments.map((segment) => segment.mediaRange)).toEqual(['5144-5243', '5244-5343']);
        });
    });

    describe('loadSegments', () => {
        const MEDIA_URL = 'http://example.com/media.mp4';
        // A sidx carrying two references, preceded by an eight byte free box so that the sidx does
        // not start at offset zero and sidx.offset takes part in the byte range calculation.
        const SIDX_TIMESCALE = 90000;
        const SIDX_REFERENCES = [
            { referencedSize: 100, subsegmentDuration: 1000 },
            { referencedSize: 200, subsegmentDuration: 1500 }
        ];
        const FREE_BOX_SIZE = 8;
        const SIDX_SIZE = 32 + SIDX_REFERENCES.length * 12;
        // range.start + sidx.offset + first_offset + sidx.size
        const FIRST_SEGMENT_START = 0 + FREE_BOX_SIZE + 0 + SIDX_SIZE;

        function buildSidxResponse() {
            const buffer = new ArrayBuffer(FREE_BOX_SIZE + SIDX_SIZE);
            const view = new DataView(buffer);
            let offset = 0;

            const writeType = (type) => {
                for (let i = 0; i < 4; i++) {
                    view.setUint8(offset + i, type.charCodeAt(i));
                }
                offset += 4;
            };

            view.setUint32(offset, FREE_BOX_SIZE); offset += 4;
            writeType('free');

            view.setUint32(offset, SIDX_SIZE); offset += 4;
            writeType('sidx');
            view.setUint32(offset, 0); offset += 4; // version 0, no flags
            view.setUint32(offset, 1); offset += 4; // reference_ID
            view.setUint32(offset, SIDX_TIMESCALE); offset += 4;
            view.setUint32(offset, 0); offset += 4; // earliest_presentation_time
            view.setUint32(offset, 0); offset += 4; // first_offset
            view.setUint16(offset, 0); offset += 2; // reserved
            view.setUint16(offset, SIDX_REFERENCES.length); offset += 2;

            SIDX_REFERENCES.forEach((reference) => {
                // reference_type 0 in the top bit, referenced_size in the remaining 31
                view.setUint32(offset, reference.referencedSize & 0x7FFFFFFF); offset += 4;
                view.setUint32(offset, reference.subsegmentDuration); offset += 4;
                view.setUint32(offset, 0x90000000); offset += 4; // starts_with_SAP, SAP type 1
            });

            return buffer;
        }

        beforeEach(() => {
            segmentBaseLoader = createUnderTest({
                // resolve() must hand back an object carrying a url, the loader reads baseUrl.url
                baseURLController: { resolve: vi.fn(() => ({ url: MEDIA_URL, serviceLocation: '' })) }
            });
        });

        it('turns the sidx references into index records carrying the fields their consumers read', async () => {
            const representation = { path: MEDIA_URL };
            const range = { start: 0, end: FREE_BOX_SIZE + SIDX_SIZE - 1 };
            const firstEnd = FIRST_SEGMENT_START + SIDX_REFERENCES[0].referencedSize - 1;
            const secondStart = firstEnd + 1;
            const secondEnd = secondStart + SIDX_REFERENCES[1].referencedSize - 1;

            const loading = segmentBaseLoader.loadSegments(representation, 'video', range);
            respond(0, buildSidxResponse());
            const result = await loading;

            expect(requests()[0].request.url).toBe(MEDIA_URL);
            expect(requests()[0].request.range).toBe(`0-${FREE_BOX_SIZE + SIDX_SIZE - 1}`);
            expect(result.error).toBeUndefined();
            expect(result.representation).toBe(representation);
            expect(result.segments).toEqual([
                {
                    duration: SIDX_REFERENCES[0].subsegmentDuration,
                    startTime: 0,
                    timescale: SIDX_TIMESCALE,
                    mediaRange: `${FIRST_SEGMENT_START}-${firstEnd}`,
                    media: null
                },
                // The second entry advances both the media time and the byte range.
                {
                    duration: SIDX_REFERENCES[1].subsegmentDuration,
                    startTime: SIDX_REFERENCES[0].subsegmentDuration,
                    timescale: SIDX_TIMESCALE,
                    mediaRange: `${secondStart}-${secondEnd}`,
                    media: null
                }
            ]);
        });
    });
});
