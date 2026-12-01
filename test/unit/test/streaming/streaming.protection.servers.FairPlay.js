import { describe, it, beforeEach, expect } from 'vite-plus/test';
import FairPlay from '../../../../src/streaming/protection/servers/FairPlay.js';

describe('FairPlay', () => {
    let context;
    let licenseServerData;

    function createUnderTest() {
        return FairPlay(context).getInstance();
    }

    function toArrayBuffer(text) {
        return new TextEncoder().encode(text).buffer;
    }

    function toText(arrayBuffer) {
        return String.fromCharCode.apply(null, new Uint8Array(arrayBuffer));
    }

    beforeEach(() => {
        context = {};
        licenseServerData = createUnderTest();
    });

    it('returns the same instance for the same context', () => {
        expect(FairPlay(context).getInstance()).toBe(licenseServerData);
    });

    it('returns POST as HTTP method', () => {
        expect(licenseServerData.getHTTPMethod()).toBe('POST');
    });

    it('returns arraybuffer as response type', () => {
        expect(licenseServerData.getResponseType()).toBe('arraybuffer');
    });

    describe('getLicenseMessage', () => {
        it('returns a raw binary CKC unchanged', () => {
            // Binary data that is neither UTF-8 text nor base64
            const binaryData = new Uint8Array([0x00, 0x01, 0xFF, 0xFE, 0x80, 0x90]);

            const result = licenseServerData.getLicenseMessage(binaryData.buffer);

            expect(result).toBe(binaryData.buffer);
        });

        [
            { title: 'a base64 encoded CKC', response: 'SGVsbG8=' },
            { title: 'a base64 CKC wrapped in <ckc>', response: '<ckc>SGVsbG8=</ckc>' },
            { title: 'a base64 CKC wrapped in JSON', response: '{"ckc": "SGVsbG8="}' }
        ].forEach(({ title, response }) => {
            it(`decodes ${title}`, () => {
                const result = licenseServerData.getLicenseMessage(toArrayBuffer(response));

                expect(toText(result)).toBe('Hello');
            });
        });
    });

    it('returns the URL unchanged from getServerURLFromMessage', () => {
        const url = 'https://fps.example.com/license';

        expect(licenseServerData.getServerURLFromMessage(url)).toBe(url);
    });

    it('converts the error response to a string', () => {
        const errorResponse = new Uint8Array([72, 101, 108, 108, 111]).buffer;

        expect(licenseServerData.getErrorResponse(errorResponse)).toBe('Hello');
    });
});
