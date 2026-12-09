import { describe, it, beforeEach, afterEach, expect } from 'vite-plus/test';
import DashParser from '../../../../src/dash/parser/DashParser.js';
import URLUtils from '../../../../src/streaming/utils/URLUtils.js';
import XlinkController from '../../../../src/streaming/controllers/XlinkController.js';
import Events from '../../../../src/core/events/Events.js';
import EventBus from '../../../../src/core/EventBus.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import DebugMock from '../../mocks/DebugMock.js';
import FileLoader from '../../helpers/FileLoader.js';

describe('XlinkController', () => {
    const MANIFEST_URL = 'https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd';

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
        });
    });
});
