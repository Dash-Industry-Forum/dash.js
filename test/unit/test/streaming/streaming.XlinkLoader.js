import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import XlinkLoader from '../../../../src/streaming/XlinkLoader.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Errors from '../../../../src/core/errors/Errors.js';
import DashJSError from '../../../../src/streaming/vo/DashJSError.js';
import TextRequest from '../../../../src/streaming/vo/TextRequest.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';

describe('XlinkLoader', () => {
    const RESOLVE_TO_ZERO = 'urn:mpeg:dash:resolve-to-zero:2013';
    const XLINK_URL = 'https://example.com/period.xml';

    let context;
    let urlLoaderStub;
    let urlLoaderConfig;
    let onElementLoaded;

    function createUnderTest(overrides = {}) {
        return XlinkLoader(context).create({ errHandler: {}, dashMetrics: {}, mediaPlayerModel: {}, ...overrides });
    }

    // The config of the n-th urlLoader.load call, with its success and error callbacks.
    function loadCall(index = 0) {
        return urlLoaderStub.load.mock.calls[index][0];
    }

    beforeEach(() => {
        context = {};
        urlLoaderStub = { load: vi.fn(), abort: vi.fn() };
        FactoryMaker.extend('URLLoader', (config) => {
            urlLoaderConfig = config;
            return urlLoaderStub;
        }, false, context);
        onElementLoaded = vi.fn();
        EventBus(context).getInstance().on(Events.XLINK_ELEMENT_LOADED, onElementLoaded);
    });

    describe('create', () => {
        it('creates the URLLoader with the error handler, metrics, player model and errors', () => {
            const errHandler = {};
            const dashMetrics = {};
            const mediaPlayerModel = {};

            createUnderTest({ errHandler, dashMetrics, mediaPlayerModel });

            expect(urlLoaderConfig).toEqual({ errHandler, dashMetrics, mediaPlayerModel, errors: Errors });
            expect(urlLoaderConfig.errHandler).toBe(errHandler);
        });

        it('creates the URLLoader with only the errors when no config is given', () => {
            XlinkLoader(context).create();

            expect(urlLoaderConfig).toEqual({
                errHandler: undefined,
                dashMetrics: undefined,
                mediaPlayerModel: undefined,
                errors: Errors
            });
        });
    });

    describe('load', () => {
        it('resolves a resolve-to-zero element without a request and without an error', () => {
            const xlinkLoader = createUnderTest();
            const element = {};
            const resolveObject = {};

            xlinkLoader.load(RESOLVE_TO_ZERO, element, resolveObject);

            expect(urlLoaderStub.load).not.toHaveBeenCalled();
            expect(element).toEqual({ resolved: true, resolvedContent: null });
            expect(onElementLoaded).toHaveBeenCalledOnce();
            expect(onElementLoaded).toHaveBeenCalledWith(expect.objectContaining({
                element,
                resolveObject,
                error: null
            }));
        });

        it('requests the url as an xlink expansion text request', () => {
            const xlinkLoader = createUnderTest();

            xlinkLoader.load(XLINK_URL, {}, {});

            expect(urlLoaderStub.load).toHaveBeenCalledOnce();
            const request = loadCall().request;
            expect(request).toBeInstanceOf(TextRequest);
            expect(request.url).toBe(XLINK_URL);
            expect(request.type).toBe(HTTPRequest.XLINK_EXPANSION_TYPE);
            expect(onElementLoaded).not.toHaveBeenCalled();
        });

        it('stores the loaded content in the element and dispatches XLINK_ELEMENT_LOADED without an error', () => {
            const xlinkLoader = createUnderTest();
            const element = {};
            const resolveObject = {};
            xlinkLoader.load(XLINK_URL, element, resolveObject);

            loadCall().success('<Period id="1"/>');

            expect(element).toEqual({ resolved: true, resolvedContent: '<Period id="1"/>' });
            expect(onElementLoaded).toHaveBeenCalledWith(expect.objectContaining({
                element,
                resolveObject,
                error: null
            }));
        });

        [
            { name: 'the request fails', complete: (call) => call.error() },
            { name: 'the response is empty', complete: (call) => call.success('') }
        ].forEach(({ name, complete }) => {
            it(`dispatches XLINK_ELEMENT_LOADED with a loading error when ${name}`, () => {
                const xlinkLoader = createUnderTest();
                const element = {};
                xlinkLoader.load(XLINK_URL, element, {});

                complete(loadCall());

                expect(element).toEqual({ resolved: true, resolvedContent: null });
                const error = onElementLoaded.mock.calls[0][0].error;
                expect(error).toBeInstanceOf(DashJSError);
                expect(error.code).toBe(Errors.XLINK_LOADER_LOADING_FAILURE_ERROR_CODE);
                expect(error.message).toBe(Errors.XLINK_LOADER_LOADING_FAILURE_ERROR_MESSAGE + XLINK_URL);
            });
        });
    });

    describe('reset', () => {
        it('aborts the URLLoader once, also when reset is called twice', () => {
            const xlinkLoader = createUnderTest();

            xlinkLoader.reset();
            xlinkLoader.reset();

            expect(urlLoaderStub.abort).toHaveBeenCalledOnce();
        });
    });
});
