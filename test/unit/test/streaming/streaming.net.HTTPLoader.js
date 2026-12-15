import HTTPLoader from '../../../../src/streaming/net/HTTPLoader.js';
import Errors from '../../../../src/core/errors/Errors.js';
import ErrorHandler from '../../../../src/streaming/utils/ErrorHandler.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import DashMetrics from '../../../../src/dash/DashMetrics.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';
import ServiceDescriptionControllerMock from '../../mocks/ServiceDescriptionControllerMock.js';
import {HTTPRequest} from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import Settings from '../../../../src/core/Settings.js';
import BoxParser from '../../../../src/streaming/utils/BoxParser.js';
import CmcdController from '../../../../src/streaming/controllers/CmcdController.js';
import ClientDataReportingController from '../../../../src/streaming/controllers/ClientDataReportingController.js';

import {vi} from 'vite-plus/test';
import {expect} from 'chai';
import {fakeXhr} from 'nise';
import sinon from 'sinon';

const context = {};

let errHandler;
let dashMetrics;
let mediaPlayerModelMock;
let httpLoader;
let settings = Settings(context).getInstance();

describe('HTTPLoader', function () {
    let serviceDescriptionControllerMock = new ServiceDescriptionControllerMock();
    let clientDataReportingController,
        cmcdController,
        requests;

    function _createHttpLoader(boxParser) {
        return HTTPLoader(context).create({
            errHandler: errHandler,
            dashMetrics: dashMetrics,
            mediaPlayerModel: mediaPlayerModelMock,
            boxParser: boxParser,
            errors: Errors
        });
    }

    function _createCallbacks(overrides = {}) {
        return {
            success: overrides.success || sinon.spy(),
            complete: overrides.complete || sinon.spy(),
            error: overrides.error || sinon.spy()
        };
    }

    beforeEach(function () {
        settings.reset();
        mediaPlayerModelMock = new MediaPlayerModelMock();
        errHandler = ErrorHandler(context).getInstance();
        dashMetrics = DashMetrics(context).getInstance();
        clientDataReportingController = ClientDataReportingController(context).getInstance();
        cmcdController = CmcdController(context).getInstance();

        clientDataReportingController.setConfig({
            serviceDescriptionController: serviceDescriptionControllerMock,
        });

        cmcdController.setConfig({
            serviceDescriptionController: serviceDescriptionControllerMock,
        });

        window.XMLHttpRequest = fakeXhr.useFakeXMLHttpRequest();

        requests = [];
        window.XMLHttpRequest.onCreate = function (xhr) {
            requests.push(xhr);
        };
    });

    afterEach(function () {
        serviceDescriptionControllerMock.reset();
        window.XMLHttpRequest.restore();
        mediaPlayerModelMock = null;
        httpLoader = null;
        requests = null;
    });

    it('should throw an exception when attempting to call load and config parameter has not been set properly', () => {
        httpLoader = HTTPLoader(context).create({mediaPlayerModel: mediaPlayerModelMock, errors: Errors});
        expect(httpLoader.load.bind(httpLoader, {request: {}})).to.throw('config object is not correct or missing');
    });

    it('should use XHRLoader if it is not an arraybuffer request even if availabilityTimeComplete is set to false', async () => {
        const callbacks = _createCallbacks();

        httpLoader = _createHttpLoader();

        await httpLoader.load({
            request: {
                responseType: 'json',
                type: HTTPRequest.MEDIA_SEGMENT_TYPE,
                availabilityTimeComplete: false
            },
            success: callbacks.success,
            complete: callbacks.complete,
            error: callbacks.error
        });

        expect(requests.length).to.equal(1);
        requests[0].respond(200);
    });

    it('should use XHRLoader and call success and complete callback when load is called successfully', async () => {
        let resolveOnComplete;
        const completePromise = new Promise((resolve) => {
            resolveOnComplete = resolve;
        });
        const callbacks = _createCallbacks();
        callbacks.complete = sinon.spy(() => resolveOnComplete());

        httpLoader = _createHttpLoader();

        await httpLoader.load({
            request: {},
            success: callbacks.success,
            complete: callbacks.complete,
            error: callbacks.error
        });

        expect(requests.length).to.equal(1);
        requests[0].respond(200, {}, 'ok');
        await completePromise;

        sinon.assert.calledOnce(callbacks.success);
        sinon.assert.calledOnce(callbacks.complete);
        expect(callbacks.success.calledBefore(callbacks.complete)).to.be.true; // jshint ignore:line
    });

    it('should call success and not retry when a POST returns 200 with an empty body', async () => {
        let resolveOnComplete;
        const completePromise = new Promise((resolve) => {
            resolveOnComplete = resolve;
        });
        const callbacks = _createCallbacks();
        callbacks.complete = sinon.spy(() => resolveOnComplete());

        httpLoader = _createHttpLoader();

        await httpLoader.load({
            request: { method: HTTPRequest.POST },
            success: callbacks.success,
            complete: callbacks.complete,
            error: callbacks.error
        });

        expect(requests.length).to.equal(1);
        requests[0].respond(200, {}, '');
        await completePromise;

        // Only one request fired (no retry), success was called.
        expect(requests.length).to.equal(1);
        sinon.assert.calledOnce(callbacks.success);
        sinon.assert.calledOnce(callbacks.complete);
        sinon.assert.notCalled(callbacks.error);
    });

    it('should set resourceTiming.responseStart on the performance.now() clock, not epoch time', async () => {
        const customParametersModel = CustomParametersModel(context).getInstance();
        let capturedRequest;
        let capturedResponse;
        let resolveOnComplete;
        const completePromise = new Promise((resolve) => {
            resolveOnComplete = resolve;
        });
        const callbacks = _createCallbacks({ complete: sinon.spy(() => resolveOnComplete()) });

        const requestInterceptor = (request) => {
            capturedRequest = request;
            return Promise.resolve(request);
        };
        const responseInterceptor = (response) => {
            capturedResponse = response;
            return Promise.resolve(response);
        };
        customParametersModel.addRequestInterceptor(requestInterceptor);
        customParametersModel.addResponseInterceptor(responseInterceptor);

        try {
            httpLoader = _createHttpLoader();

            await httpLoader.load({
                request: {},
                success: callbacks.success,
                complete: callbacks.complete,
                error: callbacks.error
            });

            // Simulate the first progress event with partial data, i.e. the first byte arriving
            capturedRequest.customData.onprogress({ lengthComputable: true, loaded: 5, total: 100 });

            requests[0].respond(200, {}, 'ok');
            await completePromise;

            const resourceTiming = capturedResponse.resourceTiming;
            // startTime and responseEnd use performance.now(); responseStart must be on the same
            // clock, otherwise derived durations (e.g. CMCD ttfb) become epoch-sized timestamps
            expect(resourceTiming.responseStart).to.be.at.least(resourceTiming.startTime);
            expect(resourceTiming.responseStart).to.be.at.most(performance.now());
        } finally {
            customParametersModel.removeRequestInterceptor(requestInterceptor);
            customParametersModel.removeResponseInterceptor(responseInterceptor);
        }
    });

    it('should abort and retry the intercepted replacement request on progress timeout', async () => {
        const customParametersModel = CustomParametersModel(context).getInstance();
        let originalRequest;
        let replacementRequest;
        let resolveRetry;
        const retryPromise = new Promise((resolve) => {
            resolveRetry = resolve;
        });

        const requestInterceptor = sinon.spy((request) => {
            if (!originalRequest) {
                originalRequest = request;
                replacementRequest = Object.assign({}, request, { customData: Object.assign({}, request.customData) });
                return Promise.resolve(replacementRequest);
            }
            resolveRetry();
            return Promise.resolve(request);
        });
        customParametersModel.addRequestInterceptor(requestInterceptor);
        settings.update({ streaming: { fragmentRequestProgressTimeout: 10 } });
        mediaPlayerModelMock.setRetryAttemptsForType(HTTPRequest.MEDIA_SEGMENT_TYPE, 1);
        mediaPlayerModelMock.setRetryIntervalForType(HTTPRequest.MEDIA_SEGMENT_TYPE, 0);

        try {
            httpLoader = _createHttpLoader();
            const callbacks = _createCallbacks();
            const abortCallback = sinon.spy();

            await httpLoader.load({
                request: { type: HTTPRequest.MEDIA_SEGMENT_TYPE },
                success: callbacks.success,
                complete: callbacks.complete,
                error: callbacks.error,
                abort: abortCallback
            });

            expect(originalRequest.customData.abort).to.be.undefined;
            expect(replacementRequest.customData.abort).to.be.a('function');
            const abortSpy = sinon.spy(replacementRequest.customData, 'abort');

            replacementRequest.customData.onprogress({ lengthComputable: true, loaded: 5, total: 100 });
            await retryPromise;

            sinon.assert.calledOnce(abortSpy);
            sinon.assert.notCalled(abortCallback);
            sinon.assert.calledTwice(requestInterceptor);
            expect(replacementRequest.customData.onabort).to.be.null;
            expect(replacementRequest.customData.xhr.onabort).to.be.null;
        } finally {
            customParametersModel.removeRequestInterceptor(requestInterceptor);
        }
    });

    [
        {
            title: 'AbortController',
            disableAbortController: false
        },
        {
            title: 'reader cancellation without AbortController',
            disableAbortController: true
        }
    ].forEach(({title, disableAbortController}) => {
        it(`should abort and retry an intercepted Fetch request on progress timeout using ${title}`, async () => {
            const customParametersModel = CustomParametersModel(context).getInstance();
            const sandbox = sinon.createSandbox();
            let originalRequest;
            let replacementRequest;
            let resolveRetry;
            let resolveRetryFetch;
            let resolveFirstProgress;
            let resolveComplete;
            const retryPromise = new Promise((resolve) => {
                resolveRetry = resolve;
            });
            const retryFetchPromise = new Promise((resolve) => {
                resolveRetryFetch = resolve;
            });
            const firstProgressPromise = new Promise((resolve) => {
                resolveFirstProgress = resolve;
            });
            const completePromise = new Promise((resolve) => {
                resolveComplete = resolve;
            });
            const callbacks = _createCallbacks({
                complete: sinon.spy(() => resolveComplete())
            });
            const abortCallback = sinon.spy();

            const requestInterceptor = sinon.spy((request) => {
                if (!originalRequest) {
                    originalRequest = request;
                    replacementRequest = Object.assign({}, request, { 
                        customData: Object.assign({}, request.customData) 
                    });
                    return Promise.resolve(replacementRequest);
                }
                resolveRetry();
                return Promise.resolve(request);
            });
            customParametersModel.addRequestInterceptor(requestInterceptor);

            if (disableAbortController) {
                sandbox.stub(window, 'AbortController').value(undefined);
            }

            const pendingResponse = new ReadableStream({
                start(controller) {
                    controller.enqueue(new Uint8Array([1, 2, 3]));
                }
            });
            const completedResponse = new ReadableStream({
                start(controller) {
                    controller.close();
                }
            });
            const fetchStub = sandbox.stub(window, 'fetch');
            fetchStub.onFirstCall().resolves(new Response(pendingResponse));
            fetchStub.onSecondCall().callsFake(() => {
                resolveRetryFetch();
                return Promise.resolve(new Response(completedResponse));
            });

            settings.update({ streaming: { fragmentRequestProgressTimeout: 25 } });
            mediaPlayerModelMock.setRetryAttemptsForType(HTTPRequest.MEDIA_SEGMENT_TYPE, 1);
            mediaPlayerModelMock.setRetryIntervalForType(HTTPRequest.MEDIA_SEGMENT_TYPE, 0);

            try {
                httpLoader = _createHttpLoader({
                    findLastTopIsoBoxCompleted: sinon.stub().returns({
                        found: false,
                        startOffsetOfLastCompletedBox: 0,
                        sizeOfLastCompletedBox: 0
                    })
                });

                await httpLoader.load({
                    request: {
                        url: 'https://example.com/segment.m4s',
                        method: 'GET',
                        responseType: 'arraybuffer',
                        type: HTTPRequest.MEDIA_SEGMENT_TYPE,
                        availabilityTimeComplete: false
                    },
                    success: callbacks.success,
                    complete: callbacks.complete,
                    error: callbacks.error,
                    abort: abortCallback,
                    progress: resolveFirstProgress
                });

                await firstProgressPromise;

                expect(originalRequest.customData.abort).to.be.undefined;
                expect(replacementRequest.customData.abort).to.be.a('function');

                const abortSpy = sinon.spy(replacementRequest.customData, 'abort');
                let cancellationSpy;
                if (disableAbortController) {
                    cancellationSpy = sinon.spy(replacementRequest.customData.reader, 'cancel');
                } else {
                    cancellationSpy = sinon.spy(replacementRequest.customData.abortController, 'abort');
                }

                await retryPromise;
                await retryFetchPromise;
                await completePromise;

                sinon.assert.calledOnce(abortSpy);
                sinon.assert.calledOnce(cancellationSpy);
                expect(replacementRequest.customData.cancelled).to.equal(true);
                sinon.assert.notCalled(abortCallback);
                sinon.assert.calledTwice(requestInterceptor);
                sinon.assert.calledTwice(fetchStub);
            } finally {
                customParametersModel.removeRequestInterceptor(requestInterceptor);
                sandbox.restore();
            }
        });
    });

    describe('progress timeout of a low latency Fetch request', () => {
        const BOX_SIZE = 4096;
        const CHUNKS = 16;
        const CHUNK_INTERVAL_MS = 25;

        // One mdat box in equal chunks. Nothing arrives after the given number of chunks
        function _stubFetch(deliveredChunks) {
            const box = new Uint8Array(BOX_SIZE);
            new DataView(box.buffer).setUint32(0, BOX_SIZE);
            box.set([0x6d, 0x64, 0x61, 0x74], 4);
            const chunkSize = BOX_SIZE / CHUNKS;
            let interval;
            const stream = new ReadableStream({
                start(controller) {
                    let sent = 0;
                    interval = setInterval(() => {
                        controller.enqueue(box.slice(sent * chunkSize, (sent + 1) * chunkSize));
                        sent++;
                        if (sent === deliveredChunks) {
                            clearInterval(interval);
                        }
                        if (sent === CHUNKS) {
                            controller.close();
                        }
                    }, CHUNK_INTERVAL_MS);
                },
                cancel() {
                    clearInterval(interval);
                }
            });
            vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(stream))));
        }

        function _load(progressTimeout) {
            settings.update({ streaming: { fragmentRequestProgressTimeout: progressTimeout } });
            mediaPlayerModelMock.setRetryAttemptsForType(HTTPRequest.MEDIA_SEGMENT_TYPE, 0);
            httpLoader = _createHttpLoader(BoxParser(context).getInstance());
            const callbacks = _createCallbacks();
            httpLoader.load({
                request: {
                    url: 'https://example.com/segment.m4s',
                    responseType: 'arraybuffer',
                    type: HTTPRequest.MEDIA_SEGMENT_TYPE,
                    availabilityTimeComplete: false
                },
                ...callbacks
            });
            return callbacks;
        }

        afterEach(() => {
            vi.unstubAllGlobals();
            sinon.restore();
        });

        it('should not abort a request that keeps receiving chunks of an incomplete box', async () => {
            _stubFetch(CHUNKS);

            // The box takes 400 ms, longer than the timeout, but a chunk arrives every 25 ms
            const callbacks = _load(200);

            await vi.waitFor(() => expect(callbacks.success.called || callbacks.error.called).to.equal(true), 3000);
            sinon.assert.calledOnce(callbacks.success);
            sinon.assert.notCalled(callbacks.error);
        });

        it('should record a stalled request with status 0', async () => {
            _stubFetch(2);
            const addHttpRequest = sinon.spy(dashMetrics, 'addHttpRequest');

            const callbacks = _load(100);

            await vi.waitFor(() => sinon.assert.calledOnce(callbacks.error), 3000);
            sinon.assert.notCalled(callbacks.success);
            sinon.assert.calledOnce(addHttpRequest);
            expect(addHttpRequest.firstCall.args[2]).to.equal(0);
        });
    });

    it('should abort only the stalled request on progress timeout when requests overlap', async () => {
        settings.update({ streaming: { fragmentRequestProgressTimeout: 10 } });
        mediaPlayerModelMock.setRetryAttemptsForType(HTTPRequest.MEDIA_SEGMENT_TYPE, 0);
        httpLoader = _createHttpLoader();
        const stalledRequestFailed = new Promise((resolve) => {
            httpLoader.load({
                request: { type: HTTPRequest.MEDIA_SEGMENT_TYPE },
                ..._createCallbacks({ error: resolve })
            });
        });
        const secondCallbacks = _createCallbacks();
        const secondAbort = sinon.spy();
        await httpLoader.load({
            request: { type: HTTPRequest.MEDIA_SEGMENT_TYPE },
            ...secondCallbacks,
            abort: secondAbort
        });
        expect(requests.length).to.equal(2);

        requests[0].onprogress({ lengthComputable: true, loaded: 5, total: 100 });
        await stalledRequestFailed;

        expect(requests[0].aborted).to.equal(true);
        expect(!!requests[1].aborted).to.equal(false);
        sinon.assert.notCalled(secondAbort);
        sinon.assert.notCalled(secondCallbacks.error);
    });

    [
        { status: 200, expectedCallback: 'success' },
        { status: 404, expectedCallback: 'error' }
    ].forEach(({ status, expectedCallback }) => {
        it(`should call ${expectedCallback} for status ${status} when an interceptor returns a new request without customData.request`, async () => {
            const customParametersModel = CustomParametersModel(context).getInstance();
            const requestInterceptor = ({ url, method, headers }) => {
                return Promise.resolve({ url, method, headers, customData: {} });
            };
            customParametersModel.addRequestInterceptor(requestInterceptor);
            mediaPlayerModelMock.setRetryAttemptsForType(HTTPRequest.MEDIA_SEGMENT_TYPE, 0);
            const addHttpRequest = sinon.spy(dashMetrics, 'addHttpRequest');
            const request = { url: 'https://example.com/segment.m4s', type: HTTPRequest.MEDIA_SEGMENT_TYPE };

            try {
                httpLoader = _createHttpLoader();
                const callbacks = _createCallbacks();
                await httpLoader.load({ request, ...callbacks });

                requests[0].respond(status, {}, 'body');

                await vi.waitFor(() => sinon.assert.calledOnce(callbacks[expectedCallback]));
                sinon.assert.calledOnce(addHttpRequest);
                expect(addHttpRequest.firstCall.args[0]).to.equal(request);
            } finally {
                addHttpRequest.restore();
                customParametersModel.removeRequestInterceptor(requestInterceptor);
            }
        });
    });

    describe('abort() with several active requests', () => {
        it('should abort every XHR request', async () => {
            httpLoader = _createHttpLoader();
            const abortCallbacks = [sinon.spy(), sinon.spy(), sinon.spy()];
            for (const abort of abortCallbacks) {
                await httpLoader.load({
                    request: { type: HTTPRequest.MEDIA_SEGMENT_TYPE },
                    ..._createCallbacks(),
                    abort
                });
            }

            httpLoader.abort();

            expect(requests.map((request) => !!request.aborted)).to.deep.equal([true, true, true]);
            await vi.waitFor(() => abortCallbacks.forEach((abort) => sinon.assert.calledOnce(abort)));
        });

        [
            { title: 'with AbortController', disableAbortController: false },
            { title: 'without AbortController', disableAbortController: true }
        ].forEach(({ title, disableAbortController }) => {
            it(`should abort every Fetch request ${title}`, async () => {
                const sandbox = sinon.createSandbox();
                if (disableAbortController) {
                    sandbox.stub(window, 'AbortController').value(undefined);
                }
                const signals = [];
                const cancelSpies = [];
                sandbox.stub(window, 'fetch').callsFake((request) => {
                    const cancel = sinon.spy();
                    signals.push(request.signal);
                    cancelSpies.push(cancel);
                    return Promise.resolve(new Response(new ReadableStream({
                        start(controller) {
                            controller.enqueue(new Uint8Array([1, 2, 3]));
                        },
                        cancel
                    })));
                });

                try {
                    httpLoader = _createHttpLoader({
                        findLastTopIsoBoxCompleted: sinon.stub().returns({
                            found: false,
                            startOffsetOfLastCompletedBox: 0,
                            sizeOfLastCompletedBox: 0
                        })
                    });
                    const progressSpies = [sinon.spy(), sinon.spy(), sinon.spy()];
                    for (const progress of progressSpies) {
                        await httpLoader.load({
                            request: {
                                url: 'https://example.com/segment.m4s',
                                method: 'GET',
                                responseType: 'arraybuffer',
                                type: HTTPRequest.MEDIA_SEGMENT_TYPE,
                                availabilityTimeComplete: false
                            },
                            ..._createCallbacks(),
                            progress
                        });
                    }
                    await vi.waitFor(() => progressSpies.forEach((progress) => sinon.assert.called(progress)));

                    httpLoader.abort();

                    const cancelled = disableAbortController ?
                        cancelSpies.map((cancel) => cancel.called) :
                        signals.map((signal) => signal.aborted);
                    expect(cancelled).to.deep.equal([true, true, true]);
                } finally {
                    sandbox.restore();
                }
            });
        });
    });

    it('should abort the intercepted replacement request when abort() is called', async () => {
        const customParametersModel = CustomParametersModel(context).getInstance();
        let originalRequest;
        let replacementRequest;

        const requestInterceptor = (request) => {
            originalRequest = request;
            replacementRequest = Object.assign({}, request, { customData: Object.assign({}, request.customData) });
            return Promise.resolve(replacementRequest);
        };
        customParametersModel.addRequestInterceptor(requestInterceptor);

        try {
            httpLoader = _createHttpLoader();
            const callbacks = _createCallbacks();

            await httpLoader.load({
                request: { type: HTTPRequest.MEDIA_SEGMENT_TYPE },
                success: callbacks.success,
                complete: callbacks.complete,
                error: callbacks.error
            });

            expect(originalRequest.customData.abort).to.be.undefined;
            const abortSpy = sinon.spy(replacementRequest.customData, 'abort');

            httpLoader.abort();

            sinon.assert.calledOnce(abortSpy);
            expect(requests[0].aborted).to.be.true;
        } finally {
            customParametersModel.removeRequestInterceptor(requestInterceptor);
        }
    });

    it('should use XHRLoader and call error and complete callback when load is called with error', async () => {
        let resolveOnError;
        const errorPromise = new Promise((resolve) => {
            resolveOnError = resolve;
        });
        const callbacks = _createCallbacks({
            error: sinon.spy(() => resolveOnError())
        });

        httpLoader = _createHttpLoader();

        await httpLoader.load({
            request: {},
            success: callbacks.success,
            complete: callbacks.complete,
            error: callbacks.error
        });

        expect(requests.length).to.equal(1);
        requests[0].respond(404);
        await errorPromise;

        sinon.assert.calledOnce(callbacks.error);
        sinon.assert.calledOnce(callbacks.complete);
        sinon.assert.notCalled(callbacks.success);
        expect(callbacks.error.calledBefore(callbacks.complete)).to.be.true; // jshint ignore:line
    });

    it('should send the byte range of the request as Range header', async () => {
        httpLoader = _createHttpLoader();

        await httpLoader.load({
            request: {
                url: 'https://example.com/video.webm',
                range: '0-8192',
                type: HTTPRequest.INDEX_SEGMENT_TYPE,
                responseType: 'arraybuffer'
            }
        });

        expect(requests.length).to.equal(1);
        expect(requests[0].requestHeaders.Range).to.equal('bytes=0-8192');
    });

    it('should call the error callback without a request when the config has no request', async () => {
        const callbacks = _createCallbacks();

        httpLoader = _createHttpLoader();

        await httpLoader.load({ error: callbacks.error });

        expect(requests.length).to.equal(0);
        sinon.assert.calledOnceWithExactly(callbacks.error, undefined, 'error');
    });

    it('should use XHRLoader if it is not a MEDIA_SEGMENT_TYPE request even if availabilityTimeComplete is set to false and it is an arraybuffer request', async () => {
        const callbacks = _createCallbacks();

        httpLoader = _createHttpLoader();

        await httpLoader.load({
            request: {
                responseType: 'arraybuffer',
                type: HTTPRequest.INIT_SEGMENT_TYPE,
                availabilityTimeComplete: false
            },
            success: callbacks.success,
            complete: callbacks.complete,
            error: callbacks.error
        });

        expect(requests.length).to.equal(1);
        requests[0].respond(200);
    });

    describe('request timeout selection', function () {
        [
            {
                title: 'should use manifest timeout for MPD requests',
                type: HTTPRequest.MPD_TYPE,
                responseType: '',
                expectedTimeout: 4321
            },
            {
                title: 'should use fragment timeout for media requests',
                type: HTTPRequest.MEDIA_SEGMENT_TYPE,
                responseType: 'arraybuffer',
                expectedTimeout: 9876
            },
            {
                title: 'should preserve no timeout for XLink requests',
                type: HTTPRequest.XLINK_EXPANSION_TYPE,
                responseType: '',
                expectedTimeout: 0
            },
            {
                title: 'should preserve no timeout for content steering requests',
                type: HTTPRequest.CONTENT_STEERING_TYPE,
                responseType: 'json',
                expectedTimeout: 0
            }
        ].forEach(({title, type, responseType, expectedTimeout}) => {
            it(title, async () => {
                settings.update({
                    streaming: {
                        manifestRequestTimeout: 4321,
                        fragmentRequestTimeout: 9876
                    }
                });

                httpLoader = _createHttpLoader();

                await httpLoader.load({
                    request: {
                        type,
                        responseType
                    }
                });

                expect(requests.length).to.equal(1);
                expect(requests[0].timeout).to.equal(expectedTimeout);
            });
        });

        it('should pick up timeout changes made via settings.update() after loader creation', async () => {
            settings.update({
                streaming: {
                    manifestRequestTimeout: 1000,
                    fragmentRequestTimeout: 2000
                }
            });

            httpLoader = _createHttpLoader();

            await httpLoader.load({
                request: {
                    type: HTTPRequest.MPD_TYPE,
                    responseType: ''
                }
            });

            expect(requests.length).to.equal(1);
            expect(requests[0].timeout).to.equal(1000);

            settings.update({
                streaming: {
                    manifestRequestTimeout: 5555
                }
            });

            await httpLoader.load({
                request: {
                    type: HTTPRequest.MPD_TYPE,
                    responseType: ''
                }
            });

            expect(requests.length).to.equal(2);
            expect(requests[1].timeout).to.equal(5555);
        });
    });
});
