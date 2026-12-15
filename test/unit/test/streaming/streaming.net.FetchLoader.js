import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import FetchLoader from '../../../../src/streaming/net/FetchLoader.js';
import BoxParser from '../../../../src/streaming/utils/BoxParser.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import Debug from '../../../../src/core/Debug.js';
import Settings from '../../../../src/core/Settings.js';

const { MOOF_PARSING, DOWNLOADED_DATA } = Constants.LOW_LATENCY_DOWNLOAD_TIME_CALCULATION_MODE;
const SEGMENT_URL = 'https://cdn.example.com/video/segment-1.m4s';

function toDownloadedData(pairs) {
    return pairs.map(([timestamp, bytes]) => ({ timestamp, bytes }));
}

// An ISO BMFF box of the given total size; the payload bytes are set to fill so that boxes can be told apart
function createBox(type, size, fill = 0) {
    const bytes = new Uint8Array(size).fill(fill);
    new DataView(bytes.buffer).setUint32(0, size);
    for (let i = 0; i < 4; i++) {
        bytes[4 + i] = type.charCodeAt(i);
    }
    return bytes;
}

function concat(...arrays) {
    const result = new Uint8Array(arrays.reduce((sum, array) => sum + array.length, 0));
    let offset = 0;
    arrays.forEach((array) => {
        result.set(array, offset);
        offset += array.length;
    });
    return result;
}

// Progress traces (timestamp, bytes) of the same 2405464-byte download over a slow and a fast connection
const SLOW_DOWNLOAD_TRACE = toDownloadedData([
    [1529393808348, 16384], [1529393808617, 32768], [1529393808864, 32768], [1529393809121, 32768],
    [1529393809378, 32768], [1529393809637, 32768], [1529393809942, 32768], [1529393810258, 32768],
    [1529393810516, 32768], [1529393810762, 32759], [1529393811020, 32768], [1529393811326, 32768],
    [1529393811582, 32768], [1529393811840, 32768], [1529393812099, 32768], [1529393812380, 32768],
    [1529393812508, 16393], [1529393812766, 32768], [1529393813023, 32768], [1529393813327, 32759],
    [1529393813585, 32768], [1529393813843, 32768], [1529393814090, 32768], [1529393814384, 32768],
    [1529393814641, 32768], [1529393814899, 32768], [1529393815191, 32768], [1529393815449, 32768],
    [1529393815708, 32759], [1529393815954, 32768], [1529393816233, 32768], [1529393816492, 32768],
    [1529393816750, 32768], [1529393816751, 18], [1529393817007, 32768], [1529393817264, 32768],
    [1529393817510, 32768], [1529393817792, 32768], [1529393818075, 32759], [1529393818368, 32768],
    [1529393818626, 32768], [1529393818883, 32768], [1529393819174, 32768], [1529393819422, 32768],
    [1529393819679, 32768], [1529393819937, 32768], [1529393820241, 32768], [1529393820499, 32759],
    [1529393820758, 32768], [1529393821004, 32768], [1529393821006, 18], [1529393821332, 32768],
    [1529393821589, 32768], [1529393821848, 32768], [1529393822104, 32768], [1529393822398, 32768],
    [1529393822656, 32768], [1529393822903, 32768], [1529393823193, 32759], [1529393823453, 32768],
    [1529393823710, 32768], [1529393823968, 32768], [1529393824261, 32768], [1529393824506, 32768],
    [1529393824766, 32768], [1529393825022, 32768], [1529393825280, 32768], [1529393825282, 9],
    [1529393825538, 32759], [1529393825797, 32768], [1529393826090, 32768], [1529393826382, 32768],
    [1529393826639, 32768], [1529393826897, 32768], [1529393827191, 32768], [1529393827448, 32768],
    [1529393827706, 32768], [1529393827800, 13409]
]);

const FAST_DOWNLOAD_TRACE = toDownloadedData([
    [1529394745999, 32768], [1529394746180, 32768], [1529394746182, 32768], [1529394746359, 32768],
    [1529394746361, 65536], [1529394746363, 16384], [1529394746537, 16384], [1529394746538, 65536],
    [1529394746540, 38539], [1529394746718, 32768], [1529394746720, 65536], [1529394746720, 32768],
    [1529394746897, 32768], [1529394746899, 26997], [1529394746900, 5771], [1529394746903, 65536],
    [1529394747072, 5771], [1529394747098, 49152], [1529394747099, 16384], [1529394747101, 65536],
    [1529394747274, 32768], [1529394747275, 65536], [1529394747277, 49152], [1529394747453, 22155],
    [1529394748096, 32761], [1529394748098, 16391], [1529394748099, 16384], [1529394748273, 32768],
    [1529394748275, 16384], [1529394748277, 31839], [1529394748279, 33697], [1529394748452, 32768],
    [1529394748454, 16384], [1529394748456, 65536], [1529394748458, 5771], [1529394749095, 16384],
    [1529394749097, 32768], [1529394749279, 16384], [1529394749279, 32768], [1529394749281, 65536],
    [1529394749283, 16384], [1529394749458, 32768], [1529394749460, 65536], [1529394749461, 22155],
    [1529394750095, 32761], [1529394750096, 7], [1529394750097, 16384], [1529394750273, 20297],
    [1529394750275, 28855], [1529394750276, 65536], [1529394750452, 32768], [1529394750454, 65536],
    [1529394750455, 16384], [1529394750551, 16384], [1529394750628, 5771], [1529394751095, 32761],
    [1529394751097, 7], [1529394751099, 16384], [1529394751275, 65536], [1529394751277, 65536],
    [1529394751452, 32768], [1529394751454, 65536], [1529394751455, 14526], [1529394751456, 7629],
    [1529394752095, 16384], [1529394752098, 32768], [1529394752273, 32768], [1529394752276, 65536],
    [1529394752277, 32768], [1529394752451, 32768], [1529394752454, 65536], [1529394752466, 22155]
]);

const TRACE_BYTES = 2405464;

describe('FetchLoader', () => {
    let context;
    let clock;

    function createUnderTest() {
        const fetchLoader = FetchLoader(context).create({});
        fetchLoader.setConfig({ boxParser: BoxParser(context).getInstance() });
        return fetchLoader;
    }

    function setCalculationMode(mode) {
        Settings(context).getInstance().update({
            streaming: { abr: { throughput: { lowLatencyDownloadTimeCalculationMode: mode } } }
        });
    }

    function createRequest(overrides = {}) {
        return {
            url: SEGMENT_URL,
            method: 'GET',
            credentials: 'include',
            customData: { onloadend: vi.fn(), onprogress: vi.fn(), onabort: vi.fn() },
            ...overrides
        };
    }

    // A ReadableStreamDefaultReader stub. Each entry is one read() result: { bytes, at } delivers bytes at time at,
    // { error } rejects the read. When the entries are used up, read() reports done.
    function createReader(entries) {
        const queue = [...entries];
        return {
            read: vi.fn(() => {
                const entry = queue.shift();
                if (!entry) {
                    return Promise.resolve({ value: undefined, done: true });
                }
                if (entry.error) {
                    return Promise.reject(entry.error);
                }
                if (entry.at !== undefined) {
                    clock = entry.at;
                }
                return Promise.resolve({ value: entry.bytes, done: false });
            }),
            cancel: vi.fn()
        };
    }

    function createFetchResponse({ reader = createReader([]), headers = {}, ...overrides } = {}) {
        return {
            status: 200,
            statusText: 'OK',
            url: SEGMENT_URL,
            headers: new Headers(headers),
            body: { getReader: vi.fn(() => reader), cancel: vi.fn(() => Promise.resolve()) },
            ...overrides
        };
    }

    function stubFetch(fetchResponse) {
        const fetchStub = vi.fn(() => Promise.resolve(fetchResponse));
        vi.stubGlobal('fetch', fetchStub);
        return fetchStub;
    }

    // Starts the request and resolves once the loader calls onloadend
    function loadUntilEnd(fetchLoader, request, response = {}) {
        const ended = new Promise((resolve) => request.customData.onloadend.mockImplementation(resolve));
        fetchLoader.load(request, response);
        return ended;
    }

    function progressEventsWithData(request) {
        return request.customData.onprogress.mock.calls
            .map(([event]) => event)
            .filter((event) => event.data !== undefined);
    }

    function finalProgressEvent(request) {
        return request.customData.onprogress.mock.calls
            .map(([event]) => event)
            .find((event) => event.lengthComputable);
    }

    beforeEach(() => {
        context = {};
        clock = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => clock);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    describe('calculateDownloadedTime', () => {
        it('returns a download time above 10 seconds for the slow download trace', () => {
            const fetchLoader = createUnderTest();

            const downloadTime = fetchLoader.calculateDownloadedTime(SLOW_DOWNLOAD_TRACE, TRACE_BYTES);

            expect(downloadTime).toBeGreaterThan(10000);
        });

        it('returns a download time below 200 milliseconds for the fast download trace', () => {
            const fetchLoader = createUnderTest();

            const downloadTime = fetchLoader.calculateDownloadedTime(FAST_DOWNLOAD_TRACE, TRACE_BYTES);

            expect(downloadTime).toBeLessThan(200);
        });

        it('leaves out gaps that are clearly longer than the average gap', () => {
            const fetchLoader = createUnderTest();
            const downloadedData = toDownloadedData([[100, 100], [110, 100], [120, 100], [200, 100]]);

            const downloadTime = fetchLoader.calculateDownloadedTime(downloadedData, 400);

            // Average gap: (200 - 100) / 3 gaps = 33.3. The gaps 10 and 10 count, the gap 80 does not
            expect(downloadTime).toBe(20);
        });

        it('counts every gap for evenly spaced chunks', () => {
            const fetchLoader = createUnderTest();
            const downloadedData = toDownloadedData([[100, 100], [110, 100], [120, 100], [130, 100]]);

            const downloadTime = fetchLoader.calculateDownloadedTime(downloadedData, 400);

            // Every gap (10) equals the average gap (30 / 3 = 10)
            expect(downloadTime).toBe(30);
        });

        it('counts gaps that are only slightly longer than the average gap', () => {
            const fetchLoader = createUnderTest();
            const downloadedData = toDownloadedData([[100, 100], [110, 100], [121, 100], [131, 100], [142, 100]]);

            const downloadTime = fetchLoader.calculateDownloadedTime(downloadedData, 500);

            // Average gap: 42 / 4 = 10.5. The gaps of 11 are jitter, not idle time
            expect(downloadTime).toBe(42);
        });

        it('leaves out the idle gaps when they outnumber the download gaps', () => {
            const fetchLoader = createUnderTest();
            const downloadedData = toDownloadedData(
                [[0, 100], [2, 100], [502, 100], [1002, 100], [1004, 100], [1504, 100], [2004, 100]]
            );

            const downloadTime = fetchLoader.calculateDownloadedTime(downloadedData, 700);

            expect(downloadTime).toBe(4);
        });

        it('ignores chunks that carry less than a quarter of the average chunk size', () => {
            const fetchLoader = createUnderTest();
            const downloadedData = toDownloadedData([[100, 100], [105, 1], [110, 100], [120, 100], [200, 100]]);

            const downloadTime = fetchLoader.calculateDownloadedTime(downloadedData, 401);

            expect(downloadTime).toBe(20);
        });

        [
            { title: 'no chunks', downloadedData: [] },
            { title: 'a single chunk', downloadedData: toDownloadedData([[100, 100]]) },
            { title: 'two chunks', downloadedData: toDownloadedData([[100, 50], [102, 51]]) },
            { title: 'three chunks', downloadedData: toDownloadedData([[100, 33], [102, 34], [104, 34]]) },
            { title: 'a single chunk above the size threshold', downloadedData: toDownloadedData([[100, 100], [110, 1]]) }
        ].forEach(({ title, downloadedData }) => {
            it(`returns null for ${title}`, () => {
                const fetchLoader = createUnderTest();

                const downloadTime = fetchLoader.calculateDownloadedTime(downloadedData, 101);

                expect(downloadTime).toBeNull();
            });
        });

        it('returns null when the downloaded data is not an array', () => {
            const fetchLoader = createUnderTest();

            const downloadTime = fetchLoader.calculateDownloadedTime(null, 100);

            expect(downloadTime).toBeNull();
        });
    });

    describe('load', () => {
        it('fetches the url with the method, the credentials and the abort signal of the request', async () => {
            const fetchStub = stubFetch(createFetchResponse());
            const fetchLoader = createUnderTest();
            const request = createRequest();

            await loadUntilEnd(fetchLoader, request);

            expect(fetchStub).toHaveBeenCalledOnce();
            const fetchRequest = fetchStub.mock.calls[0][0];
            expect(fetchRequest).toBeInstanceOf(Request);
            expect(fetchRequest.url).toBe(SEGMENT_URL);
            expect(fetchRequest.method).toBe('GET');
            expect(fetchRequest.credentials).toBe('include');
            expect(fetchRequest.signal.aborted).toBe(false);
        });

        it('adds only the request headers that have a value', async () => {
            const fetchStub = stubFetch(createFetchResponse());
            const fetchLoader = createUnderTest();
            const request = createRequest({ headers: { 'X-Session': 'abc', 'X-Empty': '', 'X-Missing': undefined } });

            await loadUntilEnd(fetchLoader, request);

            const fetchHeaders = fetchStub.mock.calls[0][0].headers;
            expect(fetchHeaders.get('x-session')).toBe('abc');
            expect(fetchHeaders.has('x-empty')).toBe(false);
            expect(fetchHeaders.has('x-missing')).toBe(false);
        });

        it('sends no headers when the request has none', async () => {
            const fetchStub = stubFetch(createFetchResponse());
            const fetchLoader = createUnderTest();
            const request = createRequest();

            await loadUntilEnd(fetchLoader, request);

            expect([...fetchStub.mock.calls[0][0].headers.keys()]).toEqual([]);
        });

        it('stores an abort controller wired to onabort and an abort function in the custom data', () => {
            stubFetch(createFetchResponse());
            const fetchLoader = createUnderTest();
            const request = createRequest();

            fetchLoader.load(request, {});

            expect(request.customData.abortController).toBeInstanceOf(AbortController);
            expect(request.customData.abortController.signal.onabort).toBe(request.customData.onabort);
            expect(request.customData.abort).toBeTypeOf('function');
        });

        it('fetches without an abort controller when the browser has none', async () => {
            vi.stubGlobal('AbortController', undefined);
            const fetchStub = stubFetch(createFetchResponse());
            const fetchLoader = createUnderTest();
            const request = createRequest();

            await loadUntilEnd(fetchLoader, request);

            expect(fetchStub).toHaveBeenCalledOnce();
            expect(request.customData.abortController).toBeUndefined();
            expect(request.customData.abort).toBeTypeOf('function');
        });

        describe('request timeout', () => {
            function createStalledReader() {
                return { read: vi.fn(() => new Promise(() => {})), cancel: vi.fn() };
            }

            it('ends a stalled request like an XHR timeout: ontimeout, then onloadend, no onabort', async () => {
                vi.useFakeTimers();
                stubFetch(createFetchResponse({ reader: createStalledReader() }));
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout: 100 });
                request.customData.ontimeout = vi.fn();
                const response = {};

                fetchLoader.load(request, response);
                await vi.advanceTimersByTimeAsync(99);
                expect(request.customData.ontimeout).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(1);

                expect(request.customData.ontimeout).toHaveBeenCalledExactlyOnceWith({
                    loaded: 0,
                    total: 0,
                    lengthComputable: false
                });
                expect(request.customData.onloadend).toHaveBeenCalledOnce();
                expect(request.customData.ontimeout).toHaveBeenCalledBefore(request.customData.onloadend);
                expect(request.customData.onabort).not.toHaveBeenCalled();
                expect(request.customData.abortController.signal.aborted).toBe(true);
                expect(response.status).toBe(0);
            });

            // Delivers one chunk per interval; after the last chunk the stream ends or stalls
            function createSlowReader({ chunks, interval, stallAtEnd = false }) {
                let sent = 0;
                return {
                    read: vi.fn(() => {
                        if (sent === chunks && stallAtEnd) {
                            return new Promise(() => {});
                        }
                        const result = sent === chunks ?
                            { value: undefined, done: true } :
                            { value: new Uint8Array(4), done: false };
                        sent++;
                        return new Promise((resolve) => setTimeout(() => resolve(result), interval));
                    }),
                    cancel: vi.fn()
                };
            }

            it('does not end a request that takes longer than the timeout while chunks keep arriving', async () => {
                vi.useFakeTimers();
                stubFetch(createFetchResponse({ reader: createSlowReader({ chunks: 5, interval: 80 }) }));
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout: 100 });
                request.customData.ontimeout = vi.fn();
                const response = {};

                fetchLoader.load(request, response);
                await vi.advanceTimersByTimeAsync(1000);

                expect(request.customData.ontimeout).not.toHaveBeenCalled();
                expect(request.customData.onloadend).toHaveBeenCalledOnce();
                expect(response.status).toBe(200);
            });

            it('ends a request that stalls after some chunks once no data arrived for the timeout', async () => {
                vi.useFakeTimers();
                stubFetch(createFetchResponse({
                    reader: createSlowReader({ chunks: 2, interval: 80, stallAtEnd: true })
                }));
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout: 100 });
                request.customData.ontimeout = vi.fn();

                fetchLoader.load(request, {});
                await vi.advanceTimersByTimeAsync(259);
                expect(request.customData.ontimeout).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(1);

                expect(request.customData.ontimeout).toHaveBeenCalledOnce();
                expect(request.customData.onloadend).toHaveBeenCalledOnce();
            });

            it('restarts the timeout when the response headers arrive', async () => {
                vi.useFakeTimers();
                vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => {
                    setTimeout(() => resolve(createFetchResponse({ reader: createStalledReader() })), 80);
                })));
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout: 100 });
                request.customData.ontimeout = vi.fn();

                fetchLoader.load(request, {});
                await vi.advanceTimersByTimeAsync(179);
                expect(request.customData.ontimeout).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(1);

                expect(request.customData.ontimeout).toHaveBeenCalledOnce();
            });

            it('ends a request whose response headers never arrive', async () => {
                vi.useFakeTimers();
                vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout: 100 });
                request.customData.ontimeout = vi.fn();

                fetchLoader.load(request, {});
                await vi.advanceTimersByTimeAsync(100);

                expect(request.customData.ontimeout).toHaveBeenCalledOnce();
                expect(request.customData.onloadend).toHaveBeenCalledOnce();
            });

            it('cancels the reader when the browser has no abort controller', async () => {
                vi.useFakeTimers();
                vi.stubGlobal('AbortController', undefined);
                const reader = createStalledReader();
                stubFetch(createFetchResponse({ reader }));
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout: 100 });
                request.customData.ontimeout = vi.fn();

                fetchLoader.load(request, {});
                await vi.advanceTimersByTimeAsync(100);

                expect(reader.cancel).toHaveBeenCalledOnce();
                expect(request.customData.ontimeout).toHaveBeenCalledOnce();
                expect(request.customData.onloadend).toHaveBeenCalledOnce();
                expect(request.customData.onabort).not.toHaveBeenCalled();
            });

            it('cancels a response that arrives after the timeout when the browser has no abort controller', async () => {
                vi.useFakeTimers();
                vi.stubGlobal('AbortController', undefined);
                let resolveFetch;
                vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => {
                    resolveFetch = resolve;
                })));
                const fetchResponse = createFetchResponse();
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout: 100 });
                const response = {};

                fetchLoader.load(request, response);
                await vi.advanceTimersByTimeAsync(100);
                resolveFetch(fetchResponse);
                await vi.advanceTimersByTimeAsync(0);

                expect(fetchResponse.body.getReader).not.toHaveBeenCalled();
                expect(fetchResponse.body.cancel).toHaveBeenCalledOnce();
                expect(response.status).toBe(0);
                expect(request.customData.onloadend).toHaveBeenCalledOnce();
            });

            it('ends the request once when fetch() rejects after the timeout and the browser has no abort controller', async () => {
                vi.useFakeTimers();
                vi.stubGlobal('AbortController', undefined);
                vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve, reject) => {
                    setTimeout(() => reject(new TypeError('Failed to fetch')), 150);
                })));
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout: 100 });

                fetchLoader.load(request, {});
                await vi.advanceTimersByTimeAsync(100);
                expect(request.customData.onloadend).toHaveBeenCalledOnce();
                await vi.advanceTimersByTimeAsync(100);

                expect(request.customData.onloadend).toHaveBeenCalledOnce();
            });

            it('does not fire after the request completed', async () => {
                vi.useFakeTimers();
                stubFetch(createFetchResponse({ reader: createReader([{ bytes: new Uint8Array(4) }]) }));
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout: 100 });
                request.customData.ontimeout = vi.fn();

                fetchLoader.load(request, {});
                await vi.advanceTimersByTimeAsync(1000);

                expect(request.customData.ontimeout).not.toHaveBeenCalled();
                expect(request.customData.onloadend).toHaveBeenCalledOnce();
            });

            it('does not fire after the request was aborted', async () => {
                vi.useFakeTimers();
                stubFetch(createFetchResponse({ reader: createStalledReader() }));
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout: 100 });
                request.customData.ontimeout = vi.fn();

                fetchLoader.load(request, {});
                await vi.advanceTimersByTimeAsync(10);
                request.customData.abort();
                await vi.advanceTimersByTimeAsync(1000);

                expect(request.customData.ontimeout).not.toHaveBeenCalled();
                expect(request.customData.onloadend).not.toHaveBeenCalled();
            });

            it('does not fire after a network error', async () => {
                vi.useFakeTimers();
                vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout: 100 });
                request.customData.ontimeout = vi.fn();

                fetchLoader.load(request, {});
                await vi.advanceTimersByTimeAsync(1000);

                expect(request.customData.ontimeout).not.toHaveBeenCalled();
                expect(request.customData.onloadend).toHaveBeenCalledOnce();
            });

            it.each([0, undefined])('applies no timeout when the timeout is %s', async (timeout) => {
                vi.useFakeTimers();
                stubFetch(createFetchResponse({ reader: createStalledReader() }));
                const fetchLoader = createUnderTest();
                const request = createRequest({ timeout });
                request.customData.ontimeout = vi.fn();

                fetchLoader.load(request, {});
                await vi.advanceTimersByTimeAsync(60000);

                expect(request.customData.ontimeout).not.toHaveBeenCalled();
                expect(request.customData.onloadend).not.toHaveBeenCalled();
            });
        });
    });

    describe('response', () => {
        it('copies status, status text, url and all headers into the response', async () => {
            stubFetch(createFetchResponse({
                status: 206,
                statusText: 'Partial Content',
                url: 'https://cdn-b.example.com/video/segment-1.m4s',
                headers: { 'Content-Type': 'video/mp4', 'CMSD-Dynamic': '"cdn";etp=100' }
            }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            const response = {};

            await loadUntilEnd(fetchLoader, request, response);

            expect(response.status).toBe(206);
            expect(response.statusText).toBe('Partial Content');
            expect(response.url).toBe('https://cdn-b.example.com/video/segment-1.m4s');
            expect(response.headers).toEqual({ 'content-type': 'video/mp4', 'cmsd-dynamic': '"cdn";etp=100' });
        });

        it('stores the reader of the response body in the custom data', async () => {
            const reader = createReader([]);
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();

            await loadUntilEnd(fetchLoader, request);

            expect(request.customData.reader).toBe(reader);
        });
    });

    describe('errors', () => {
        it('calls onloadend without a progress event when fetch rejects', async () => {
            vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            const response = {};

            await loadUntilEnd(fetchLoader, request, response);

            expect(request.customData.onloadend).toHaveBeenCalledOnce();
            expect(request.customData.onprogress).not.toHaveBeenCalled();
            expect(response.status).toBeUndefined();
        });

        it('rejects nothing when fetch fails after onloadend was removed', async () => {
            const onUnhandledRejection = vi.fn();
            window.addEventListener('unhandledrejection', onUnhandledRejection);
            let rejectFetch;
            vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve, reject) => {
                rejectFetch = reject;
            })));
            const fetchLoader = createUnderTest();
            const request = createRequest();

            fetchLoader.load(request, {});
            const readOnloadend = vi.fn();
            Object.defineProperty(request.customData, 'onloadend', { get: readOnloadend });
            rejectFetch(new TypeError('Failed to fetch'));
            // Wait until the error handler has checked onloadend, then for the rejection tracking of the browser
            await vi.waitFor(() => expect(readOnloadend).toHaveBeenCalled());
            await new Promise((resolve) => setTimeout(resolve, 50));
            window.removeEventListener('unhandledrejection', onUnhandledRejection);

            expect(onUnhandledRejection).not.toHaveBeenCalled();
        });

        it('calls onloadend without the final progress event when reading the body fails', async () => {
            setCalculationMode(DOWNLOADED_DATA);
            const reader = createReader([{ bytes: createBox('mdat', 32), at: 10 }, { error: new TypeError('network') }]);
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            const response = {};

            await loadUntilEnd(fetchLoader, request, response);

            expect(request.customData.onloadend).toHaveBeenCalledOnce();
            expect(finalProgressEvent(request)).toBeUndefined();
            expect(response.data).toBeUndefined();
        });
    });

    describe('AbortError without a call to abort()', () => {
        const createAbortError = () => new DOMException('External cancellation', 'AbortError');

        it('calls onloadend when fetch() rejects', async () => {
            vi.stubGlobal('fetch', vi.fn(() => Promise.reject(createAbortError())));
            const request = createRequest({ timeout: 0 });

            createUnderTest().load(request, {});

            await vi.waitFor(() => expect(request.customData.onloadend).toHaveBeenCalledOnce());
            expect(request.customData.onabort).not.toHaveBeenCalled();
        });

        it('calls onloadend when the response stream fails', async () => {
            stubFetch(new Response(new ReadableStream({
                start: (controller) => controller.error(createAbortError())
            })));
            const request = createRequest({ timeout: 0 });

            createUnderTest().load(request, {});

            await vi.waitFor(() => expect(request.customData.onloadend).toHaveBeenCalledOnce());
            expect(request.customData.onabort).not.toHaveBeenCalled();
        });
    });

    describe('errors without a reason', () => {
        it('calls onloadend when fetch() rejects without a reason', async () => {
            vi.stubGlobal('fetch', vi.fn(() => Promise.reject()));
            const request = createRequest();

            createUnderTest().load(request, {});

            await vi.waitFor(() => expect(request.customData.onloadend).toHaveBeenCalledOnce());
        });

        it('calls onloadend when the response stream errors without a reason', async () => {
            stubFetch(new Response(new ReadableStream({ start: (controller) => controller.error() })));
            const request = createRequest();

            createUnderTest().load(request, {});

            await vi.waitFor(() => expect(request.customData.onloadend).toHaveBeenCalledOnce());
        });
    });

    describe('reading the response body', () => {
        beforeEach(() => {
            setCalculationMode(DOWNLOADED_DATA);
        });

        it('signals the first byte once while no box is complete', async () => {
            const box = createBox('mdat', 64, 1);
            const reader = createReader([{ bytes: box.subarray(0, 20) }, { bytes: box.subarray(20, 40) }]);
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();

            await loadUntilEnd(fetchLoader, request);

            const firstByteEvents = request.customData.onprogress.mock.calls
                .filter(([event]) => event.noTrace && event.data === undefined);
            expect(firstByteEvents).toEqual([[{ lengthComputable: false, noTrace: true }]]);
        });

        it('passes each completed mdat box on as progress data without a trace', async () => {
            const firstMdat = createBox('mdat', 32, 1);
            const secondMdat = createBox('mdat', 48, 2);
            const reader = createReader([{ bytes: firstMdat }, { bytes: secondMdat }]);
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();

            await loadUntilEnd(fetchLoader, request);

            const dataEvents = progressEventsWithData(request);
            expect(dataEvents.map((event) => new Uint8Array(event.data))).toEqual([firstMdat, secondMdat]);
            expect(dataEvents.every((event) => event.lengthComputable === false && event.noTrace)).toBe(true);
        });

        it('passes a completed moov box on as progress data', async () => {
            const initSegment = concat(createBox('ftyp', 24, 1), createBox('moov', 40, 2));
            stubFetch(createFetchResponse({ reader: createReader([{ bytes: initSegment }]) }));
            const fetchLoader = createUnderTest();
            const request = createRequest();

            await loadUntilEnd(fetchLoader, request);

            expect(progressEventsWithData(request).map((event) => new Uint8Array(event.data))).toEqual([initSegment]);
        });

        it('passes on the data up to the last completed box and keeps the rest for the next chunk', async () => {
            const moof = createBox('moof', 24, 1);
            const mdat = createBox('mdat', 40, 2);
            const nextMoof = createBox('moof', 24, 3);
            const nextMdat = createBox('mdat', 40, 4);
            const stream = concat(moof, mdat, nextMoof, nextMdat);
            const reader = createReader([
                { bytes: stream.slice(0, 30) },
                { bytes: stream.slice(30, 80) },
                { bytes: stream.slice(80) }
            ]);
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();

            await loadUntilEnd(fetchLoader, request);

            expect(progressEventsWithData(request).map((event) => new Uint8Array(event.data)))
                .toEqual([concat(moof, mdat), concat(nextMoof, nextMdat)]);
        });

        it('skips empty chunks and keeps reading', async () => {
            const mdat = createBox('mdat', 32, 1);
            const reader = createReader([{ bytes: new Uint8Array(0) }, { bytes: undefined }, { bytes: mdat }]);
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();

            await loadUntilEnd(fetchLoader, request);

            expect(reader.read).toHaveBeenCalledTimes(4);
            expect(request.customData.onprogress).toHaveBeenCalledTimes(2);
            expect(finalProgressEvent(request)).toEqual(expect.objectContaining({ loaded: 32, total: 32 }));
        });

        it('reports the total bytes with a trace and then calls onloadend when the body is complete', async () => {
            const reader = createReader([
                { bytes: createBox('mdat', 100), at: 100 },
                { bytes: createBox('mdat', 100), at: 110 },
                { bytes: createBox('mdat', 100), at: 120 },
                { bytes: createBox('mdat', 100), at: 200 }
            ]);
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            const response = {};

            await loadUntilEnd(fetchLoader, request, response);

            const { onprogress, onloadend } = request.customData;
            const finalCall = onprogress.mock.calls.findIndex(([event]) => event.lengthComputable);
            expect(finalProgressEvent(request)).toEqual({ loaded: 400, total: 400, lengthComputable: true, time: 20 });
            expect(onprogress.mock.invocationCallOrder[finalCall]).toBeLessThan(onloadend.mock.invocationCallOrder[0]);
        });

        it('stores an empty buffer as response data when all boxes were passed on', async () => {
            stubFetch(createFetchResponse({ reader: createReader([{ bytes: createBox('mdat', 32) }]) }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            const response = {};

            await loadUntilEnd(fetchLoader, request, response);

            expect(response.data).toBeInstanceOf(ArrayBuffer);
            expect(response.data.byteLength).toBe(0);
        });

        it('stores the data of an incomplete box as response data', async () => {
            const partialMdat = createBox('mdat', 64, 5).slice(0, 20);
            stubFetch(createFetchResponse({ reader: createReader([{ bytes: partialMdat }]) }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            const response = {};

            await loadUntilEnd(fetchLoader, request, response);

            expect(new Uint8Array(response.data)).toEqual(partialMdat);
        });

        it('stores the whole chunk instead of the trailing box as response data', async () => {
            const mdat = createBox('mdat', 40, 1);
            const trailingBox = createBox('free', 16, 2);
            const chunk = concat(mdat, trailingBox);
            stubFetch(createFetchResponse({ reader: createReader([{ bytes: chunk }]) }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            const response = {};

            await loadUntilEnd(fetchLoader, request, response);

            expect(progressEventsWithData(request).map((event) => new Uint8Array(event.data))).toEqual([mdat]);
            // Current behaviour, not the intended one (#5291): response.data is the buffer behind the remaining
            // subarray, so the mdat that was already passed on as progress data is delivered a second time
            expect(new Uint8Array(response.data)).toEqual(chunk);
        });

        it('uses Date.now for the chunk timestamps when performance.now is not available', async () => {
            let now = 0;
            vi.spyOn(Date, 'now').mockImplementation(() => now);
            const reader = createReader([
                { bytes: createBox('mdat', 100) },
                { bytes: createBox('mdat', 100) },
                { bytes: createBox('mdat', 100) },
                { bytes: createBox('mdat', 100) }
            ]);
            const read = reader.read.getMockImplementation();
            const times = [100, 110, 120, 200];
            reader.read.mockImplementation(() => {
                now = times.shift() ?? now;
                return read();
            });
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            vi.stubGlobal('performance', {});

            await loadUntilEnd(fetchLoader, request);
            vi.unstubAllGlobals();

            // Average gap: (200 - 100) / 3 gaps = 33.3. The gaps of 10 count, the gap of 80 does not
            expect(finalProgressEvent(request).time).toBe(20);
        });
    });

    describe('moof parsing download time', () => {
        const MOOF_SIZE = 16;
        const MDAT_SIZE = 84;

        // One read for each moof and each mdat; chunkTimes holds [moof arrival, mdat arrival] per chunk
        function createChunkedReader(chunkTimes) {
            return createReader(chunkTimes.flatMap(([moofAt, mdatAt]) => [
                { bytes: createBox('moof', MOOF_SIZE), at: moofAt },
                { bytes: createBox('mdat', MDAT_SIZE), at: mdatAt }
            ]));
        }

        async function loadChunks(reader) {
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            await loadUntilEnd(fetchLoader, request);
            return finalProgressEvent(request);
        }

        beforeEach(() => {
            setCalculationMode(MOOF_PARSING);
        });

        it('derives the download time from the average throughput of all chunks but the last', async () => {
            const reader = createChunkedReader([[100, 110], [120, 125], [140, 141.5]]);

            const finalEvent = await loadChunks(reader);

            // chunk throughputs 8 * 100 / 10 = 80 and 8 * 100 / 5 = 160 bit/ms, average 120; 300 bytes * 8 / 120
            expect(finalEvent).toEqual({ loaded: 300, total: 300, lengthComputable: true, time: 20 });
        });

        it('warns and falls back to moof parsing when the calculation mode is unknown', async () => {
            const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() };
            vi.spyOn(Debug(context).getInstance(), 'getLogger').mockReturnValue(logger);
            setCalculationMode('lowLatencyDownloadTimeCalculationModeAast');
            const reader = createChunkedReader([[100, 110], [120, 125], [140, 141.5]]);

            const finalEvent = await loadChunks(reader);

            expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('lowLatencyDownloadTimeCalculationModeAast'));
            // same result as with moof parsing: 300 bytes * 8 / 120 bit/ms
            expect(finalEvent.time).toBe(20);
        });

        it('passes the moof and mdat of each chunk on together as progress data', async () => {
            stubFetch(createFetchResponse({ reader: createChunkedReader([[100, 110], [120, 130]]) }));
            const fetchLoader = createUnderTest();
            const request = createRequest();

            await loadUntilEnd(fetchLoader, request);

            expect(progressEventsWithData(request).map((event) => event.data.byteLength)).toEqual([100, 100]);
        });

        it('accumulates chunks that took at most 1 ms until they span more than 1 ms', async () => {
            const reader = createChunkedReader([[100, 100.5], [101, 101.5], [102, 103], [104, 110]]);

            const finalEvent = await loadChunks(reader);

            // the first two chunks span 100 to 101.5: 8 * 200 / 1.5 bit/ms; the third: 8 * 100 / 1 bit/ms is
            // short again and spans 1 ms only, so it is not counted
            const throughput = 8 * 200 / 1.5;
            expect(finalEvent.time).toBeCloseTo(400 * 8 / throughput);
        });

        it('restarts the accumulation after a chunk that took longer than 1 ms', async () => {
            const reader = createChunkedReader([[100, 100.5], [110, 120], [121, 121.5], [122, 123], [130, 140]]);

            const finalEvent = await loadChunks(reader);

            // the short first chunk is dropped by the long second one (8 * 100 / 10 = 80 bit/ms); the accumulation
            // starts again at 121 and spans 2 ms with the fourth chunk: 8 * 200 / 2 = 800 bit/ms
            expect(finalEvent.time).toBeCloseTo(500 * 8 / ((80 + 800) / 2));
        });

        [
            { title: 'fewer than three chunks', chunkTimes: [[100, 110], [120, 130]] },
            { title: 'only chunks that span at most 1 ms', chunkTimes: [[100, 100.2], [100.3, 100.5], [100.6, 101]] }
        ].forEach(({ title, chunkTimes }) => {
            it(`reports no download time for ${title}`, async () => {
                const reader = createChunkedReader(chunkTimes);

                const finalEvent = await loadChunks(reader);

                expect(finalEvent.time).toBeNull();
            });
        });

        it('warns and skips chunks without an mdat end time when a moof has no mdat', async () => {
            const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() };
            vi.spyOn(Debug(context).getInstance(), 'getLogger').mockReturnValue(logger);
            const reader = createReader([
                { bytes: createBox('moof', MOOF_SIZE), at: 100 },
                { bytes: createBox('mdat', MDAT_SIZE), at: 110 },
                { bytes: createBox('moof', MOOF_SIZE), at: 120 },
                { bytes: createBox('mdat', MDAT_SIZE), at: 130 },
                { bytes: createBox('moof', MOOF_SIZE), at: 140 }
            ]);

            const finalEvent = await loadChunks(reader);

            expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Moof: 2, Mdat: 1'));
            // only the first chunk counts: 8 * 100 / 10 = 80 bit/ms
            expect(finalEvent.time).toBe(216 * 8 / 80);
        });

        it('takes the moof arrival time from the read that completes the moof box', async () => {
            const moof = createBox('moof', MOOF_SIZE);
            const reader = createReader([
                { bytes: moof.slice(0, 10), at: 100 },
                { bytes: moof.slice(10), at: 105 },
                { bytes: createBox('mdat', MDAT_SIZE), at: 110 },
                { bytes: createBox('moof', MOOF_SIZE), at: 120 },
                { bytes: createBox('mdat', MDAT_SIZE), at: 130 },
                { bytes: createBox('moof', MOOF_SIZE), at: 140 },
                { bytes: createBox('mdat', MDAT_SIZE), at: 150 }
            ]);

            const finalEvent = await loadChunks(reader);

            // 8 * 100 / 5 = 160 and 8 * 100 / 10 = 80 bit/ms, average 120; 300 bytes * 8 / 120
            expect(finalEvent.time).toBe(20);
        });

        it('counts every box from the moof to the end of the mdat as bytes of the chunk', async () => {
            const reader = createReader([
                { bytes: createBox('moof', MOOF_SIZE), at: 100 },
                { bytes: createBox('free', 16), at: 105 },
                { bytes: createBox('mdat', MDAT_SIZE), at: 110 },
                { bytes: createBox('moof', MOOF_SIZE), at: 120 },
                { bytes: createBox('mdat', MDAT_SIZE), at: 130 },
                { bytes: createBox('moof', MOOF_SIZE), at: 140 },
                { bytes: createBox('mdat', MDAT_SIZE), at: 150 }
            ]);

            const finalEvent = await loadChunks(reader);

            // 8 * 116 / 10 and 8 * 100 / 10 bit/ms
            const throughput = (8 * 116 / 10 + 80) / 2;
            expect(finalEvent.time).toBeCloseTo(316 * 8 / throughput);
        });
    });

    describe('abort', () => {
        it('does nothing after the request completed', async () => {
            stubFetch(createFetchResponse({ reader: createReader([{ bytes: new Uint8Array(4) }]) }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            await loadUntilEnd(fetchLoader, request);

            request.customData.abort();

            expect(request.customData.abortController.signal.aborted).toBe(false);
            expect(request.customData.onabort).not.toHaveBeenCalled();
        });

        it('does not call onloadend when fetch() rejects after an abort and the browser has no abort controller', async () => {
            vi.stubGlobal('AbortController', undefined);
            let rejectFetch;
            vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve, reject) => {
                rejectFetch = reject;
            })));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            fetchLoader.load(request, {});

            request.customData.abort();
            rejectFetch(new TypeError('Failed to fetch'));
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(request.customData.onloadend).not.toHaveBeenCalled();
        });

        it('does nothing after the request failed', async () => {
            vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            await loadUntilEnd(fetchLoader, request);

            request.customData.abort();

            expect(request.customData.abortController.signal.aborted).toBe(false);
            expect(request.customData.onabort).not.toHaveBeenCalled();
        });

        it('does nothing after the request timed out', async () => {
            vi.useFakeTimers();
            stubFetch(createFetchResponse({ reader: { read: vi.fn(() => new Promise(() => {})), cancel: vi.fn() } }));
            const fetchLoader = createUnderTest();
            const request = createRequest({ timeout: 100 });
            fetchLoader.load(request, {});
            await vi.advanceTimersByTimeAsync(100);
            request.customData.onabort.mockClear();

            request.customData.abort();

            expect(request.customData.onabort).not.toHaveBeenCalled();
        });

        it('does nothing without abort controller after the request completed', async () => {
            vi.stubGlobal('AbortController', undefined);
            const reader = createReader([{ bytes: new Uint8Array(4) }]);
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            await loadUntilEnd(fetchLoader, request);

            request.customData.abort();

            expect(reader.cancel).not.toHaveBeenCalled();
            expect(request.customData.onabort).not.toHaveBeenCalled();
        });

        it('aborts the abort controller, which calls onabort and aborts the fetch request', async () => {
            const fetchStub = stubFetch(createFetchResponse());
            const fetchLoader = createUnderTest();
            const request = createRequest();
            fetchLoader.load(request, {});

            request.customData.abort();

            expect(request.customData.abortController.signal.aborted).toBe(true);
            expect(request.customData.onabort).toHaveBeenCalledOnce();
            expect(fetchStub.mock.calls[0][0].signal.aborted).toBe(true);
        });

        it('cancels the reader when the browser has no abort controller', async () => {
            vi.stubGlobal('AbortController', undefined);
            const reader = { read: vi.fn(() => new Promise(() => {})), cancel: vi.fn() };
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            fetchLoader.load(request, {});
            await vi.waitFor(() => expect(request.customData.reader).toBe(reader));

            request.customData.abort();

            expect(reader.cancel).toHaveBeenCalledOnce();
            expect(request.customData.onabort).toHaveBeenCalledOnce();
        });

        it('swallows the error when cancelling a closed reader fails', async () => {
            vi.stubGlobal('AbortController', undefined);
            const reader = { read: vi.fn(() => new Promise(() => {})), cancel: vi.fn(() => {
                throw new TypeError('reader closed');
            }) };
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest({ onabort: vi.fn() });
            fetchLoader.load(request, {});
            await vi.waitFor(() => expect(request.customData.reader).toBe(reader));

            expect(() => request.customData.abort()).not.toThrow();

            expect(reader.cancel).toHaveBeenCalledOnce();
            expect(request.onabort).not.toHaveBeenCalled();
        });

        it('calls onabort and cancels the late response when the browser has no abort controller and no headers arrived', async () => {
            vi.stubGlobal('AbortController', undefined);
            let resolveFetch;
            vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => {
                resolveFetch = resolve;
            })));
            const fetchResponse = createFetchResponse();
            const fetchLoader = createUnderTest();
            const request = createRequest();
            fetchLoader.load(request, {});

            request.customData.abort();

            expect(request.customData.onabort).toHaveBeenCalledOnce();
            resolveFetch(fetchResponse);
            await vi.waitFor(() => expect(fetchResponse.body.cancel).toHaveBeenCalledOnce());
            expect(fetchResponse.body.getReader).not.toHaveBeenCalled();
            expect(request.customData.onloadend).not.toHaveBeenCalled();
        });

        it('calls onabort once when a request is aborted twice and the browser has no abort controller', async () => {
            vi.stubGlobal('AbortController', undefined);
            const reader = { read: vi.fn(() => new Promise(() => {})), cancel: vi.fn() };
            stubFetch(createFetchResponse({ reader }));
            const fetchLoader = createUnderTest();
            const request = createRequest();
            fetchLoader.load(request, {});
            await vi.waitFor(() => expect(request.customData.reader).toBe(reader));

            request.customData.abort();
            request.customData.abort();

            expect(reader.cancel).toHaveBeenCalledOnce();
            expect(request.customData.onabort).toHaveBeenCalledOnce();
        });

        it('aborts the request when called on the loader with the request as argument', () => {
            stubFetch(createFetchResponse());
            const fetchLoader = createUnderTest();
            const request = createRequest();
            fetchLoader.load(request, {});

            fetchLoader.abort(request);

            expect(request.customData.abortController.signal.aborted).toBe(true);
            expect(request.customData.onabort).toHaveBeenCalledOnce();
        });

        it('does nothing when called on the loader without a request', () => {
            const fetchLoader = createUnderTest();

            expect(() => fetchLoader.abort()).not.toThrow();
        });
    });

    describe('reset', () => {
        it('leaves a running request untouched', () => {
            stubFetch(createFetchResponse());
            const fetchLoader = createUnderTest();
            const request = createRequest();
            fetchLoader.load(request, {});

            fetchLoader.reset();

            expect(request.customData.abortController.signal.aborted).toBe(false);
            expect(request.customData.onabort).not.toHaveBeenCalled();
        });
    });
});
