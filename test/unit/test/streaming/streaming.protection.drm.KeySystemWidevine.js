import { describe, it, beforeEach, expect } from 'vite-plus/test';
import KeySystemWidevine from '../../../../src/streaming/protection/drm/KeySystemWidevine.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import BASE64 from '../../../../externals/base64.js';

describe('KeySystemWidevine', () => {
    let context;
    let keySystem;

    function createUnderTest() {
        return KeySystemWidevine(context).getInstance({ BASE64 });
    }

    beforeEach(() => {
        context = {};
        keySystem = createUnderTest();
    });

    it('returns the same instance for the same context', () => {
        expect(KeySystemWidevine(context).getInstance()).toBe(keySystem);
    });

    it('exposes the Widevine UUID, schemeIdURI and system string', () => {
        expect(keySystem.uuid).toBe(ProtectionConstants.WIDEVINE_UUID);
        expect(keySystem.schemeIdURI).toBe(`urn:uuid:${ProtectionConstants.WIDEVINE_UUID}`);
        expect(keySystem.systemString).toBe(ProtectionConstants.WIDEVINE_KEYSTEM_STRING);
    });

    describe('getInitData', () => {
        it('returns the decoded cenc:pssh element', () => {
            const initData = keySystem.getInitData({ pssh: { __text: btoa('pssh-box') } });

            expect(new TextDecoder().decode(initData)).toBe('pssh-box');
        });

        it('returns null when there is no cenc:pssh element', () => {
            expect(keySystem.getInitData({})).toBeNull();
        });

        it('throws when it has no BASE64 to decode the cenc:pssh element', () => {
            const keySystemWithoutConfig = KeySystemWidevine({}).getInstance();

            // BASE64 is required config, which ProtectionKeyController always passes; the test only documents the
            // precondition
            expect(() => keySystemWithoutConfig.getInitData({ pssh: { __text: btoa('pssh-box') } })).toThrow(TypeError);
        });
    });

    it('returns the message bytes as license request', () => {
        const message = new Uint8Array([0x08, 0x04, 0x12, 0x00]);

        const licenseRequest = keySystem.getLicenseRequestFromMessage(message.buffer);

        expect(licenseRequest).toBeInstanceOf(Uint8Array);
        expect(licenseRequest).toEqual(message);
    });

    [
        { method: 'getRequestHeadersFromMessage', arg: new ArrayBuffer(4) },
        { method: 'getLicenseServerURLFromInitData', arg: new ArrayBuffer(4) },
        { method: 'getCDMData', arg: 'cdm-data' }
    ].forEach(({ method, arg }) => {
        it(`returns null from ${method}`, () => {
            expect(keySystem[method](arg)).toBeNull();
        });
    });
});
