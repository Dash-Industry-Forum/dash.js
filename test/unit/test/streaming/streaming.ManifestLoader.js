import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ManifestLoader from '../../../../src/streaming/ManifestLoader.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Errors from '../../../../src/core/errors/Errors.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import DashJSError from '../../../../src/streaming/vo/DashJSError.js';
import TextRequest from '../../../../src/streaming/vo/TextRequest.js';
import URLUtils from '../../../../src/streaming/utils/URLUtils.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('ManifestLoader', () => {
    const MPD_URL = 'https://example.com/live/manifest.mpd';
    const MPD_DATA = '<MPD type="static"><Period id="1"/></MPD>';
    const MSS_DATA = '<SmoothStreamingMedia MajorVersion="2"/>';

    let context;
    let eventBus;
    let settings;
    let debug;
    let urlLoaderStub;
    let urlLoaderConfig;
    let xlinkControllerStub;
    let xlinkControllerConfig;
    let parserStub;
    let parserConfig;

    function createUnderTest(overrides = {}) {
        return ManifestLoader(context).create({
            debug,
            settings,
            errHandler: {},
            dashMetrics: {},
            mediaPlayerModel: {},
            ...overrides
        });
    }

    // Replaces the DashParser the loader creates for MPD content with parserStub.
    function stubDashParser() {
        FactoryMaker.extend('DashParser', (config) => {
            parserConfig = config;
            return parserStub;
        }, false, context);
    }

    function createMssHandler() {
        return {
            createMssParser: vi.fn(() => parserStub),
            createMssFragmentProcessor: vi.fn(),
            registerEvents: vi.fn(),
            reset: vi.fn()
        };
    }

    // The config of the n-th urlLoader.load call, with its success and error callbacks.
    function loadCall(index = 0) {
        return urlLoaderStub.load.mock.calls[index][0];
    }

    function listen(event) {
        const handler = vi.fn();
        eventBus.on(event, handler);
        return handler;
    }

    function loadAndRespond({ url = MPD_URL, data = MPD_DATA, textStatus = 'OK', responseURL, loaderConfig } = {}) {
        const manifestLoader = createUnderTest(loaderConfig);
        manifestLoader.load(url);
        loadCall().success(data, textStatus, responseURL);
        return manifestLoader;
    }

    function expectParsingFailure(onLoaded, url = MPD_URL) {
        expect(onLoaded).toHaveBeenCalledOnce();
        const event = onLoaded.mock.calls[0][0];
        expect(event.manifest).toBeNull();
        expect(event.error).toBeInstanceOf(DashJSError);
        expect(event.error.code).toBe(Errors.MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE);
        expect(event.error.message).toBe(Errors.MANIFEST_LOADER_PARSING_FAILURE_ERROR_MESSAGE + url);
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        settings = Settings(context).getInstance();
        debug = new DebugMock();
        urlLoaderStub = { load: vi.fn(), abort: vi.fn() };
        FactoryMaker.extend('URLLoader', (config) => {
            urlLoaderConfig = config;
            return urlLoaderStub;
        }, false, context);
        xlinkControllerStub = { setParser: vi.fn(), resolveManifestOnLoad: vi.fn(), reset: vi.fn() };
        FactoryMaker.extend('XlinkController', (config) => {
            xlinkControllerConfig = config;
            return xlinkControllerStub;
        }, false, context);
        parserStub = { parse: vi.fn(() => ({ Period: [{ id: '1' }] })) };
    });

    describe('create', () => {
        it('creates the URLLoader and the XlinkController with the collaborators from the config', () => {
            const errHandler = {};
            const dashMetrics = {};
            const mediaPlayerModel = {};

            createUnderTest({ errHandler, dashMetrics, mediaPlayerModel });

            expect(urlLoaderConfig).toEqual({
                errHandler,
                dashMetrics,
                mediaPlayerModel,
                urlUtils: URLUtils(context).getInstance(),
                constants: Constants,
                dashConstants: DashConstants,
                errors: Errors
            });
            expect(urlLoaderConfig.urlUtils).toBe(URLUtils(context).getInstance());
            expect(xlinkControllerConfig).toEqual({ errHandler, dashMetrics, mediaPlayerModel, settings });
            expect(xlinkControllerConfig.errHandler).toBe(errHandler);
            expect(xlinkControllerConfig.settings).toBe(settings);
        });
    });

    describe('load', () => {
        it('dispatches MANIFEST_LOADING_STARTED and loads an MPD text request', () => {
            const onStarted = listen(Events.MANIFEST_LOADING_STARTED);
            const manifestLoader = createUnderTest();

            manifestLoader.load(MPD_URL);

            const request = loadCall().request;
            expect(request).toBeInstanceOf(TextRequest);
            expect(request.url).toBe(MPD_URL);
            expect(request.type).toBe(HTTPRequest.MPD_TYPE);
            expect(request.startDate).toBeInstanceOf(Date);
            expect(request.serviceLocation).toBeNull();
            expect(request.queryParams).toBeUndefined();
            expect(onStarted).toHaveBeenCalledOnce();
            expect(onStarted).toHaveBeenCalledWith(expect.objectContaining({ request }));
        });

        it('sets the service location and the query parameters on the request', () => {
            const manifestLoader = createUnderTest();
            const queryParams = { token: 'abc' };

            manifestLoader.load(MPD_URL, 'cdn-a', queryParams);

            const request = loadCall().request;
            expect(request.serviceLocation).toBe('cdn-a');
            expect(request.queryParams).toBe(queryParams);
        });
    });

    describe('when the request succeeds', () => {
        it('parses MPD content with a DashParser and resolves the xlinks of the manifest', () => {
            stubDashParser();
            const manifest = { Period: [{ id: '1' }] };
            parserStub.parse.mockReturnValue(manifest);
            const onOriginalLoaded = listen(Events.ORIGINAL_MANIFEST_LOADED);

            loadAndRespond();

            expect(parserConfig).toEqual({ debug });
            expect(parserStub.parse).toHaveBeenCalledWith(MPD_DATA);
            expect(xlinkControllerStub.setParser).toHaveBeenCalledWith(parserStub);
            expect(xlinkControllerStub.resolveManifestOnLoad).toHaveBeenCalledOnce();
            expect(xlinkControllerStub.resolveManifestOnLoad).toHaveBeenCalledWith(manifest);
            expect(onOriginalLoaded).toHaveBeenCalledWith(expect.objectContaining({ originalManifest: MPD_DATA }));
        });

        it('parses MPD content with the real DashParser', () => {
            loadAndRespond();

            const manifest = xlinkControllerStub.resolveManifestOnLoad.mock.calls[0][0];
            expect(manifest.type).toBe('static');
            expect(manifest.Period[0].id).toBe('1');
        });

        it('sets url, original url, base uri and loaded time on the manifest', () => {
            stubDashParser();
            const manifest = { Period: [{ id: '1' }] };
            parserStub.parse.mockReturnValue(manifest);

            loadAndRespond();

            expect(manifest.url).toBe(MPD_URL);
            expect(manifest.originalUrl).toBe(MPD_URL);
            expect(manifest.baseUri).toBe('https://example.com/live/');
            expect(manifest.loadedTime).toBeInstanceOf(Date);
        });

        it('keeps an original url that the parser already set', () => {
            stubDashParser();
            const manifest = { originalUrl: 'https://example.com/first.mpd' };
            parserStub.parse.mockReturnValue(manifest);

            loadAndRespond();

            expect(manifest.originalUrl).toBe('https://example.com/first.mpd');
            expect(manifest.url).toBe(MPD_URL);
        });

        it('uses the response url and its base uri when the request was redirected', () => {
            stubDashParser();
            const manifest = {};
            parserStub.parse.mockReturnValue(manifest);

            loadAndRespond({ responseURL: 'https://cdn-b.example.com/redirected/manifest.mpd' });

            expect(manifest.url).toBe('https://cdn-b.example.com/redirected/manifest.mpd');
            expect(manifest.originalUrl).toBe('https://cdn-b.example.com/redirected/manifest.mpd');
            expect(manifest.baseUri).toBe('https://cdn-b.example.com/redirected/');
        });

        it('uses the request url when the response url is the same', () => {
            stubDashParser();
            const manifest = {};
            parserStub.parse.mockReturnValue(manifest);

            loadAndRespond({ responseURL: MPD_URL });

            expect(manifest.url).toBe(MPD_URL);
            expect(manifest.baseUri).toBe('https://example.com/live/');
        });

        it('resolves a relative url against the page location', () => {
            stubDashParser();
            const manifest = {};
            parserStub.parse.mockReturnValue(manifest);
            const expectedUrl = new URL('streams/manifest.mpd', window.location.href).href;

            loadAndRespond({ url: 'streams/manifest.mpd' });

            expect(manifest.url).toBe(expectedUrl);
            expect(manifest.baseUri).toBe(expectedUrl.substring(0, expectedUrl.lastIndexOf('/') + 1));
        });

        // HTTPLoader passes a GET response without a body to the error callback, so this path is reached only by a
        // loader that reports success with the status text 'No Content'
        it('dispatches INTERNAL_MANIFEST_LOADED with a null manifest when the loader reports success with No Content', () => {
            stubDashParser();
            const onLoaded = listen(Events.INTERNAL_MANIFEST_LOADED);

            loadAndRespond({ data: '', textStatus: 'No Content' });

            expect(onLoaded).toHaveBeenCalledOnce();
            expect(onLoaded.mock.calls[0][0].manifest).toBeNull();
            expect(onLoaded.mock.calls[0][0].error).toBeUndefined();
            expect(parserStub.parse).not.toHaveBeenCalled();
            expect(xlinkControllerStub.resolveManifestOnLoad).not.toHaveBeenCalled();
        });

        it('ignores the response when the loader was reset before', () => {
            stubDashParser();
            const onLoaded = listen(Events.INTERNAL_MANIFEST_LOADED);
            const onOriginalLoaded = listen(Events.ORIGINAL_MANIFEST_LOADED);
            const manifestLoader = createUnderTest();
            manifestLoader.load(MPD_URL);
            manifestLoader.reset();

            loadCall().success(MPD_DATA, 'OK');

            expect(parserStub.parse).not.toHaveBeenCalled();
            expect(onLoaded).not.toHaveBeenCalled();
            expect(onOriginalLoaded).not.toHaveBeenCalled();
        });

        it('reuses the parser of the first response for later responses', () => {
            stubDashParser();
            const mssHandler = createMssHandler();
            const manifestLoader = createUnderTest({ mssHandler });
            manifestLoader.load(MPD_URL);
            manifestLoader.load(MPD_URL);

            loadCall(0).success(MPD_DATA, 'OK');
            loadCall(1).success(MSS_DATA, 'OK');

            expect(mssHandler.createMssParser).not.toHaveBeenCalled();
            expect(parserStub.parse).toHaveBeenNthCalledWith(2, MSS_DATA);
        });

        it('creates a DashParser for MPD Patch content', () => {
            stubDashParser();
            const patch = '<Patch mpdId="1"/>';

            loadAndRespond({ data: patch });

            expect(parserStub.parse).toHaveBeenCalledWith(patch);
        });

        it('creates the MSS parser, fragment processor and events for Smooth Streaming content', () => {
            const mssHandler = createMssHandler();

            loadAndRespond({ data: MSS_DATA, loaderConfig: { mssHandler } });

            expect(mssHandler.createMssParser).toHaveBeenCalledOnce();
            expect(mssHandler.createMssFragmentProcessor).toHaveBeenCalledOnce();
            expect(mssHandler.registerEvents).toHaveBeenCalledOnce();
            expect(parserStub.parse).toHaveBeenCalledWith(MSS_DATA);
            expect(xlinkControllerStub.setParser).toHaveBeenCalledWith(parserStub);
        });

        [
            { name: 'Smooth Streaming content without an MSS handler', data: MSS_DATA },
            { name: 'content that is neither MPD nor Smooth Streaming', data: '<html></html>' }
        ].forEach(({ name, data }) => {
            it(`dispatches INTERNAL_MANIFEST_LOADED with a parsing error for ${name}`, () => {
                const onLoaded = listen(Events.INTERNAL_MANIFEST_LOADED);

                loadAndRespond({ data });

                expectParsingFailure(onLoaded);
                expect(xlinkControllerStub.setParser).not.toHaveBeenCalled();
            });
        });

        [
            { name: 'the parser throws', parse: () => { throw new Error('bad xml'); } },
            { name: 'the parser returns no manifest', parse: () => null }
        ].forEach(({ name, parse }) => {
            it(`dispatches INTERNAL_MANIFEST_LOADED with a parsing error when ${name}`, () => {
                stubDashParser();
                parserStub.parse.mockImplementation(parse);
                const onLoaded = listen(Events.INTERNAL_MANIFEST_LOADED);
                const onOriginalLoaded = listen(Events.ORIGINAL_MANIFEST_LOADED);

                loadAndRespond();

                expectParsingFailure(onLoaded);
                expect(xlinkControllerStub.resolveManifestOnLoad).not.toHaveBeenCalled();
                expect(onOriginalLoaded).not.toHaveBeenCalled();
            });
        });

        it('reports the request url, not the redirected url, in a parsing error', () => {
            stubDashParser();
            parserStub.parse.mockReturnValue(null);
            const onLoaded = listen(Events.INTERNAL_MANIFEST_LOADED);

            loadAndRespond({ responseURL: 'https://cdn-b.example.com/manifest.mpd' });

            expectParsingFailure(onLoaded, MPD_URL);
        });
    });

    describe('duration mismatch fix', () => {
        function twoPeriods() {
            return [{ duration: 30 }, { duration: 40 }];
        }

        function loadManifest(manifest) {
            stubDashParser();
            parserStub.parse.mockReturnValue(manifest);
            loadAndRespond();
            return manifest;
        }

        it('sets the duration to the sum of the period durations when the manifest duration is longer', () => {
            const manifest = loadManifest({ mediaPresentationDuration: 100, Period: twoPeriods() });

            expect(manifest.mediaPresentationDuration).toBe(70);
            expect(debug.log.warn).toMatch(/Media presentation duration greater than duration of all periods/);
        });

        it('sets the duration to the end of the last period when there is a gap between the periods', () => {
            const manifest = loadManifest({
                mediaPresentationDuration: 100,
                Period: [{ start: 0, duration: 30 }, { start: 50, duration: 40 }]
            });

            expect(manifest.mediaPresentationDuration).toBe(90);
        });

        it('sets the duration to the end of the last period when a period without a duration is followed by a period with a start', () => {
            const manifest = loadManifest({
                mediaPresentationDuration: 100,
                Period: [{ start: 0 }, { start: 30, duration: 40 }]
            });

            expect(manifest.mediaPresentationDuration).toBe(70);
        });

        [
            {
                name: 'the last period ends at the manifest duration after a gap',
                manifest: {
                    mediaPresentationDuration: 90,
                    Period: [{ start: 0, duration: 30 }, { start: 50, duration: 40 }]
                },
                expected: 90
            },
            {
                name: 'the manifest duration is not longer than the periods',
                manifest: { mediaPresentationDuration: 70, Period: [{ duration: 30 }, { duration: 40 }] },
                expected: 70
            },
            {
                name: 'a period has no duration',
                manifest: { mediaPresentationDuration: 100, Period: [{ duration: 30 }, {}] },
                expected: 100
            },
            {
                name: 'there is only one period',
                manifest: { mediaPresentationDuration: 100, Period: [{ duration: 30 }] },
                expected: 100
            },
            {
                name: 'there are no periods',
                manifest: { mediaPresentationDuration: 100 },
                expected: 100
            },
            {
                name: 'the manifest has no duration',
                manifest: { mediaPresentationDuration: 0, Period: [{ duration: 30 }, { duration: 40 }] },
                expected: 0
            }
        ].forEach(({ name, manifest, expected }) => {
            it(`keeps the manifest duration when ${name}`, () => {
                loadManifest(manifest);

                expect(manifest.mediaPresentationDuration).toBe(expected);
                expect(debug.log.warn).toBeUndefined();
            });
        });

        it('keeps the manifest duration when the fix is disabled', () => {
            settings.update({ streaming: { enableManifestDurationMismatchFix: false } });

            const manifest = loadManifest({ mediaPresentationDuration: 100, Period: twoPeriods() });

            expect(manifest.mediaPresentationDuration).toBe(100);
        });

        it('keeps the manifest duration when no settings are given', () => {
            settings = undefined;

            const manifest = loadManifest({ mediaPresentationDuration: 100, Period: twoPeriods() });

            expect(manifest.mediaPresentationDuration).toBe(100);
            expect(xlinkControllerStub.resolveManifestOnLoad).toHaveBeenCalledWith(manifest);
        });
    });

    describe('when the request fails', () => {
        it('dispatches INTERNAL_MANIFEST_LOADED with a loading error', () => {
            const onLoaded = listen(Events.INTERNAL_MANIFEST_LOADED);
            const manifestLoader = createUnderTest();
            manifestLoader.load(MPD_URL);

            loadCall().error(loadCall().request, 'Not Found', 'status 404');

            expect(onLoaded).toHaveBeenCalledOnce();
            const event = onLoaded.mock.calls[0][0];
            expect(event.manifest).toBeNull();
            expect(event.error).toBeInstanceOf(DashJSError);
            expect(event.error.code).toBe(Errors.MANIFEST_LOADER_LOADING_FAILURE_ERROR_CODE);
            expect(event.error.message).toBe(
                `${Errors.MANIFEST_LOADER_LOADING_FAILURE_ERROR_MESSAGE}${MPD_URL}, status 404`
            );
        });
    });

    describe('XLINK_READY', () => {
        it('dispatches INTERNAL_MANIFEST_LOADED with the resolved manifest', () => {
            const onLoaded = listen(Events.INTERNAL_MANIFEST_LOADED);
            createUnderTest();
            const manifest = { url: MPD_URL };

            eventBus.trigger(Events.XLINK_READY, { manifest });

            expect(onLoaded).toHaveBeenCalledOnce();
            expect(onLoaded).toHaveBeenCalledWith(expect.objectContaining({ manifest }));
        });
    });

    describe('reset', () => {
        it('stops listening to XLINK_READY', () => {
            const onLoaded = listen(Events.INTERNAL_MANIFEST_LOADED);
            const manifestLoader = createUnderTest();

            manifestLoader.reset();
            eventBus.trigger(Events.XLINK_READY, { manifest: {} });

            expect(onLoaded).not.toHaveBeenCalled();
        });

        it('resets the MSS handler and the XlinkController and aborts the URLLoader', () => {
            const mssHandler = createMssHandler();
            const manifestLoader = createUnderTest({ mssHandler });

            manifestLoader.reset();

            expect(mssHandler.reset).toHaveBeenCalledOnce();
            expect(xlinkControllerStub.reset).toHaveBeenCalledOnce();
            expect(urlLoaderStub.abort).toHaveBeenCalledOnce();
        });

        it('resets the XlinkController and aborts the URLLoader only once when called twice', () => {
            const manifestLoader = createUnderTest();

            manifestLoader.reset();
            manifestLoader.reset();

            expect(xlinkControllerStub.reset).toHaveBeenCalledOnce();
            expect(urlLoaderStub.abort).toHaveBeenCalledOnce();
        });
    });
});
