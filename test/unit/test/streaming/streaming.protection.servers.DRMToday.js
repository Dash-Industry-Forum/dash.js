import { describe, it, beforeEach, expect } from 'vite-plus/test';
import DRMToday from '../../../../src/streaming/protection/servers/DRMToday.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import BASE64 from '../../../../externals/base64.js';

const WIDEVINE = ProtectionConstants.WIDEVINE_KEYSTEM_STRING;
const PLAYREADY = ProtectionConstants.PLAYREADY_KEYSTEM_STRING;

describe('DRMToday', () => {
    let context;

    function createUnderTest(config) {
        return DRMToday(context).getInstance(config);
    }

    beforeEach(() => {
        context = {};
    });

    describe('getLicenseMessage', () => {
        it('throws when BASE64 is missing in the config', () => {
            const drmToday = createUnderTest();

            expect(() => drmToday.getLicenseMessage()).toThrow('Missing config parameter(s)');
        });

        it('throws when BASE64 has no decodeArray', () => {
            const drmToday = createUnderTest({ BASE64: { decode: BASE64.decode } });

            expect(() => drmToday.getLicenseMessage({ license: 'AQID' }, WIDEVINE))
                .toThrow('Missing config parameter(s)');
        });
    });

    describe('with config', () => {
        let drmToday;

        beforeEach(() => {
            drmToday = createUnderTest({ BASE64 });
        });

        it('returns the same instance for the same context', () => {
            expect(DRMToday(context).getInstance()).toBe(drmToday);
        });

        it('returns the URL unchanged from getServerURLFromMessage', () => {
            const url = 'https://lic.drmtoday.com/license-proxy-widevine/cenc/';

            expect(drmToday.getServerURLFromMessage(url, new ArrayBuffer(4), 'license-request')).toBe(url);
        });

        it('returns POST as HTTP method', () => {
            expect(drmToday.getHTTPMethod('license-request')).toBe('POST');
        });

        [
            { keySystem: WIDEVINE, responseType: 'json' },
            { keySystem: PLAYREADY, responseType: 'arraybuffer' }
        ].forEach(({ keySystem, responseType }) => {
            it(`returns ${responseType} as response type for ${keySystem}`, () => {
                expect(drmToday.getResponseType(keySystem)).toBe(responseType);
            });
        });

        it('returns the decoded license of a Widevine JSON response', () => {
            // DRMToday wraps the Widevine license in JSON as base64 ("AQID" are the bytes 1, 2, 3)
            const licenseMessage = drmToday.getLicenseMessage({ license: 'AQID' }, WIDEVINE);

            expect(licenseMessage).toEqual(new Uint8Array([1, 2, 3]));
        });

        it('returns a PlayReady response unchanged as license message', () => {
            const response = new Uint8Array([1, 2, 3]).buffer;

            expect(drmToday.getLicenseMessage(response, PLAYREADY)).toBe(response);
        });

        it('returns a Widevine error response unchanged', () => {
            const response = { redirectUrl: null, message: 'not authorized' };

            expect(drmToday.getErrorResponse(response, WIDEVINE)).toBe(response);
        });

        it('converts a PlayReady error response to a string', () => {
            const response = new TextEncoder().encode('not authorized').buffer;

            expect(drmToday.getErrorResponse(response, PLAYREADY)).toBe('not authorized');
        });

        [
            { method: 'getResponseType', call: (keySystem) => drmToday.getResponseType(keySystem) },
            { method: 'getLicenseMessage', call: (keySystem) => drmToday.getLicenseMessage({}, keySystem) },
            { method: 'getErrorResponse', call: (keySystem) => drmToday.getErrorResponse({}, keySystem) }
        ].forEach(({ method, call }) => {
            it(`throws a TypeError from ${method} for an unsupported key system`, () => {
                // Current behaviour, not the intended one (#5259): keySystems[keySystemStr] is undefined for key
                // systems that DRMToday does not configure, e.g. ClearKey
                expect(() => call(ProtectionConstants.CLEARKEY_KEYSTEM_STRING)).toThrow(TypeError);
            });
        });
    });
});
