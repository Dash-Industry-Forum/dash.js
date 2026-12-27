import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import FragmentLoader from '../../../../src/streaming/FragmentLoader.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Errors from '../../../../src/core/errors/Errors.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DashJSError from '../../../../src/streaming/vo/DashJSError.js';
import HeadRequest from '../../../../src/streaming/vo/HeadRequest.js';
import FragmentRequest from '../../../../src/streaming/vo/FragmentRequest.js';

describe('FragmentLoader', () => {
    const STREAM_ID = 'stream-1';
    const SEGMENT_URL = 'https://example.com/video/segment-1.m4s';

    let context;
    let eventBus;
    let urlLoaderStub;
    let urlLoaderConfig;

    function createUnderTest(overrides = {}) {
        return FragmentLoader(context).create({
            eventBus,
            events: Events,
            errors: Errors,
            streamId: STREAM_ID,
            ...overrides
        });
    }

    function createRequest() {
        const request = new FragmentRequest(SEGMENT_URL);
        request.mediaType = Constants.VIDEO;
        return request;
    }

    // The config of the n-th urlLoader.load call, with its callbacks.
    function loadCall(index = 0) {
        return urlLoaderStub.load.mock.calls[index][0];
    }

    function listen(event) {
        const handler = vi.fn();
        eventBus.on(event, handler);
        return handler;
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        urlLoaderStub = { load: vi.fn(), abort: vi.fn(), reset: vi.fn(), resetInitialSettings: vi.fn() };
        FactoryMaker.extend('URLLoader', (config) => {
            urlLoaderConfig = config;
            return urlLoaderStub;
        }, false, context);
    });

    describe('create', () => {
        it('creates the URLLoader with the collaborators from the config', () => {
            const config = {
                errHandler: {},
                dashMetrics: {},
                mediaPlayerModel: {},
                urlUtils: {},
                boxParser: {},
                dashConstants: {}
            };

            createUnderTest(config);

            expect(urlLoaderConfig).toEqual({ ...config, errors: Errors, constants: Constants });
            Object.keys(config).forEach((key) => expect(urlLoaderConfig[key]).toBe(config[key]));
        });

        it('creates a loader whose abort reaches the URLLoader when no config is given', () => {
            const fragmentLoader = FragmentLoader(context).create();

            fragmentLoader.abort();

            expect(urlLoaderConfig).toEqual(expect.objectContaining({ constants: Constants, errors: undefined }));
            expect(urlLoaderStub.abort).toHaveBeenCalledOnce();
        });
    });

    describe('checkForExistence', () => {
        it('sends a HEAD request for the url of the request', () => {
            const fragmentLoader = createUnderTest();

            fragmentLoader.checkForExistence(createRequest());

            const headRequest = loadCall().request;
            expect(headRequest).toBeInstanceOf(HeadRequest);
            expect(headRequest.url).toBe(SEGMENT_URL);
            expect(headRequest.checkForExistenceOnly).toBe(true);
        });

        [
            { name: 'succeeds', complete: (call) => call.success(), exists: true },
            { name: 'fails', complete: (call) => call.error(), exists: false }
        ].forEach(({ name, complete, exists }) => {
            it(`dispatches CHECK_FOR_EXISTENCE_COMPLETED with exists ${exists} when the HEAD request ${name}`, () => {
                const onCompleted = listen(Events.CHECK_FOR_EXISTENCE_COMPLETED);
                const fragmentLoader = createUnderTest();
                const request = createRequest();
                fragmentLoader.checkForExistence(request);

                complete(loadCall());

                expect(onCompleted).toHaveBeenCalledOnce();
                expect(onCompleted).toHaveBeenCalledWith(expect.objectContaining({ request, exists }));
            });
        });

        it('dispatches CHECK_FOR_EXISTENCE_COMPLETED with exists false and no request when there is no request', () => {
            const onCompleted = listen(Events.CHECK_FOR_EXISTENCE_COMPLETED);
            const fragmentLoader = createUnderTest();

            fragmentLoader.checkForExistence(undefined);

            expect(urlLoaderStub.load).not.toHaveBeenCalled();
            expect(onCompleted).toHaveBeenCalledWith(expect.objectContaining({ request: undefined, exists: false }));
        });
    });

    describe('load', () => {
        it('passes the request to the URLLoader', () => {
            const fragmentLoader = createUnderTest();
            const request = createRequest();

            fragmentLoader.load(request);

            expect(urlLoaderStub.load).toHaveBeenCalledOnce();
            expect(loadCall().request).toBe(request);
        });

        it('dispatches LOADING_COMPLETED with the response when the request succeeds', () => {
            const onCompleted = listen(Events.LOADING_COMPLETED);
            const fragmentLoader = createUnderTest();
            const request = createRequest();
            const data = new ArrayBuffer(8);
            fragmentLoader.load(request);

            loadCall().success(data);

            expect(onCompleted).toHaveBeenCalledOnce();
            expect(onCompleted).toHaveBeenCalledWith(expect.objectContaining({
                request,
                response: data,
                error: null,
                sender: fragmentLoader
            }));
        });

        it('dispatches LOADING_COMPLETED with a null response when the request succeeds without data', () => {
            const onCompleted = listen(Events.LOADING_COMPLETED);
            const fragmentLoader = createUnderTest();
            fragmentLoader.load(createRequest());

            loadCall().success(undefined);

            expect(onCompleted).toHaveBeenCalledWith(expect.objectContaining({ response: null, error: null }));
        });

        it('dispatches LOADING_COMPLETED with a loading error when the request fails', () => {
            const onCompleted = listen(Events.LOADING_COMPLETED);
            const fragmentLoader = createUnderTest();
            const request = createRequest();
            fragmentLoader.load(request);

            loadCall().error(request, 'Not Found', 'segment missing');

            const event = onCompleted.mock.calls[0][0];
            expect(event.request).toBe(request);
            expect(event.response).toBeNull();
            expect(event.sender).toBe(fragmentLoader);
            expect(event.error).toBeInstanceOf(DashJSError);
            expect(event.error).toEqual(expect.objectContaining({
                code: Errors.FRAGMENT_LOADER_LOADING_FAILURE_ERROR_CODE,
                message: 'segment missing',
                data: 'Not Found'
            }));
        });

        it('dispatches LOADING_COMPLETED with a null request error when there is no request', () => {
            const onCompleted = listen(Events.LOADING_COMPLETED);
            const fragmentLoader = createUnderTest();

            fragmentLoader.load(null);

            expect(urlLoaderStub.load).not.toHaveBeenCalled();
            const event = onCompleted.mock.calls[0][0];
            expect(event.request).toBeNull();
            expect(event.response).toBeNull();
            expect(event.error).toEqual(expect.objectContaining({
                code: Errors.FRAGMENT_LOADER_NULL_REQUEST_ERROR_CODE,
                message: Errors.FRAGMENT_LOADER_NULL_REQUEST_ERROR_MESSAGE
            }));
        });

        it('dispatches LOADING_PROGRESS but no LOADING_DATA_PROGRESS for a progress event without data', () => {
            const onProgress = listen(Events.LOADING_PROGRESS);
            const onDataProgress = listen(Events.LOADING_DATA_PROGRESS);
            const fragmentLoader = createUnderTest();
            const request = createRequest();
            const stream = {};
            fragmentLoader.load(request);

            loadCall().progress({ stream });

            expect(onProgress).toHaveBeenCalledOnce();
            expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ request, stream, streamId: STREAM_ID }));
            expect(onDataProgress).not.toHaveBeenCalled();
        });

        it('dispatches LOADING_PROGRESS and LOADING_DATA_PROGRESS for a progress event with data', () => {
            const onProgress = listen(Events.LOADING_PROGRESS);
            const onDataProgress = listen(Events.LOADING_DATA_PROGRESS);
            const fragmentLoader = createUnderTest();
            const request = createRequest();
            const data = new Uint8Array([1, 2, 3]);
            fragmentLoader.load(request);

            loadCall().progress({ data });

            expect(onProgress).toHaveBeenCalledOnce();
            expect(onDataProgress).toHaveBeenCalledOnce();
            expect(onDataProgress).toHaveBeenCalledWith(expect.objectContaining({
                request,
                response: data,
                error: null,
                sender: fragmentLoader
            }));
        });

        it('dispatches LOADING_ABANDONED with the media type when the request is aborted', () => {
            const onAbandoned = listen(Events.LOADING_ABANDONED);
            const fragmentLoader = createUnderTest();
            const request = createRequest();
            fragmentLoader.load(request);

            loadCall().abort(request);

            expect(onAbandoned).toHaveBeenCalledOnce();
            expect(onAbandoned).toHaveBeenCalledWith(expect.objectContaining({
                mediaType: Constants.VIDEO,
                request,
                sender: fragmentLoader
            }));
        });

        it('does not dispatch LOADING_ABANDONED when the abort callback has no request', () => {
            const onAbandoned = listen(Events.LOADING_ABANDONED);
            const fragmentLoader = createUnderTest();
            fragmentLoader.load(createRequest());

            loadCall().abort(undefined);

            expect(onAbandoned).not.toHaveBeenCalled();
        });
    });

    describe('abort', () => {
        it('aborts the URLLoader', () => {
            const fragmentLoader = createUnderTest();

            fragmentLoader.abort();

            expect(urlLoaderStub.abort).toHaveBeenCalledOnce();
        });
    });

    describe('resetInitialSettings', () => {
        it('resets the initial settings of the URLLoader', () => {
            const fragmentLoader = createUnderTest();

            fragmentLoader.resetInitialSettings();

            expect(urlLoaderStub.resetInitialSettings).toHaveBeenCalledOnce();
        });
    });

    describe('reset', () => {
        it('aborts and resets the URLLoader', () => {
            const fragmentLoader = createUnderTest();

            fragmentLoader.reset();

            expect(urlLoaderStub.abort).toHaveBeenCalledOnce();
            expect(urlLoaderStub.reset).toHaveBeenCalledOnce();
        });

        it('makes abort, resetInitialSettings and a second reset no-ops', () => {
            const fragmentLoader = createUnderTest();
            fragmentLoader.reset();
            urlLoaderStub.abort.mockClear();

            fragmentLoader.abort();
            fragmentLoader.resetInitialSettings();
            fragmentLoader.reset();

            expect(urlLoaderStub.abort).not.toHaveBeenCalled();
            expect(urlLoaderStub.resetInitialSettings).not.toHaveBeenCalled();
            expect(urlLoaderStub.reset).toHaveBeenCalledOnce();
        });
    });
});
