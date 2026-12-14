import { applyRequestPadding } from '../../../../src/dodge/utils/RequestPadding.js';
import DodgeFetchLoaderOverride from '../../../../src/dodge/overrides/DodgeFetchLoaderOverride.js';
import DodgeXHRLoaderOverride from '../../../../src/dodge/overrides/DodgeXHRLoaderOverride.js';
import Debug from '../../../../src/core/Debug.js';
import Settings from '../../../../src/core/Settings.js';
import { setDodgeSettings } from '../../../../src/dodge/utils/PlayerServices.js';
import { createDodgeContext, releaseDodgeContexts } from '../../helpers/DodgeContexts.js';

import sinon from 'sinon';
import { expect } from 'chai';

function makeRequest(url, headers) {
    return {
        url,
        headers: headers || {},
    };
}

function makeSettings(paddingLengthBase, queryParam, paddingLengthRandom) {
    return {
        get: () => ({
            dodge: {
                paddingLengthBase: paddingLengthBase !== undefined ? paddingLengthBase : 0,
                paddingLengthRandom: paddingLengthRandom || 0,
                queryParam: queryParam || 'padding'
            }
        })
    };
}

function makeLogger() {
    return { warn: sinon.spy(), error: sinon.spy() };
}

// The request as HTTP/1.1 puts it on the wire, written out here from the
// protocol rather than from the size model applyRequestPadding uses: the request
// line, the Host header, the request's own headers, and the blank line after them.
function wireSize(req) {
    const url = new URL(req.url, window.location.href);
    let text = 'GET ' + url.pathname + url.search + ' HTTP/1.1\r\n' + 'Host: ' + url.host + '\r\n';
    for (const key in req.headers) {
        if (req.headers[key]) {
            text += key + ': ' + req.headers[key] + '\r\n';
        }
    }
    return (text + '\r\n').length;
}

// paddingLengthBase is counted as the whole URL plus the headers. On the wire, the
// request line and the Host header add "GET ", " HTTP/1.1\r\n", "Host: " and "\r\n",
// the blank line adds "\r\n" (25 bytes in all), and the scheme and "//" of the URL
// are not sent. So a request padded to a target is that target plus a constant
// on the wire, the same for every request of one scheme.
function onTheWire(target, url) {
    return target + 25 - (new URL(url, window.location.href).protocol.length + 2);
}

// The size a request measures before padding, to set a target just above it.
function measured(req) {
    return wireSize(req) - onTheWire(0, req.url);
}

// ****************************************************************************
// TESTS
// ****************************************************************************

// A DodgeHandler with every method the loader overrides read, selecting nothing, and the answers a test gives.
function dodgeHandlerWith(answers) {
    return Object.assign({
        shouldPadRequest: () => false,
        refuseUnpaddedRequest: () => false,
        isCycleRequest: () => false
    }, answers);
}

describe('applyRequestPadding', function () {

    // A target is drawn from [paddingLengthBase, paddingLengthBase + paddingLengthRandom], so only a request no
    // longer than paddingLengthBase, its padding parameter included, reaches every draw: a longer one goes out at
    // its own length on some draws or all, and that length is the member's own URL and Range header (WIRE-2).
    describe('whether every draw is reached', function () {
        it('a request well under paddingLengthBase: yes', function () {
            const req = makeRequest('https://example.com/seg.m4s?padding=abc', { Range: 'bytes=0-999' });
            expect(applyRequestPadding(req, makeSettings(1000, 'padding', 32), makeLogger())).to.be.true; // jshint ignore:line
        });

        it('a request between paddingLengthBase and the largest draw: no, though this draw pads it', function () {
            const url = 'https://example.com/seg.m4s?padding=' + 'a'.repeat(60);
            const req = makeRequest(url, {});
            expect(applyRequestPadding(req, makeSettings(url.length - 5, 'padding', 1000), makeLogger())).to.be.false; // jshint ignore:line
        });

        it('a request longer than every draw: no', function () {
            const req = makeRequest('https://example.com/seg.m4s?padding=' + 'a'.repeat(200), {});
            expect(applyRequestPadding(req, makeSettings(50), makeLogger())).to.be.false; // jshint ignore:line
        });

        it('padding turned off: nothing to refuse here (WIRE-8 decides)', function () {
            const req = makeRequest('https://example.com/seg.m4s?padding=abc', {});
            expect(applyRequestPadding(req, makeSettings(0), makeLogger())).to.be.true; // jshint ignore:line
        });
    });

    // paddingLengthBase disabled

    it('paddingLengthBase = 0: URL is not modified', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = makeRequest(url, {});
        applyRequestPadding(req, makeSettings(0), makeLogger());
        expect(req.url).to.equal(url);
    });

    // A value that is not a usable number reaches the arithmetic as NaN, and
    // every NaN comparison is false, so each guard in applyRequestPadding falls
    // through and the request goes out unpadded.
    it('non-numeric paddingLengthBase: URL is not modified', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        for (let i = 0; i < 5; i++) {
            const req = makeRequest(url, {});
            applyRequestPadding(req, makeSettings('abc'), makeLogger());
            expect(req.url).to.equal(url);
        }
    });

    // The warning is given once per page, not once per request: its flag is
    // module-scoped and never reset, so whether a given test sees the page's one
    // warning depends on whether an earlier test, in any file, passed an unusable
    // value first. What a test can pin in any order is that it is never repeated:
    // at most one across many requests, and none to a later logger.
    it('an unusable paddingLengthBase is warned about once per page, not once per request', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const first = makeLogger();
        const later = makeLogger();
        const about = (logger) => logger.warn.getCalls().filter(
            c => c.args[0] && c.args[0].indexOf('paddingLengthBase') !== -1).length;
        for (let i = 0; i < 5; i++) {
            applyRequestPadding(makeRequest(url, {}), makeSettings('abc'), first);
        }
        for (let i = 0; i < 5; i++) {
            applyRequestPadding(makeRequest(url, {}), makeSettings(NaN), later);
        }
        expect(about(first)).to.be.at.most(1);
        expect(about(later)).to.equal(0);
    });

    it('NaN paddingLengthBase: URL is not modified', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = makeRequest(url, {});
        applyRequestPadding(req, makeSettings(NaN), makeLogger());
        expect(req.url).to.equal(url);
    });

    // A quoted number is the misconfiguration most likely to look correct in a
    // config file. It must disable padding loudly rather than be coerced.
    it('numeric string paddingLengthBase: URL is not modified', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = makeRequest(url, {});
        applyRequestPadding(req, makeSettings('4096'), makeLogger());
        expect(req.url).to.equal(url);
    });

    it('paddingLengthBase < 0: URL is not modified', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = makeRequest(url, {});
        applyRequestPadding(req, makeSettings(-1), makeLogger());
        expect(req.url).to.equal(url);
    });

    // Relative request URLs

    // A page may hand attachSource a relative manifest URL, and that request
    // reaches the loader written the way the page wrote it. It has to be
    // normalized like any other, and to the same wire size as the absolute form
    // of the same request: the size model counts the whole URL string, so a
    // relative URL measured as written would omit the host and go out short.

    it('relative URL: padded to the target size', function () {
        const relative = '/media/manifest.mpd';
        const absolute = new URL(relative, window.location.href).toString();
        const req = makeRequest(relative, {});
        const target = absolute.length + 50;

        applyRequestPadding(req, makeSettings(target), makeLogger());

        expect(wireSize(req)).to.equal(onTheWire(target, absolute));
    });

    it('a relative URL and its absolute equivalent reach the same wire size', function () {
        const relative = '/media/manifest.mpd';
        const absolute = new URL(relative, window.location.href).toString();
        const target = absolute.length + 80;

        const fromRelative = makeRequest(relative, { Range: 'bytes=0-999' });
        const fromAbsolute = makeRequest(absolute, { Range: 'bytes=0-999' });
        applyRequestPadding(fromRelative, makeSettings(target), makeLogger());
        applyRequestPadding(fromAbsolute, makeSettings(target), makeLogger());

        expect(wireSize(fromRelative)).to.equal(wireSize(fromAbsolute));
    });

    it('a URL that cannot be parsed at all is reported as an error naming it', function () {
        // An unpadded request is a defense failure rather than a cosmetic
        // problem, so it is reported at error level and says which request.
        const url = 'http://';
        const logger = makeLogger();
        const req = makeRequest(url, {});

        applyRequestPadding(req, makeSettings(1024), logger);

        expect(req.url).to.equal(url);
        const named = logger.error.getCalls().filter(c => String(c.args[0]).indexOf(url) !== -1);
        expect(named.length).to.equal(1);
    });

    // Non-network sources

    it('a blob: URL is not padded: it never reaches the wire and cannot carry a query string', function () {
        const url = 'blob:https://example.com/2d6e1a3c-0b8f-4a6e-9c1d-1234567890ab';
        const req = makeRequest(url, {});
        const logger = makeLogger();
        applyRequestPadding(req, makeSettings(500), logger);
        expect(req.url).to.equal(url);
        expect(logger.warn.called).to.be.false;
        expect(logger.error.called).to.be.false;
    });

    it('a data: URL is not padded', function () {
        const url = 'data:application/json,{"start":{}}';
        const req = makeRequest(url, {});
        applyRequestPadding(req, makeSettings(500), makeLogger());
        expect(req.url).to.equal(url);
    });

    // Padding applied

    it('request with pad > 0: URL is extended by exactly pad bytes', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = makeRequest(url, {});
        const paddingLength = url.length + 50;
        applyRequestPadding(req, makeSettings(paddingLength), makeLogger());
        expect(req.url.length).to.equal(url.length + 50);
    });

    it('after padding, wire size equals paddingLengthBase (paddingLengthRandom = 0)', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = makeRequest(url, { Range: 'bytes=0-999' });
        const paddingLengthBase = measured(req) + 30;
        applyRequestPadding(req, makeSettings(paddingLengthBase), makeLogger());
        expect(wireSize(req)).to.equal(onTheWire(paddingLengthBase, url));
    });

    it('headers contribute to the measured size', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const reqNoHeaders = makeRequest(url, {});
        const reqWithHeader = makeRequest(url, { Range: 'bytes=0-999' });
        const paddingLengthBase = measured(reqWithHeader) + 10;

        applyRequestPadding(reqNoHeaders, makeSettings(paddingLengthBase), makeLogger());
        applyRequestPadding(reqWithHeader, makeSettings(paddingLengthBase), makeLogger());

        // Both should reach the same paddingLengthBase wire size
        expect(wireSize(reqNoHeaders)).to.equal(onTheWire(paddingLengthBase, url));
        expect(wireSize(reqWithHeader)).to.equal(onTheWire(paddingLengthBase, url));

        // The one without headers needs more zeros
        expect(reqNoHeaders.url.length).to.be.greaterThan(reqWithHeader.url.length);
    });

    // What the padding is for: requests that differ in path, query, and Range
    // header go out at one size.
    it('requests of different lengths padded to one target are the same size on the wire', function () {
        const requests = [
            makeRequest('https://example.com/a.m4s?padding=x1', {}),
            makeRequest('https://example.com/video/rep_1000k/segment_000123.m4s?padding=t3fyjwc8',
                { Range: 'bytes=0-999' }),
            makeRequest('https://example.com/v/3.m4s?padding=k2&token=abcdef', { Range: 'bytes=1048576-2097151' }),
            makeRequest('https://example.com/init.mp4', { Range: 'bytes=0-855' })
        ];
        requests.forEach((req) => applyRequestPadding(req, makeSettings(400), makeLogger()));

        const sizes = requests.map(wireSize);
        expect(new Set(sizes).size).to.equal(1);
        expect(sizes[0]).to.equal(onTheWire(400, requests[0].url));
    });

    it('existing padding value is preserved as prefix of the extended value', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = makeRequest(url, {});
        applyRequestPadding(req, makeSettings(url.length + 10), makeLogger());
        const padValue = new URL(req.url).searchParams.get('padding');
        expect(padValue.startsWith('abc')).to.be.true;
        expect(padValue).to.match(/^abc0+$/);
    });

    it('with paddingLengthRandom > 0, wire size is in [paddingLengthBase, paddingLengthBase + paddingLengthRandom]', function () {
        const base = 300;
        const random = 100;
        const results = new Set();
        for (let i = 0; i < 50; i++) {
            const url = 'https://example.com/seg.m4s?padding=abc';
            const req = makeRequest(url, {});
            applyRequestPadding(req, makeSettings(base, undefined, random), makeLogger());
            const size = wireSize(req);
            expect(size).to.be.at.least(onTheWire(base, url));
            expect(size).to.be.at.most(onTheWire(base + random, url));
            results.add(size);
        }
        // With 50 trials and a range of 100, we should see more than one distinct size
        expect(results.size).to.be.greaterThan(1);
    });

    it('with paddingLengthRandom < 0, clamps to 0', function () {
        const base = 300;
        for (let i = 0; i < 20; i++) {
            const url = 'https://example.com/seg.m4s?padding=abc';
            const req = makeRequest(url, {});
            applyRequestPadding(req, makeSettings(base, undefined, -500), makeLogger());
            // Clamped: wire size must be exactly base (no downward jitter).
            expect(wireSize(req)).to.equal(onTheWire(base, url));
        }
    });

    // Once per page, as for paddingLengthBase above.
    it('an unusable paddingLengthRandom is warned about once per page, not once per request', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const first = makeLogger();
        const later = makeLogger();
        const about = (logger) => logger.warn.getCalls().filter(
            c => c.args[0] && c.args[0].indexOf('paddingLengthRandom is not a non-negative number') !== -1).length;
        for (let i = 0; i < 20; i++) {
            applyRequestPadding(makeRequest(url, {}), makeSettings(300, undefined, -500), first);
        }
        for (let i = 0; i < 5; i++) {
            applyRequestPadding(makeRequest(url, {}), makeSettings(300, undefined, 'abc'), later);
        }
        expect(about(first)).to.be.at.most(1);
        expect(about(later)).to.equal(0);
    });

    it('with a non-numeric paddingLengthRandom, wire size is deterministically paddingLengthBase', function () {
        const base = 300;
        for (let i = 0; i < 10; i++) {
            const url = 'https://example.com/seg.m4s?padding=abc';
            const req = makeRequest(url, {});
            applyRequestPadding(req, makeSettings(base, undefined, 'abc'), makeLogger());
            expect(wireSize(req)).to.equal(onTheWire(base, url));
        }
    });

    it('with paddingLengthRandom = 0, wire size is deterministically paddingLengthBase', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = makeRequest(url, { Range: 'bytes=0-999' });
        const base = measured(req) + 30;
        applyRequestPadding(req, makeSettings(base, undefined, 0), makeLogger());
        expect(wireSize(req)).to.equal(onTheWire(base, url));
    });

    it('pad = 0 (already at paddingLengthBase): URL is not modified', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = makeRequest(url, {});
        const paddingLengthBase = measured(req); // exactly at target
        applyRequestPadding(req, makeSettings(paddingLengthBase), makeLogger());
        expect(req.url).to.equal(url);
    });

    // Oversize warning

    it('request already exceeds paddingLengthBase: warns and does not modify URL', function () {
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = makeRequest(url, { 'X-Big': 'a'.repeat(500) });
        const logger = makeLogger();
        applyRequestPadding(req, makeSettings(50), logger);
        expect(logger.warn.calledOnce).to.be.true; // jshint ignore:line
        expect(req.url).to.equal(url);
    });

    // Custom query parameter name

    it('custom queryParam name: padding applied to the correct parameter', function () {
        const url = 'https://example.com/seg.m4s?pad=abc';
        const req = makeRequest(url, {});
        const paddingLength = url.length + 20;
        const logger = makeLogger();
        applyRequestPadding(req, makeSettings(paddingLength, 'pad'), logger);
        expect(logger.warn.called).to.be.false; // jshint ignore:line
        const padValue = new URL(req.url).searchParams.get('pad');
        expect(padValue.startsWith('abc')).to.be.true;
        expect(padValue.length).to.be.greaterThan(3);
    });

    // Retried requests

    // HTTPLoader._addPathwayCloningParameters() appends request.queryParams to
    // request.url on every attempt, and unlike _addExtUrlQueryParameters() above
    // it is not guarded by retryAttempts === 0. A retried request thus arrives
    // here carrying one copy of the cache-busting parameter per attempt.
    const RETRIED_URL = 'https://example.com/seg.m4s?padding=t3fyjwc8' +
        '&padding=t3fyjwc8'.repeat(3); // initial attempt plus three retries

    it('duplicate copies of the query parameter left by a retry are collapsed to one', function () {
        const req = makeRequest(RETRIED_URL, {});
        const logger = makeLogger();

        applyRequestPadding(req, makeSettings(200), logger);

        expect(req.url.match(/padding=/g)).to.have.lengthOf(1);
        expect(logger.warn.called).to.be.false; // jshint ignore:line
    });

    it('a retried request is padded to the same wire size as its first attempt', function () {
        const first = makeRequest('https://example.com/seg.m4s?padding=t3fyjwc8', {});
        const retried = makeRequest(RETRIED_URL, {});

        applyRequestPadding(first, makeSettings(200), makeLogger());
        applyRequestPadding(retried, makeSettings(200), makeLogger());

        expect(wireSize(retried)).to.equal(onTheWire(200, RETRIED_URL));
        expect(wireSize(retried)).to.equal(wireSize(first));
    });

    // The duplicates are measured before they are collapsed, so they inflate
    // the size the pad < 0 branch tests. Past that threshold the request goes out
    // completely unpadded, which is the one failure the padding length is sized
    // to avoid, and it gets likelier with every retry.
    it('duplicates do not push a request under paddingLengthBase past the oversize branch', function () {
        const req = makeRequest(RETRIED_URL, {});
        const logger = makeLogger();

        // 60 is comfortably above the collapsed URL (44 bytes) and below the
        // four-copy one (95 bytes).
        applyRequestPadding(req, makeSettings(60), logger);

        expect(logger.warn.called).to.be.false; // jshint ignore:line
        expect(wireSize(req)).to.equal(onTheWire(60, RETRIED_URL));
    });

    it('the cache-busting value survives the collapse as the prefix', function () {
        const req = makeRequest(RETRIED_URL, {});

        applyRequestPadding(req, makeSettings(200), makeLogger());

        expect(new URL(req.url).searchParams.get('padding').startsWith('t3fyjwc8'))
            .to.be.true; // jshint ignore:line
    });

    // Invalid URL

    // This used to be read as an invalid URL and skipped. It is a relative one,
    // which is what the manifest request looks like when a page hands
    // attachSource a path, and it has to be padded like anything else.
    it('a path with no scheme is resolved and padded, not treated as invalid', function () {
        const req = makeRequest('not-a-valid-url', {});
        const logger = makeLogger();
        const target = new URL('not-a-valid-url', window.location.href).toString().length + 40;

        expect(() => applyRequestPadding(req, makeSettings(target), logger)).to.not.throw();

        expect(wireSize(req)).to.equal(onTheWire(target, req.url));
        expect(logger.error.called).to.be.false; // jshint ignore:line
    });
});

describe('DodgeFetchLoaderOverride', function () {
    let context, settings;

    // Under 'max', a request whose own length the padding cannot hide is not sent; the handler decides (WIRE-2).
    describe('a request the Fetch loader cannot pad to every draw', function () {
        let parentLoad, override;

        beforeEach(function () {
            settings.update({ dodge: { paddingLengthBase: 50, paddingLengthRandom: 0, queryParam: 'padding' } });
            parentLoad = sinon.stub();
            override = DodgeFetchLoaderOverride.call({ context, parent: { load: parentLoad }, factory: {} });
        });

        it('is not sent when the handler refuses it', function () {
            context._dodgeHandler = dodgeHandlerWith({
                shouldPadRequest: () => true,
                refuseUnpaddedRequest: sinon.stub().returns(true)
            });
            const req = { url: 'https://example.com/a-long-segment-name.m4s?padding=' + 'a'.repeat(100), headers: {} };
            override.load(req, {});
            expect(parentLoad.called).to.be.false; // jshint ignore:line
            expect(context._dodgeHandler.refuseUnpaddedRequest.calledOnce).to.be.true; // jshint ignore:line
        });

        it('is sent when the handler lets it through', function () {
            context._dodgeHandler = dodgeHandlerWith({
                shouldPadRequest: () => true,
                refuseUnpaddedRequest: sinon.stub().returns(false)
            });
            const req = { url: 'https://example.com/a-long-segment-name.m4s?padding=' + 'a'.repeat(100), headers: {} };
            override.load(req, {});
            expect(parentLoad.calledOnce).to.be.true; // jshint ignore:line
        });
    });

    beforeEach(function () {
        context = createDodgeContext();
        Debug(context).getInstance();
        settings = Settings(context).getInstance();
        settings.update({ dodge: { paddingLengthBase: 0, paddingLengthRandom: 0, queryParam: 'padding' } });
        // A defended source: DodgeHandler pads every request.
        context._dodgeHandler = dodgeHandlerWith({ shouldPadRequest: () => true });
    });

    afterEach(function () {
        releaseDodgeContexts();
    });

    it('delegates to parent.load()', function () {
        const parentLoad = sinon.stub();
        const override = DodgeFetchLoaderOverride.call({ context, parent: { load: parentLoad }, factory: {} });
        override.load({ url: 'https://example.com/seg.m4s', headers: {} }, {});
        expect(parentLoad.calledOnce).to.be.true; // jshint ignore:line
    });

    it('extends URL before calling parent.load() when paddingLengthBase is set', function () {
        settings.update({ dodge: { paddingLengthBase: 1000, paddingLengthRandom: 0, queryParam: 'padding' } });
        // What the parent sends is what the request holds when load runs.
        let sent = null;
        const parentLoad = sinon.stub().callsFake((request) => {
            sent = { url: request.url, headers: Object.assign({}, request.headers) };
        });
        const override = DodgeFetchLoaderOverride.call({ context, parent: { load: parentLoad }, factory: {} });
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = { url, headers: { Range: 'bytes=0-999' } };
        override.load(req, {});
        expect(parentLoad.calledOnce).to.be.true; // jshint ignore:line
        expect(parentLoad.firstCall.args[0]).to.equal(req);
        expect(sent.url.length).to.be.greaterThan(url.length);
        expect(wireSize(sent)).to.equal(onTheWire(1000, url));
    });

    it('preserves original request headers after padding', function () {
        settings.update({ dodge: { paddingLengthBase: 1000, paddingLengthRandom: 0, queryParam: 'padding' } });
        const parentLoad = sinon.stub();
        const override = DodgeFetchLoaderOverride.call({ context, parent: { load: parentLoad }, factory: {} });
        const req = { url: 'https://example.com/seg.m4s?padding=abc', headers: { 'Range': 'bytes=0-1000', 'X-Custom': 'value' } };
        override.load(req, {});
        expect(req.headers['Range']).to.equal('bytes=0-1000');
        expect(req.headers['X-Custom']).to.equal('value');
    });

    it('passes through config argument to parent.load()', function () {
        const parentLoad = sinon.stub();
        const override = DodgeFetchLoaderOverride.call({ context, parent: { load: parentLoad }, factory: {} });
        const config = { timeout: 5000 };
        override.load({ url: 'https://example.com/seg.m4s', headers: {} }, config);
        expect(parentLoad.firstCall.args[1]).to.equal(config);
    });
});

describe('Loader overrides read the injected Settings', function () {
    let context, contextSettings, playerSettings;

    beforeEach(function () {
        context = createDodgeContext();
        Debug(context).getInstance();
        contextSettings = Settings(context).getInstance();
        contextSettings.update({ dodge: { paddingLengthBase: 0, paddingLengthRandom: 0, queryParam: 'padding' } });
        playerSettings = Settings(createDodgeContext()).getInstance();
        playerSettings.update({ dodge: { paddingLengthBase: 900, paddingLengthRandom: 0, queryParam: 'padding' } });
        context._dodgeHandler = dodgeHandlerWith({ shouldPadRequest: () => true });
    });

    afterEach(function () {
        contextSettings.reset();
        playerSettings.reset();
        releaseDodgeContexts();
    });

    [['DodgeXHRLoaderOverride', DodgeXHRLoaderOverride], ['DodgeFetchLoaderOverride', DodgeFetchLoaderOverride]].forEach(([name, Override]) => {
        it(name + ' pads to the injected paddingLengthBase, not the one it would resolve', function () {
            setDodgeSettings(context, playerSettings);
            const parentLoad = sinon.stub();
            const override = Override.call({ context, parent: { load: parentLoad }, factory: {} });
            const req = { url: 'https://example.com/seg.m4s?padding=abc', headers: {} };

            override.load(req, {});

            // The context instance says 0, which disables padding entirely.
            expect(req.url.length).to.equal(900);
        });
    });
});

describe('Loader overrides pad only the requests the DodgeHandler selects', function () {
    let context, settings;

    beforeEach(function () {
        context = createDodgeContext();
        Debug(context).getInstance();
        settings = Settings(context).getInstance();
        settings.update({ dodge: { paddingLengthBase: 1000, paddingLengthRandom: 0, queryParam: 'padding' } });
    });

    afterEach(function () {
        releaseDodgeContexts();
    });

    [['DodgeXHRLoaderOverride', DodgeXHRLoaderOverride], ['DodgeFetchLoaderOverride', DodgeFetchLoaderOverride]].forEach(([name, Override]) => {
        it(name + ' leaves a request the DodgeHandler does not select as it is (a plain source)', function () {
            context._dodgeHandler = dodgeHandlerWith({ shouldPadRequest: () => false });
            const parentLoad = sinon.stub();
            const override = Override.call({ context, parent: { load: parentLoad }, factory: {} });
            const req = { url: 'https://example.com/seg.m4s', headers: {} };

            override.load(req, {});

            expect(req.url).to.equal('https://example.com/seg.m4s');
            expect(parentLoad.calledOnceWith(req)).to.be.true;
        });

        it(name + ' asks about the request HTTPLoader passed on', function () {
            const fragmentRequest = { type: 'MediaSegment' };
            context._dodgeHandler = dodgeHandlerWith({ shouldPadRequest: sinon.stub().returns(true) });
            const override = Override.call({ context, parent: { load: sinon.stub() }, factory: {} });
            const req = { url: 'https://example.com/seg.m4s', headers: {}, customData: { request: fragmentRequest } };

            override.load(req, {});

            expect(context._dodgeHandler.shouldPadRequest.calledOnceWith(fragmentRequest)).to.be.true;
            expect(req.url.length).to.equal(1000);
        });

        it(name + ' with no DodgeHandler leaves the request as it is', function () {
            context._dodgeHandler = null;
            const override = Override.call({ context, parent: { load: sinon.stub() }, factory: {} });
            const req = { url: 'https://example.com/seg.m4s', headers: {} };

            override.load(req, {});

            expect(req.url).to.equal('https://example.com/seg.m4s');
        });
    });
});

// STALL-3: a cycle's request takes as long as its bytes take at the rate the network gives. dash.js's
// fragmentRequestTimeout runs over the whole transfer, meant for one segment at the representation ABR chose, and cut
// off a large cycle at a low rate on every attempt, while the plan cannot go on without it. For a request built from a
// cycle, the XHR loader override makes it the time nothing arrives: XMLHttpRequest measures its timeout from the start
// of the request and takes a new one while the request runs, so each progress event moves it on. A connection that
// dies silently still times out, and the request fails as a timeout does, to be requested again.
describe('DodgeXHRLoaderOverride: a cycle\'s request times out when nothing arrives', function () {
    let context, clock;

    beforeEach(function () {
        context = createDodgeContext();
        Debug(context).getInstance();
        Settings(context).getInstance().update({ dodge: { paddingLengthBase: 0 } });
        clock = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date'] });
    });

    afterEach(function () {
        clock.restore();
        releaseDodgeContexts();
    });

    function load(isCycleRequest, onprogress) {
        context._dodgeHandler = dodgeHandlerWith({
            shouldPadRequest: () => false,
            isCycleRequest: () => isCycleRequest
        });
        const override = DodgeXHRLoaderOverride.call({ context, parent: { load: sinon.stub() }, factory: {} });
        const req = { url: 'https://example.com/seg.m4s', headers: {}, timeout: 20000,
            customData: { request: { type: 'MediaSegment', full: true }, onprogress } };
        override.load(req, {});
        return req;
    }

    it('a cycle\'s request keeps the timeout until its first bytes come', function () {
        const req = load(true, sinon.stub());
        expect(req.timeout).to.equal(20000);
    });

    it('each progress event moves the timeout on to that long after it', function () {
        const onprogress = sinon.stub();
        const req = load(true, onprogress);
        const xhr = { timeout: 20000 };
        clock.tick(15000);
        req.customData.onprogress.call(xhr, { target: xhr, loaded: 1000 });
        expect(xhr.timeout).to.equal(35000);
        clock.tick(19000);
        req.customData.onprogress.call(xhr, { target: xhr, loaded: 2000 });
        expect(xhr.timeout).to.equal(54000);
        expect(onprogress.calledTwice).to.be.true; // jshint ignore:line
    });

    it('a request not built from a cycle keeps dash.js\'s timeout over the whole transfer', function () {
        const onprogress = sinon.stub();
        const req = load(false, onprogress);
        expect(req.customData.onprogress).to.equal(onprogress);
    });
});

describe('DodgeXHRLoaderOverride', function () {
    let context, settings;

    // Under 'max', a request whose own length the padding cannot hide is not sent; the handler decides (WIRE-2).
    describe('a request the XHR loader cannot pad to every draw', function () {
        let parentLoad, override;

        beforeEach(function () {
            settings.update({ dodge: { paddingLengthBase: 50, paddingLengthRandom: 0, queryParam: 'padding' } });
            parentLoad = sinon.stub();
            override = DodgeXHRLoaderOverride.call({ context, parent: { load: parentLoad }, factory: {} });
        });

        it('is not sent when the handler refuses it', function () {
            context._dodgeHandler = dodgeHandlerWith({
                shouldPadRequest: () => true,
                refuseUnpaddedRequest: sinon.stub().returns(true)
            });
            const req = { url: 'https://example.com/a-long-segment-name.m4s?padding=' + 'a'.repeat(100), headers: {} };
            override.load(req, {});
            expect(parentLoad.called).to.be.false; // jshint ignore:line
            expect(context._dodgeHandler.refuseUnpaddedRequest.calledOnce).to.be.true; // jshint ignore:line
        });

        it('is sent when the handler lets it through', function () {
            context._dodgeHandler = dodgeHandlerWith({
                shouldPadRequest: () => true,
                refuseUnpaddedRequest: sinon.stub().returns(false)
            });
            const req = { url: 'https://example.com/a-long-segment-name.m4s?padding=' + 'a'.repeat(100), headers: {} };
            override.load(req, {});
            expect(parentLoad.calledOnce).to.be.true; // jshint ignore:line
        });
    });

    beforeEach(function () {
        context = createDodgeContext();
        Debug(context).getInstance();
        settings = Settings(context).getInstance();
        settings.update({ dodge: { paddingLengthBase: 0, paddingLengthRandom: 0, queryParam: 'padding' } });
        // A defended source: the DodgeHandler pads every request (WIRE-7).
        context._dodgeHandler = dodgeHandlerWith({ shouldPadRequest: () => true });
    });

    afterEach(function () {
        releaseDodgeContexts();
    });

    it('delegates to parent.load()', function () {
        const parentLoad = sinon.stub();
        const override = DodgeXHRLoaderOverride.call({ context, parent: { load: parentLoad }, factory: {} });
        override.load({ url: 'https://example.com/seg.m4s', headers: {} }, {});
        expect(parentLoad.calledOnce).to.be.true; // jshint ignore:line
    });

    it('extends URL before calling parent.load() when paddingLengthBase is set', function () {
        settings.update({ dodge: { paddingLengthBase: 1000, paddingLengthRandom: 0, queryParam: 'padding' } });
        // What the parent sends is what the request holds when load runs.
        let sent = null;
        const parentLoad = sinon.stub().callsFake((request) => {
            sent = { url: request.url, headers: Object.assign({}, request.headers) };
        });
        const override = DodgeXHRLoaderOverride.call({ context, parent: { load: parentLoad }, factory: {} });
        const url = 'https://example.com/seg.m4s?padding=abc';
        const req = { url, headers: { Range: 'bytes=0-999' } };
        override.load(req, {});
        expect(parentLoad.calledOnce).to.be.true; // jshint ignore:line
        expect(parentLoad.firstCall.args[0]).to.equal(req);
        expect(sent.url.length).to.be.greaterThan(url.length);
        expect(wireSize(sent)).to.equal(onTheWire(1000, url));
    });

    it('preserves original request headers after padding', function () {
        settings.update({ dodge: { paddingLengthBase: 1000, paddingLengthRandom: 0, queryParam: 'padding' } });
        const parentLoad = sinon.stub();
        const override = DodgeXHRLoaderOverride.call({ context, parent: { load: parentLoad }, factory: {} });
        const req = { url: 'https://example.com/seg.m4s?padding=abc', headers: { 'Range': 'bytes=0-1000', 'X-Custom': 'value' } };
        override.load(req, {});
        expect(req.headers['Range']).to.equal('bytes=0-1000');
        expect(req.headers['X-Custom']).to.equal('value');
    });

    it('passes through config argument to parent.load()', function () {
        const parentLoad = sinon.stub();
        const override = DodgeXHRLoaderOverride.call({ context, parent: { load: parentLoad }, factory: {} });
        const config = { timeout: 5000 };
        override.load({ url: 'https://example.com/seg.m4s', headers: {} }, config);
        expect(parentLoad.firstCall.args[1]).to.equal(config);
    });
});
