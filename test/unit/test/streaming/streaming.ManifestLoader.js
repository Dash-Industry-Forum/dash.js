import ManifestLoader from '../../../../src/streaming/ManifestLoader.js';
import Debug from '../../../../src/core/Debug.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Settings from '../../../../src/core/Settings.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';

import sinon from 'sinon';
import { expect } from 'chai';

const MPD = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" minBufferTime="PT1S" '
    + 'mediaPresentationDuration="PT10S"><Period id="p0" duration="PT10S"><AdaptationSet mimeType="video/mp4">'
    + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s" duration="2"/>'
    + '<Representation id="v0" bandwidth="1000"/></AdaptationSet></Period></MPD>';

// The manifest a URL gives, through the loader dash.js creates (URLLoader), which answers here with `body`.
describe('ManifestLoader', function () {
    let context, body, loaded;

    beforeEach(function () {
        context = {};
        body = MPD;
        loaded = [];
        EventBus(context).getInstance().on(Events.INTERNAL_MANIFEST_LOADED, (e) => loaded.push(e), this);
        FactoryMaker.extend('URLLoader', function () {
            return { load: (config) => config.success(body, 'OK', config.request.url) };
        }, true, context);
    });

    async function load(url, dodgeHandler) {
        const loader = ManifestLoader(context).create({
            debug: Debug(context).getInstance(),
            settings: Settings(context).getInstance(),
            errHandler: new ErrorHandlerMock(),
            dashMetrics: new DashMetricsMock(),
            mediaPlayerModel: new MediaPlayerModelMock(),
            dodgeHandler
        });
        loader.load(url);
        await new Promise((resolve) => setTimeout(resolve, 0));
        loader.reset();
    }

    it('loads an MPD at the URL it came from', async function () {
        await load('https://example.com/v.mpd');
        expect(loaded.length).to.equal(1);
        expect(loaded[0].manifest.url).to.equal('https://example.com/v.mpd');
    });

    // Dodge reads the source before dash.js picks a parser (SRC-1, SRC-2): an extended manifest is parsed as the MPD it
    // embeds, at the base URI it names; a source it refuses goes no further.
    describe('Dodge', function () {
        function handler(result, isRejectedAfterParse = false) {
            return {
                tryProcessExtendedManifest: sinon.stub().returns(result),
                rejectParsedManifest: sinon.stub().returns(isRejectedAfterParse)
            };
        }

        it('an extended manifest is parsed as the MPD it embeds, resolved against its base URI', async function () {
            body = JSON.stringify({ start: { mpd: 'the MPD', base_uri: 'https://cdn.example.com/v/' }, streams: [] });
            const dodgeHandler = handler({ mpd: MPD, baseUri: 'https://cdn.example.com/v/' });
            await load('https://example.com/v.json', dodgeHandler);

            expect(dodgeHandler.tryProcessExtendedManifest.calledOnceWith(body, 'https://example.com/v.json')).to.be.true; // jshint ignore:line
            expect(loaded.length).to.equal(1);
            expect(loaded[0].error).to.be.undefined; // jshint ignore:line
            expect(loaded[0].manifest.url).to.equal('https://cdn.example.com/v/static.mpd');
            expect(loaded[0].manifest.baseUri).to.equal('https://cdn.example.com/v/');
            expect(dodgeHandler.rejectParsedManifest.calledOnce).to.be.true; // jshint ignore:line
            expect(dodgeHandler.rejectParsedManifest.firstCall.args[1]).to.equal('https://example.com/v.json');
        });

        it('a source the handler refuses is neither parsed nor loaded', async function () {
            const dodgeHandler = handler(false);
            await load('https://example.com/v.mpd', dodgeHandler);

            expect(loaded.length).to.equal(0);
            expect(dodgeHandler.rejectParsedManifest.called).to.be.false; // jshint ignore:line
        });

        it('a manifest the gates after parsing refuse is not loaded', async function () {
            const dodgeHandler = handler({ mpd: MPD, baseUri: 'https://cdn.example.com/v/' }, true);
            await load('https://example.com/v.json', dodgeHandler);

            expect(loaded.length).to.equal(0);
        });

        // With the module loaded, a source with no extended manifest is dash.js's below strict mode 'manifest'.
        it('a plain MPD the handler passes on loads as dash.js loads it', async function () {
            const dodgeHandler = handler(null);
            await load('https://example.com/v.mpd', dodgeHandler);

            expect(loaded.length).to.equal(1);
            expect(loaded[0].manifest.url).to.equal('https://example.com/v.mpd');
            expect(dodgeHandler.rejectParsedManifest.called).to.be.false; // jshint ignore:line
        });
    });
});
