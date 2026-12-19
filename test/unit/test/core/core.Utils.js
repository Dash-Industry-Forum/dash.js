import Utils from '../../../../src/core/Utils.js'
import {expect} from 'chai';
import { arrayBufferFromOtherWindow } from '../../helpers/OtherWindow.js';
import {Constants} from '../../../../index.js';

describe('Utils', () => {
    describe('getRelativeUrl', () => {

        it('Should return complete url if no original url is given', () => {
            const b = 'https://localhost:3000/d/e/f.mp4';

            expect(Utils.getRelativeUrl(undefined, b)).to.be.equal('https://localhost:3000/d/e/f.mp4');
        })

        it('Should return relative url if strings are different after server name', () => {
            const a = 'https://localhost:3000/a/b/c.mp4';
            const b = 'https://localhost:3000/d/e/f.mp4';

            expect(Utils.getRelativeUrl(a, b)).to.be.equal('/d/e/f.mp4');
        })

        it('Should return relative url if strings are similar up to one element before filename', () => {
            const a = 'https://localhost:3000/a/b/c.mp4';
            const b = 'https://localhost:3000/a/c/f.mp4';

            expect(Utils.getRelativeUrl(a, b)).to.be.equal('../c/f.mp4');
        })

        it('Should return relative url if strings are similar up to filename', () => {
            const a = 'https://localhost:3000/a/b/c.mp4';
            const b = 'https://localhost:3000/a/b/f.mp4';

            expect(Utils.getRelativeUrl(a, b)).to.be.equal('f.mp4');
        })

        it('Should return complete url if origin is different', () => {
            const a = 'https://localhost:3000/a/b/c.mp4';
            const b = 'https://loca:3000/a/b/f.mp4';

            expect(Utils.getRelativeUrl(a, b)).to.be.equal('https://loca:3000/a/b/f.mp4');
        })

        it('Should return filename if origin differs in terms of SSL', () => {
            const a = 'https://localhost:3000/a/b/c.mp4';
            const b = 'http://localhost:3000/a/b/e.mp4';

            expect(Utils.getRelativeUrl(a, b)).to.be.equal('e.mp4');
        })

        it('Should return relative url if part of the pathnames are not equal', () => {
            const a = 'https://localhost:3000/a/b/c.mp4';
            const b = 'https://localhost:3000/ab/b/f.mp4';

            expect(Utils.getRelativeUrl(a, b)).to.be.equal('/ab/b/f.mp4');
        })

        it('Should return relative url if target pathname is longer than source pathname', () => {
            const a = 'https://localhost:3000/a/b/f.mp4';
            const b = 'https://localhost:3000/a/b/f/e/c.mp4';

            expect(Utils.getRelativeUrl(a, b)).to.be.equal('f/e/c.mp4');
        })

        it('Should return relative url if source pathname is longer than target pathname', () => {
            const a = 'https://localhost:3000/a/b/f/e/c.mp4';
            const b = 'https://localhost:3000/a/b/f.mp4';

            expect(Utils.getRelativeUrl(a, b)).to.be.equal('/a/b/f.mp4');
        })

        it('Should return relative url if source contains slash in the end', () => {
            const a = 'https://localhost:3000/a/';
            const b = 'https://localhost:3000/a/b.mp4';

            expect(Utils.getRelativeUrl(a, b)).to.be.equal('b.mp4');
        })

        it('Should return relative url if source pathnames are exceptionally long', () => {
            const a = 'https://localhost:3000/a/b/c/d/e/f/g/h/1.mp4';
            const b = 'https://localhost:3000/a/b/c/d/e/change/i/j/k/l/m/n/2.mp4';

            expect(Utils.getRelativeUrl(a, b)).to.be.equal('../../../change/i/j/k/l/m/n/2.mp4');
        })

        it('Should return relative url if source contains slash in the end and multiple elements in the path', () => {
            const a = 'https://localhost:3000/a/b/c/';
            const b = 'https://localhost:3000/a/b/x/c.mp4';

            expect(Utils.getRelativeUrl(a, b)).to.be.equal('../x/c.mp4');
        })
    })

    describe('parseHttpHeaders', () => {

        it('Should handle null header', () => {
            expect(Utils.parseHttpHeaders(null)).to.be.empty;
        })
    })

    describe('stringHasProtocol', () => {

        it('Should return true for valid http url', () => {
            expect(Utils.stringHasProtocol('http://dash.akamaized.net')).to.be.true;
        })

        it('Should return true for valid https url', () => {
            expect(Utils.stringHasProtocol('https://dash.akamaized.net')).to.be.true;
        })

        it('Should return false if url has no protocol', () => {
            expect(Utils.stringHasProtocol('dash.akamaized.net')).to.be.false;
        })
    })

    describe('addAdditionalQueryParameterToUrl', () => {

        it('Should escape URL with whitespaces correctly', () => {
            const url = 'https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd?a=something with spaces';
            const modifiedUrl = Utils.addAdditionalQueryParameterToUrl(url, [{ key: 'test', value: 'testvalue' }]);
            expect(modifiedUrl).to.be.equal('https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd?a=something with spaces&test=testvalue');
        })

        it('Should escape URL with CMCD parameters correctly', () => {
            const params = [{
                key: 'CMCD',
                value: 'bl=4000,br=14932,d=4000,dl=4000,mtp=84100,nor="bbb_30fps_3840x2160_12000k_3.m4v",ot=v,rtp=74700,sf=d,sid="4dba0bf4-e517-4b7c-b34a-d1a75206cd53",st=v,tb=14932'
            }];
            const url = 'https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd?a=something with spaces';
            const modifiedUrl = Utils.addAdditionalQueryParameterToUrl(url, params);
            expect(modifiedUrl).to.be.equal('https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd?a=something with spaces&CMCD=bl%3D4000%2Cbr%3D14932%2Cd%3D4000%2Cdl%3D4000%2Cmtp%3D84100%2Cnor%3D%22bbb_30fps_3840x2160_12000k_3.m4v%22%2Cot%3Dv%2Crtp%3D74700%2Csf%3Dd%2Csid%3D%224dba0bf4-e517-4b7c-b34a-d1a75206cd53%22%2Cst%3Dv%2Ctb%3D14932');
        })

        it('Should return the original URL if no query parameters are provided', () => {
            const url = 'https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd?a=something with spaces';
            const modifiedUrl = Utils.addAdditionalQueryParameterToUrl(url);
            expect(modifiedUrl).to.be.equal('https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd?a=something with spaces');
        })

        it('Should not change capitalization of existing query parameters', () => {
            const url = 'https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd?a=%3d';
            const params = [{
                key: 'CMCD',
                value: 'bl=4000,br=14932,d=4000,dl=4000,mtp=84100,nor="bbb_30fps_3840x2160_12000k_3.m4v",ot=v,rtp=74700,sf=d,sid="4dba0bf4-e517-4b7c-b34a-d1a75206cd53",st=v,tb=14932'
            }];
            const modifiedUrl = Utils.addAdditionalQueryParameterToUrl(url, params);
            expect(modifiedUrl).to.be.equal('https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd?a=%3d&CMCD=bl%3D4000%2Cbr%3D14932%2Cd%3D4000%2Cdl%3D4000%2Cmtp%3D84100%2Cnor%3D%22bbb_30fps_3840x2160_12000k_3.m4v%22%2Cot%3Dv%2Crtp%3D74700%2Csf%3Dd%2Csid%3D%224dba0bf4-e517-4b7c-b34a-d1a75206cd53%22%2Cst%3Dv%2Ctb%3D14932');

        })
    })

    describe('parseQueryParams', () => {
        it('should decode percent-encoded keys and values once', () => {
            expect(Utils.parseQueryParams('token=100%25&a%20b=%2541')).to.deep.equal([
                { key: 'token', value: '100%' },
                { key: 'a b', value: '%41' }
            ]);
        });

        it('should round-trip values through addAdditionalQueryParameterToUrl', () => {
            const params = Utils.parseQueryParams('token=100%25&x=%2541');

            expect(Utils.addAdditionalQueryParameterToUrl('https://example.com/seg.m4s', params))
                .to.equal('https://example.com/seg.m4s?token=100%25&x=%2541');
        });
    });

    describe('getHostFromUrl', () => {

        it('Should return a valid host for an http URL', () => {
            expect(Utils.getHostFromUrl('http://dash.akamaized.net')).to.be.equal('dash.akamaized.net');
        })

        it('Should return a valid host for an https URL', () => {
            expect(Utils.getHostFromUrl('https://dash.akamaized.net')).to.be.equal('dash.akamaized.net');
        })
    })

    describe('bufferSourceToArrayBuffer', () => {
        it('returns an ArrayBuffer unchanged', () => {
            const buffer = new ArrayBuffer(4);
            expect(Utils.bufferSourceToArrayBuffer(buffer)).to.equal(buffer);
        });

        it('copies only the bytes of a typed array that is a view on a part of its buffer', () => {
            const view = new Uint8Array([1, 2, 3, 4, 5, 6]).subarray(2, 5);
            const result = Utils.bufferSourceToArrayBuffer(view);
            expect(result).to.be.instanceOf(ArrayBuffer);
            expect(Array.from(new Uint8Array(result))).to.deep.equal([3, 4, 5]);
        });

        it('copies only the bytes of a DataView', () => {
            const view = new DataView(new Uint8Array([1, 2, 3, 4]).buffer, 1, 2);
            expect(Array.from(new Uint8Array(Utils.bufferSourceToArrayBuffer(view)))).to.deep.equal([2, 3]);
        });
    });

    describe('isArrayBuffer', () => {
        [
            { title: 'an ArrayBuffer', value: new ArrayBuffer(4) },
            { title: 'an ArrayBuffer of another window', value: arrayBufferFromOtherWindow(new ArrayBuffer(4)) }
        ].forEach(({ title, value }) => {
            it(`returns true for ${title}`, () => {
                expect(Utils.isArrayBuffer(value)).to.be.true;
            });
        });

        [
            { title: 'a typed array', value: new Uint8Array(4) },
            { title: 'a DataView', value: new DataView(new ArrayBuffer(4)) },
            { title: 'an object', value: { byteLength: 4 } },
            { title: 'null', value: null },
            { title: 'undefined', value: undefined }
        ].forEach(({ title, value }) => {
            it(`returns false for ${title}`, () => {
                expect(Utils.isArrayBuffer(value)).to.be.false;
            });
        });
    });

    describe('bufferSourceToHex', () => {
        it('returns the hex string of an ArrayBuffer of another window', () => {
            const buffer = arrayBufferFromOtherWindow(new Uint8Array([0x01, 0xab, 0xff]).buffer);

            expect(Utils.bufferSourceToHex(buffer)).to.equal('01abff');
        });
    });

    describe('getCodecFamily', () => {

        it('should return AAC codec family', () => {
            expect(Utils.getCodecFamily('mp4a.40.2')).to.be.equal(Constants.CODEC_FAMILIES.AAC);
        })

        it('should return AVC codec family for every AVC sample entry', () => {
            ['avc1.64001f', 'avc2.64001f', 'avc3.64001f', 'avc4.64001f'].forEach(codec => {
                expect(Utils.getCodecFamily(codec)).to.be.equal(Constants.CODEC_FAMILIES.AVC);
            });
        })

        it('should return HEVC codec family for every HEVC sample entry', () => {
            const codecs = ['hvc1', 'hvc2', 'hvc3', 'hev1', 'hev2', 'hev3'].map(entry => `${entry}.1.6.L93.90`);
            codecs.forEach(codec => {
                expect(Utils.getCodecFamily(codec)).to.be.equal(Constants.CODEC_FAMILIES.HEVC);
            });
        })

        it('should return default base for unknown family', () => {
            expect(Utils.getCodecFamily('vp09.00.10.08.00.02.02.02.00')).to.be.equal('vp09');
        })
    })

    describe('removeQueryParameterFromUrl', () => {

        it('Should remove query parameter from URL', () => {
            const url = 'http://13.38.43.87:8080/packeng/dash_ll.toml/ateme.mpd?CMCD=ot%3Dm%2Cpr%3D0.9900013331200346%2Csf%3Dd%2Csid%3D%22f3a875e8-da06-4261-b9fb-124ea694c524%22%2Cst%3Dl';
            const modifiedUrl = Utils.removeQueryParameterFromUrl(url, 'CMCD');
            expect(modifiedUrl).to.be.equal('http://13.38.43.87:8080/packeng/dash_ll.toml/ateme.mpd');
        })

        it('Should remove query parameter from URL and keep the existing one', () => {
            const url = 'http://13.38.43.87:8080/packeng/dash_ll.toml/ateme.mpd?CMCD=ot%3Dm%2Cpr%3D0.9900013331200346%2Csf%3Dd%2Csid%3D%22f3a875e8-da06-4261-b9fb-124ea694c524%22%2Cst%3Dl&test=123';
            const modifiedUrl = Utils.removeQueryParameterFromUrl(url, 'CMCD');
            expect(modifiedUrl).to.be.equal('http://13.38.43.87:8080/packeng/dash_ll.toml/ateme.mpd?test=123');
        })

        it('Should return original URL as query parameter to be removed is not included', () => {
            const url = 'http://13.38.43.87:8080/packeng/dash_ll.toml/ateme.mpd?CMCD=ot%3Dm%2Cpr%3D0.9900013331200346%2Csf%3Dd%2Csid%3D%22f3a875e8-da06-4261-b9fb-124ea694c524%22%2Cst%3Dl';
            const modifiedUrl = Utils.removeQueryParameterFromUrl(url, 'C');
            expect(modifiedUrl).to.be.equal('http://13.38.43.87:8080/packeng/dash_ll.toml/ateme.mpd?CMCD=ot%3Dm%2Cpr%3D0.9900013331200346%2Csf%3Dd%2Csid%3D%22f3a875e8-da06-4261-b9fb-124ea694c524%22%2Cst%3Dl');
        })

        it('Should return original URL if no parameter to be removed is specified', () => {
            const url = 'http://13.38.43.87:8080/packeng/dash_ll.toml/ateme.mpd?CMCD=ot%3Dm%2Cpr%3D0.9900013331200346%2Csf%3Dd%2Csid%3D%22f3a875e8-da06-4261-b9fb-124ea694c524%22%2Cst%3Dl';
            const modifiedUrl = Utils.removeQueryParameterFromUrl(url,);
            expect(modifiedUrl).to.be.equal('http://13.38.43.87:8080/packeng/dash_ll.toml/ateme.mpd?CMCD=ot%3Dm%2Cpr%3D0.9900013331200346%2Csf%3Dd%2Csid%3D%22f3a875e8-da06-4261-b9fb-124ea694c524%22%2Cst%3Dl');
        })

        it('Do not modify a string without query parameters', () => {
            const url = 'http://example.com';
            const modifiedUrl = Utils.removeQueryParameterFromUrl(url, 'CMCD');
            expect(modifiedUrl).to.be.equal(url);
        })
    })

    describe('parseUserAgent', () => {

        it('should detect Safari on macOS', () => {
            const ua = 'mozilla/5.0 (macintosh; intel mac os x 10_15_7) applewebkit/605.1.15 (khtml, like gecko) version/17.0 safari/605.1.15';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('safari');
        })

        it('should detect Edge', () => {
            const ua = 'mozilla/5.0 (windows nt 10.0; win64; x64) applewebkit/537.36 (khtml, like gecko) chrome/120.0.0.0 safari/537.36 edg/120.0.0.0';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('edge');
        })

        it('should detect Chrome on iOS (CriOS)', () => {
            const ua = 'mozilla/5.0 (iphone; cpu iphone os 17_0 like mac os x) applewebkit/605.1.15 (khtml, like gecko) crios/120.0.6099.119 mobile/15e148 safari/604.1';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('chrome');
        })

        it('should detect Firefox on iOS (FxiOS)', () => {
            const ua = 'mozilla/5.0 (iphone; cpu iphone os 17_0 like mac os x) applewebkit/605.1.15 (khtml, like gecko) fxios/120.0 mobile/15e148 safari/605.1.15';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('firefox');
        })

        it('should detect Chrome on desktop (Windows)', () => {
            const ua = 'mozilla/5.0 (windows nt 10.0; win64; x64) applewebkit/537.36 (khtml, like gecko) chrome/120.0.0.0 safari/537.36';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('chrome');
        })

        it('should detect Chrome on desktop (macOS)', () => {
            const ua = 'mozilla/5.0 (macintosh; intel mac os x 10_15_7) applewebkit/537.36 (khtml, like gecko) chrome/145.0.0.0 safari/537.36';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('chrome');
        })

        it('should detect Firefox on desktop (macOS)', () => {
            const ua = 'mozilla/5.0 (macintosh; intel mac os x 10.15; rv:148.0) gecko/20100101 firefox/148.0';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('firefox');
        })

        it('should detect Safari on iOS (real Safari, not CriOS/FxiOS)', () => {
            const ua = 'mozilla/5.0 (iphone; cpu iphone os 17_0 like mac os x) applewebkit/605.1.15 (khtml, like gecko) version/17.0 mobile/15e148 safari/604.1';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('safari');
        })

        it('should detect Safari on iPadOS (desktop UA since iPadOS 13)', () => {
            const ua = 'mozilla/5.0 (macintosh; intel mac os x 10_15_7) applewebkit/605.1.15 (khtml, like gecko) version/17.0 safari/605.1.15';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('safari');
        })

        it('should detect Edge on Android (EdgA)', () => {
            const ua = 'mozilla/5.0 (linux; android 13; pixel 7) applewebkit/537.36 (khtml, like gecko) chrome/120.0.0.0 mobile safari/537.36 edga/120.0.0.0';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('edge');
        })

        it('should detect Opera (OPR)', () => {
            const ua = 'mozilla/5.0 (windows nt 10.0; win64; x64) applewebkit/537.36 (khtml, like gecko) chrome/120.0.0.0 safari/537.36 opr/106.0.0.0';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('opera');
        })

        it('should detect Firefox on desktop', () => {
            const ua = 'mozilla/5.0 (windows nt 10.0; win64; x64; rv:121.0) gecko/20100101 firefox/121.0';
            const result = Utils.parseUserAgent(ua);
            expect(result.browser.name).to.equal('firefox');
        })

        it('should return empty browser name for empty string', () => {
            const result = Utils.parseUserAgent('');
            expect(result.browser.name).to.equal('');
        })

        it('should return empty browser name for unknown UA', () => {
            const result = Utils.parseUserAgent('some-unknown-agent/1.0');
            expect(result.browser.name).to.equal('');
        })

        it('should use navigator.userAgent when no argument is provided', () => {
            const result = Utils.parseUserAgent();
            expect(result).to.have.property('browser');
            expect(result.browser).to.have.property('name');
        })

        it('should fallback to navigator.userAgent when null is passed explicitly', () => {
            const result = Utils.parseUserAgent(null);
            expect(result).to.have.property('browser');
            expect(result.browser).to.have.property('name');
        })
    })
})
