import { describe, it, beforeEach, expect } from 'vite-plus/test';
import ClearKey from '../../../../src/streaming/protection/servers/ClearKey.js';
import ClearKeyKeySet from '../../../../src/streaming/protection/vo/ClearKeyKeySet.js';

describe('ClearKey', () => {
    let context;
    let licenseServer;

    function createUnderTest() {
        return ClearKey(context).getInstance();
    }

    beforeEach(() => {
        context = {};
        licenseServer = createUnderTest();
    });

    it('returns the same instance for the same context', () => {
        expect(ClearKey(context).getInstance()).toBe(licenseServer);
    });

    it('returns the URL unchanged from getServerURLFromMessage', () => {
        const url = 'https://clearkey.example.com/license';

        expect(licenseServer.getServerURLFromMessage(url, new ArrayBuffer(4), 'license-request')).toBe(url);
    });

    it('returns POST as HTTP method', () => {
        expect(licenseServer.getHTTPMethod('license-request')).toBe('POST');
    });

    it('returns json as response type', () => {
        expect(licenseServer.getResponseType('org.w3.clearkey')).toBe('json');
    });

    describe('getLicenseMessage', () => {
        it('returns null when the response has no keys', () => {
            expect(licenseServer.getLicenseMessage({ type: 'temporary' })).toBeNull();
        });

        it('returns the keys of a JSON Web Key Set without base64 padding', () => {
            const response = {
                keys: [
                    { kty: 'oct', kid: 'aKErXHNGb3gaDbYb_rocpw==', k: 'FmY0xnWCPCNaSpRG-tUuTQ==' },
                    { kty: 'oct', kid: 'ASNFZ4mrze_-3LqYdlQyEA', k: 'q83vASNFZ4mrze8BI0VniQ=' }
                ]
            };

            const keySet = licenseServer.getLicenseMessage(response);

            expect(keySet).toBeInstanceOf(ClearKeyKeySet);
            expect(keySet.keyPairs.map(({ keyID, key }) => [keyID, key])).toEqual([
                ['aKErXHNGb3gaDbYb_rocpw', 'FmY0xnWCPCNaSpRG-tUuTQ'],
                ['ASNFZ4mrze_-3LqYdlQyEA', 'q83vASNFZ4mrze8BI0VniQ']
            ]);
        });

        it('returns an empty key set for an empty key list', () => {
            const keySet = licenseServer.getLicenseMessage({ keys: [] });

            expect(keySet.keyPairs).toEqual([]);
        });
    });

    it('converts the error response to a string', () => {
        const response = new TextEncoder().encode('unknown key ID').buffer;

        expect(licenseServer.getErrorResponse(response)).toBe('unknown key ID');
    });
});
