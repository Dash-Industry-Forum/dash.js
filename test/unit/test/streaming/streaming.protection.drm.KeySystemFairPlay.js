import { describe, it, beforeEach, expect } from 'vite-plus/test';
import KeySystemFairPlay from '../../../../src/streaming/protection/drm/KeySystemFairPlay.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';

describe('KeySystemFairPlay', () => {
    let context;
    let keySystem;

    function createUnderTest() {
        return KeySystemFairPlay(context).getInstance();
    }

    beforeEach(() => {
        context = {};
        keySystem = createUnderTest();
    });

    it('returns the same instance for the same context', () => {
        expect(KeySystemFairPlay(context).getInstance()).toBe(keySystem);
    });

    [
        { property: 'uuid', value: ProtectionConstants.FAIRPLAY_UUID },
        { property: 'systemString', value: ProtectionConstants.FAIRPLAY_KEYSTEM_STRING },
        { property: 'schemeIdURI', value: 'urn:uuid:' + ProtectionConstants.FAIRPLAY_UUID }
    ].forEach(({ property, value }) => {
        it(`has ${value} as ${property}`, () => {
            expect(keySystem[property]).toBe(value);
        });
    });

    it('returns null from getInitData because FairPlay has no PSSH', () => {
        expect(keySystem.getInitData({})).toBeNull();
    });

    it('returns the message bytes from getLicenseRequestFromMessage', () => {
        const message = new Uint8Array([1, 2, 3, 4]).buffer;

        const result = keySystem.getLicenseRequestFromMessage(message);

        expect(result).toBeInstanceOf(Uint8Array);
        expect(result).toEqual(new Uint8Array([1, 2, 3, 4]));
    });

    it('returns an application/octet-stream Content-Type from getRequestHeadersFromMessage', () => {
        expect(keySystem.getRequestHeadersFromMessage()).toEqual({ 'Content-Type': 'application/octet-stream' });
    });

    it('returns null from getLicenseServerURLFromInitData', () => {
        expect(keySystem.getLicenseServerURLFromInitData()).toBeNull();
    });

    it('returns null from getCDMData', () => {
        expect(keySystem.getCDMData()).toBeNull();
    });
});
