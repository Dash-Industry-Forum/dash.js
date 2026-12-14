import { getMediaOrigins, isOnPageOrigin } from '../../../../src/dodge/manifest/MediaOrigins.js';
import DashParser from '../../../../src/dash/parser/DashParser.js';
import DebugMock from '../../mocks/DebugMock.js';

import { expect } from 'chai';

// ************************************************************************
// TESTS
// ************************************************************************

// Where a defended source's media requests go (POL-10), resolved as dash.js resolves them: the BaseURLs from the
// MPD down to each representation (DashManifestModel.getBaseURLsFromElement, BaseURLController.resolve), and the
// segment addressing's own URLs against them (DashHandler._setRequestUrl).
describe('Dodge media origins', function () {
    const dashParser = DashParser({}).create({ debug: new DebugMock() });

    function parse(body, mpdBaseUrls) {
        return dashParser.parse('<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" minBufferTime="PT1S">'
            + (mpdBaseUrls || '') + '<Period id="p0" duration="PT10S">' + body + '</Period></MPD>');
    }

    function templated(reps, template) {
        return '<AdaptationSet mimeType="video/mp4">'
            + (template || '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s" duration="2"/>')
            + reps + '</AdaptationSet>';
    }

    function rep(id, baseUrls) {
        return '<Representation id="' + id + '" bandwidth="1000">'
            + (baseUrls || []).map(url => '<BaseURL>' + url + '</BaseURL>').join('') + '</Representation>';
    }

    describe('getMediaOrigins', function () {
        it('a source with no BaseURL goes to its base URI', function () {
            expect(getMediaOrigins(parse(templated(rep('v0'))), 'https://media.example.com/t/'))
                .to.deep.equal(['https://media.example.com']);
        });

        it('a relative BaseURL keeps the origin of the URL above it', function () {
            expect(getMediaOrigins(parse(templated(rep('v0', ['v0/']))), 'https://media.example.com/t/'))
                .to.deep.equal(['https://media.example.com']);
        });

        it('a protocol-relative BaseURL goes to its own host, with the scheme of the URL above it', function () {
            expect(getMediaOrigins(parse(templated(rep('v0', ['//cdn.example.com/a/']))), 'http://media.example.com/t/'))
                .to.deep.equal(['http://cdn.example.com']);
        });

        it('every absolute BaseURL at a level is a place dash.js may fetch from', function () {
            const manifest = parse(templated(rep('v0', ['https://a.example.com/', 'https://b.example.com/'])));
            expect(getMediaOrigins(manifest, 'https://media.example.com/t/'))
                .to.deep.equal(['https://a.example.com', 'https://b.example.com']);
        });

        it('a level ends at its first relative BaseURL, as dash.js reads it', function () {
            const manifest = parse(templated(rep('v0')),
                '<BaseURL>m/</BaseURL><BaseURL>https://cdn.example.com/</BaseURL>');
            expect(getMediaOrigins(manifest, 'https://media.example.com/t/')).to.deep.equal(['https://media.example.com']);
        });

        it('an absolute segment template takes the requests it names away from the BaseURL', function () {
            const template = '<SegmentTemplate initialization="https://cdn.example.com/$RepresentationID$/i.m4s" '
                + 'media="https://cdn.example.com/$RepresentationID$/$Number$.m4s" duration="2"/>';
            expect(getMediaOrigins(parse(templated(rep('v0'), template)), 'https://media.example.com/t/'))
                .to.deep.equal(['https://cdn.example.com']);
        });

        it('a template that names its media only leaves the init segment at the BaseURL', function () {
            const template = '<SegmentTemplate media="https://cdn.example.com/$Number$.m4s" duration="2"/>';
            expect(getMediaOrigins(parse(templated(rep('v0'), template)), 'https://media.example.com/t/'))
                .to.have.members(['https://cdn.example.com', 'https://media.example.com']);
        });

        it('a segment list\'s absolute URLs are read too', function () {
            const list = '<SegmentList duration="2"><Initialization sourceURL="https://cdn.example.com/i.m4s"/>'
                + '<SegmentURL media="https://cdn.example.com/0.m4s"/></SegmentList>';
            const manifest = parse('<AdaptationSet mimeType="video/mp4">'
                + '<Representation id="v0" bandwidth="1000">' + list + '</Representation></AdaptationSet>');
            expect(getMediaOrigins(manifest, 'https://media.example.com/t/')).to.deep.equal(['https://cdn.example.com']);
        });

        function listed(list) {
            return parse('<AdaptationSet mimeType="video/mp4">'
                + '<Representation id="v0" bandwidth="1000"><SegmentList duration="2">' + list + '</SegmentList>'
                + '</Representation></AdaptationSet>');
        }

        it('a segment list\'s init segment on an origin of its own is one more place', function () {
            const manifest = listed('<Initialization sourceURL="https://init.example.com/i.m4s"/>'
                + '<SegmentURL media="https://cdn.example.com/0.m4s"/>');
            expect(getMediaOrigins(manifest, 'https://media.example.com/t/'))
                .to.have.members(['https://init.example.com', 'https://cdn.example.com']);
        });

        // dash.js fetches an init segment named by range alone, or by nothing, from the BaseURL.
        it('a segment list whose init segment names no URL fetches it from the BaseURL', function () {
            const media = '<SegmentURL media="https://cdn.example.com/0.m4s"/>';
            expect(getMediaOrigins(listed('<Initialization range="0-9"/>' + media), 'https://media.example.com/t/'))
                .to.have.members(['https://cdn.example.com', 'https://media.example.com']);
            expect(getMediaOrigins(listed(media), 'https://media.example.com/t/'))
                .to.have.members(['https://cdn.example.com', 'https://media.example.com']);
        });

        it('a representation addressed by byte range fetches from its BaseURL', function () {
            const manifest = parse('<AdaptationSet mimeType="video/mp4"><Representation id="v0" bandwidth="1000">'
                + '<BaseURL>https://cdn.example.com/v.mp4</BaseURL>'
                + '<SegmentBase indexRange="0-99"><Initialization range="0-9"/></SegmentBase>'
                + '</Representation></AdaptationSet>');
            expect(getMediaOrigins(manifest, 'https://media.example.com/t/')).to.deep.equal(['https://cdn.example.com']);
        });
    });

    describe('isOnPageOrigin', function () {
        it('an origin of the page\'s is found', function () {
            expect(isOnPageOrigin(['https://cdn.example.com', 'https://www.example.com'],
                { protocol: 'https:', origin: 'https://www.example.com' })).to.be.true; // jshint ignore:line
        });

        it('another origin is not', function () {
            expect(isOnPageOrigin(['https://cdn.example.com'],
                { protocol: 'https:', origin: 'https://www.example.com' })).to.be.false; // jshint ignore:line
        });

        // Cookies are kept for HTTP origins, and a page loaded from a file, as test pages often are, is not checked.
        it('a page loaded from a file is not checked', function () {
            expect(isOnPageOrigin(['null', 'file://'], { protocol: 'file:', origin: 'null' })).to.be.false; // jshint ignore:line
            expect(isOnPageOrigin(['null', 'file://'], { protocol: 'file:', origin: 'file://' })).to.be.false; // jshint ignore:line
        });
    });
});
