import { describe, it, beforeEach, expect } from 'vite-plus/test';
import Widevine from '../../../../src/streaming/protection/servers/Widevine.js';

describe('Widevine', () => {
    let context;
    let licenseServer;

    function createUnderTest() {
        return Widevine(context).getInstance();
    }

    beforeEach(() => {
        context = {};
        licenseServer = createUnderTest();
    });

    it('returns the same instance for the same context', () => {
        expect(Widevine(context).getInstance()).toBe(licenseServer);
    });

    it('returns the URL unchanged from getServerURLFromMessage', () => {
        const url = 'https://widevine.example.com/license';

        expect(licenseServer.getServerURLFromMessage(url, new ArrayBuffer(4), 'license-request')).toBe(url);
    });

    it('returns POST as HTTP method', () => {
        expect(licenseServer.getHTTPMethod('license-request')).toBe('POST');
    });

    it('returns arraybuffer as response type', () => {
        expect(licenseServer.getResponseType('com.widevine.alpha', 'license-request')).toBe('arraybuffer');
    });

    it('returns the response unchanged as license message', () => {
        const response = new Uint8Array([0x08, 0x02]).buffer;

        expect(licenseServer.getLicenseMessage(response)).toBe(response);
    });

    it('converts the error response to a string', () => {
        const response = new TextEncoder().encode('license denied').buffer;

        expect(licenseServer.getErrorResponse(response)).toBe('license denied');
    });
});
