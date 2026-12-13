import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import DashParser from '../../../../src/dash/parser/DashParser.js';
import URLUtils from '../../../../src/streaming/utils/URLUtils.js';
import XlinkController from '../../../../src/streaming/controllers/XlinkController.js';
import Events from '../../../../src/core/events/Events.js';
import EventBus from '../../../../src/core/EventBus.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import DebugMock from '../../mocks/DebugMock.js';
import FileLoader from '../../helpers/FileLoader.js';

describe('XlinkController', () => {
    const MANIFEST_URL = 'https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd';
    const RESOLVE_TO_ZERO = 'urn:mpeg:dash:resolve-to-zero:2013';

    let context;
    let eventBus;
    let xlinkController;

    function createUnderTest(overrides = {}) {
        return XlinkController(context).create({ ...overrides });
    }

    function parseManifest(url, xml) {
        const parser = DashParser(context).create({ debug: new DebugMock(), errorHandler: new ErrorHandlerMock() });
        const manifest = parser.parse(xml);
        manifest.url = url;
        manifest.originalUrl = url;
        manifest.baseUri = URLUtils(context).getInstance().parseBaseUrl(url);
        return manifest;
    }

    function waitForXlinkReady() {
        return new Promise((resolve) => {
            eventBus.on(Events.XLINK_READY, resolve);
        });
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
    });

    afterEach(() => {
        xlinkController.reset();
        eventBus.reset();
    });

    describe('resolveManifestOnLoad', () => {
        it('dispatches XLINK_READY with the manifest when the manifest has no xlink elements', async () => {
            xlinkController = createUnderTest();
            const xml = await FileLoader.loadTextFile('/data/dash/manifest.xml');
            const manifest = parseManifest(MANIFEST_URL, xml);
            const xlinkReady = waitForXlinkReady();

            xlinkController.resolveManifestOnLoad(manifest);
            const event = await xlinkReady;

            expect(event.manifest).toBe(manifest);
            expect(event.manifest.url).toBe(MANIFEST_URL);
            // every ManifestLoader has an XlinkController of its own; the sender tells it which manifest is its own
            expect(event.sender).toBe(xlinkController);
        });
    });

    // The XlinkLoader is real; its URLLoader is a stub, so each xlink request is answered by the test.
    describe('with xlink elements', () => {
        let urlLoaderStub;
        let parser;
        let onXlinkReady;

        function mpd(periods) {
            return '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:xlink="http://www.w3.org/1999/xlink" ' +
                `type="static">${periods}</MPD>`;
        }

        function remotePeriod(href, actuate = 'onLoad') {
            return `<Period xlink:href="${href}" xlink:actuate="${actuate}"/>`;
        }

        function createResolving(periods) {
            xlinkController = createUnderTest();
            xlinkController.setParser(parser);
            const manifest = parser.parse(mpd(periods));
            xlinkController.resolveManifestOnLoad(manifest);
            return manifest;
        }

        function requestedUrls() {
            return urlLoaderStub.load.mock.calls.map(([config]) => config.request.url);
        }

        function respond(index, content) {
            urlLoaderStub.load.mock.calls[index][0].success(content);
        }

        function fail(index) {
            urlLoaderStub.load.mock.calls[index][0].error();
        }

        function periodIds(manifest) {
            return manifest.Period.map((period) => period.id);
        }

        beforeEach(() => {
            urlLoaderStub = { load: vi.fn(), abort: vi.fn() };
            FactoryMaker.extend('URLLoader', () => urlLoaderStub, false, context);
            parser = DashParser(context).create({ debug: new DebugMock() });
            onXlinkReady = vi.fn();
            eventBus.on(Events.XLINK_READY, onXlinkReady);
        });

        it('dispatches XLINK_READY at once when the manifest has no periods, also without a config', () => {
            xlinkController = XlinkController(context).create();
            const manifest = { url: MANIFEST_URL };

            xlinkController.resolveManifestOnLoad(manifest);

            expect(urlLoaderStub.load).not.toHaveBeenCalled();
            expect(onXlinkReady).toHaveBeenCalledOnce();
            expect(onXlinkReady).toHaveBeenCalledWith(expect.objectContaining({ manifest }));
        });

        it('requests only the onLoad period links and removes resolve-to-zero periods', () => {
            const manifest = createResolving(
                '<Period id="local"/>' +
                remotePeriod('https://example.com/period.xml') +
                remotePeriod(RESOLVE_TO_ZERO) +
                remotePeriod('https://example.com/later.xml', 'onRequest')
            );

            expect(requestedUrls()).toEqual(['https://example.com/period.xml']);
            expect(manifest.Period).toHaveLength(3);
            expect(manifest.Period[2]['xlink:href']).toBe('https://example.com/later.xml');
            expect(onXlinkReady).not.toHaveBeenCalled();
        });

        it('replaces a resolved period with the periods of the response at the same position', () => {
            const manifest = createResolving(
                '<Period id="first"/>' + remotePeriod('https://example.com/period.xml') + '<Period id="last"/>'
            );

            respond(0, '<Period id="remote-a" start="PT10S"/><Period id="remote-b"/>');

            expect(periodIds(manifest)).toEqual(['first', 'remote-a', 'remote-b', 'last']);
            expect(onXlinkReady).toHaveBeenCalledOnce();
            expect(onXlinkReady).toHaveBeenCalledWith(expect.objectContaining({ manifest }));
        });

        it('applies the object iron to the manifest after merging resolved elements back', () => {
            const ironRun = vi.spyOn(parser.getIron(), 'run');
            const manifest = createResolving(remotePeriod('https://example.com/period.xml'));
            ironRun.mockClear();
            let periodIdsAtRun;
            ironRun.mockImplementation((m) => {
                periodIdsAtRun = periodIds(m);
            });

            respond(0, '<Period id="remote"/>');

            expect(ironRun).toHaveBeenCalledOnce();
            expect(ironRun).toHaveBeenCalledWith(manifest);
            expect(periodIdsAtRun).toEqual(['remote']);
        });

        it('wraps the response after its xml declaration before parsing it', () => {
            const parseXml = vi.spyOn(parser, 'parseXml');
            const manifest = createResolving(remotePeriod('https://example.com/period.xml'));

            respond(0, '<?xml version="1.0" encoding="UTF-8"?><Period id="remote"/>');

            expect(parseXml).toHaveBeenCalledWith(
                '<?xml version="1.0" encoding="UTF-8"?><response><Period id="remote"/></response>'
            );
            expect(periodIds(manifest)).toEqual(['remote']);
            expect(onXlinkReady).toHaveBeenCalledOnce();
        });

        it('waits for all period links before it dispatches XLINK_READY', () => {
            const manifest = createResolving(
                remotePeriod('https://example.com/a.xml') + remotePeriod('https://example.com/b.xml')
            );

            respond(1, '<Period id="b"/>');
            const readyAfterFirstResponse = onXlinkReady.mock.calls.length;
            respond(0, '<Period id="a"/>');

            expect(readyAfterFirstResponse).toBe(0);
            expect(periodIds(manifest)).toEqual(['a', 'b']);
            expect(onXlinkReady).toHaveBeenCalledOnce();
        });

        it('keeps the order of the periods when a link resolves to more than one period', () => {
            const manifest = createResolving(
                remotePeriod('https://example.com/a.xml') + remotePeriod('https://example.com/b.xml')
            );

            respond(0, '<Period id="a1"/><Period id="a2"/>');
            respond(1, '<Period id="b"/>');

            expect(periodIds(manifest)).toEqual(['a1', 'a2', 'b']);
        });

        it('keeps a period without its xlink attributes when the link cannot be loaded', () => {
            const manifest = createResolving('<Period id="local"/>' + remotePeriod('https://example.com/period.xml'));

            fail(0);

            expect(manifest.Period).toHaveLength(2);
            expect(manifest.Period[1]).not.toHaveProperty('xlink:href');
            expect(manifest.Period[1]).not.toHaveProperty('xlink:actuate');
            expect(onXlinkReady).toHaveBeenCalledOnce();
        });

        it('resolves adaptation set and event stream links after the period links', () => {
            const manifest = createResolving(remotePeriod('https://example.com/period.xml'));

            respond(0,
                '<Period id="remote">' +
                '<AdaptationSet id="1" xlink:href="https://example.com/as.xml" xlink:actuate="onLoad"/>' +
                '<EventStream xlink:href="https://example.com/events.xml" xlink:actuate="onLoad"/>' +
                '</Period>'
            );
            const urlsAfterPeriods = requestedUrls();
            respond(1, '<AdaptationSet id="10"/><AdaptationSet id="11"/>');
            respond(2, '<EventStream schemeIdUri="urn:example:events"/>');

            expect(urlsAfterPeriods).toEqual([
                'https://example.com/period.xml',
                'https://example.com/as.xml',
                'https://example.com/events.xml'
            ]);
            expect(manifest.Period[0].AdaptationSet.map((as) => as.id)).toEqual(['10', '11']);
            expect(manifest.Period[0].EventStream[0].schemeIdUri).toBe('urn:example:events');
            expect(onXlinkReady).toHaveBeenCalledOnce();
        });

        it('does not dispatch XLINK_READY before the adaptation set links are resolved', () => {
            createResolving(
                '<Period id="local">' +
                '<AdaptationSet xlink:href="https://example.com/as.xml" xlink:actuate="onLoad"/>' +
                '</Period>'
            );

            expect(requestedUrls()).toEqual(['https://example.com/as.xml']);
            expect(onXlinkReady).not.toHaveBeenCalled();
        });

        it('uses the parser of the first setParser call when it is called again without a parser', () => {
            const parseXml = vi.spyOn(parser, 'parseXml');
            const manifest = createResolving(remotePeriod('https://example.com/period.xml'));
            xlinkController.setParser(null);

            respond(0, '<Period id="remote"/>');

            expect(parseXml).toHaveBeenCalledWith('<response><Period id="remote"/></response>');
            expect(periodIds(manifest)).toEqual(['remote']);
        });

        it('prefixes a relative link with the BaseURL property of the linking element', () => {
            createResolving(remotePeriod('period.xml'));

            // Current behaviour, not the intended one (#5309): a relative xlink:href is not resolved against the MPD
            // base URL; it is appended to the element's BaseURL property, which is undefined here (and an array of
            // objects when the element has BaseURL children).
            expect(requestedUrls()).toEqual(['undefinedperiod.xml']);
        });

        it('throws when the response has no element of the linked type', () => {
            createResolving(remotePeriod('https://example.com/period.xml'));

            // Current behaviour, not the intended one (#5310): a response without a Period (an inappropriate target)
            // throws a TypeError from the event handler instead of keeping the element, so XLINK_READY never follows.
            expect(() => respond(0, '<AdaptationSet id="1"/>')).toThrow(TypeError);
            expect(onXlinkReady).not.toHaveBeenCalled();
        });

        describe('reset', () => {
            it('stops handling loaded xlink elements', () => {
                const manifest = createResolving(remotePeriod('https://example.com/period.xml'));

                xlinkController.reset();
                respond(0, '<Period id="remote"/>');

                expect(manifest.Period[0]).toHaveProperty('xlink:href');
                expect(onXlinkReady).not.toHaveBeenCalled();
            });

            it('resets the XlinkLoader only once when called twice', () => {
                const xlinkLoaderStub = { load: vi.fn(), reset: vi.fn() };
                FactoryMaker.extend('XlinkLoader', () => xlinkLoaderStub, false, context);
                xlinkController = createUnderTest();

                xlinkController.reset();
                xlinkController.reset();

                expect(xlinkLoaderStub.reset).toHaveBeenCalledOnce();
            });
        });
    });
});
