import { describe, it, beforeEach, expect } from 'vite-plus/test';
import KeySystemClearKey from '../../../../src/streaming/protection/drm/KeySystemClearKey.js';
import ClearKeyKeySet from '../../../../src/streaming/protection/vo/ClearKeyKeySet.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import BASE64 from '../../../../externals/base64.js';

function toText(bytes) {
    return new TextDecoder().decode(bytes);
}

describe('KeySystemClearKey', () => {
    const KEY_ID = 'aKErXHNGb3gaDbYb_rocpw';
    const KEY = 'FmY0xnWCPCNaSpRG-tUuTQ';
    const OTHER_KEY_ID = 'ASNFZ4mrze_-3LqYdlQyEA';
    const OTHER_KEY = 'q83vASNFZ4mrze8BI0VniQ';
    // ClearKey license request message of the CDM
    const message = new TextEncoder().encode(JSON.stringify({ kids: [KEY_ID, OTHER_KEY_ID], type: 'temporary' }));
    let context;
    let keySystem;

    function createUnderTest() {
        return KeySystemClearKey(context).getInstance({ BASE64 });
    }

    beforeEach(() => {
        context = {};
        keySystem = createUnderTest();
    });

    it('returns the same instance for the same context', () => {
        expect(KeySystemClearKey(context).getInstance()).toBe(keySystem);
    });

    it('exposes the ClearKey UUID, schemeIdURI and system string', () => {
        expect(keySystem.uuid).toBe(ProtectionConstants.CLEARKEY_UUID);
        expect(keySystem.schemeIdURI).toBe(`urn:uuid:${ProtectionConstants.CLEARKEY_UUID}`);
        expect(keySystem.systemString).toBe(ProtectionConstants.CLEARKEY_KEYSTEM_STRING);
    });

    it('returns a JSON Content-Type from getRequestHeadersFromMessage', () => {
        expect(keySystem.getRequestHeadersFromMessage(message)).toEqual({ 'Content-Type': 'application/json' });
    });

    it('returns null from getLicenseServerURLFromInitData', () => {
        expect(keySystem.getLicenseServerURLFromInitData(new ArrayBuffer(8))).toBeNull();
    });

    it('returns null from getCDMData', () => {
        expect(keySystem.getCDMData('cdm-data')).toBeNull();
    });

    describe('getLicenseRequestFromMessage', () => {
        it('returns the JSON message as compact string', () => {
            const formatted = new TextEncoder().encode('{\n  "kids": [ "a", "b" ],\n  "type": "temporary"\n}');

            expect(keySystem.getLicenseRequestFromMessage(formatted.buffer))
                .toBe('{"kids":["a","b"],"type":"temporary"}');
        });
    });

    describe('getInitData', () => {
        it('returns the decoded cenc:pssh element', () => {
            const cp = { pssh: { __text: btoa('pssh-box') } };

            const initData = keySystem.getInitData(cp, { cencDefaultKid: '01234567-89ab-cdef-fedc-ba9876543210' });

            expect(toText(initData)).toBe('pssh-box');
        });

        it('creates keyids init data from the default KID when there is no cenc:pssh element', () => {
            const cencContentProtection = { cencDefaultKid: '01234567-89ab-cdef-fedc-ba9876543210' };

            const initData = keySystem.getInitData({}, cencContentProtection);

            // The KID bytes in base64url without padding
            expect(JSON.parse(toText(initData))).toEqual({ kids: ['ASNFZ4mrze_-3LqYdlQyEA'] });
        });

        it('returns null when there is neither a cenc:pssh element nor a cenc ContentProtection element', () => {
            expect(keySystem.getInitData({}, null)).toBeNull();
        });

        it('returns null when the ContentProtection element cannot be read', () => {
            expect(keySystem.getInitData(null, null)).toBeNull();
        });

        it('returns null when it has no BASE64 to decode the cenc:pssh element', () => {
            const keySystemWithoutConfig = KeySystemClearKey({}).getInstance();

            expect(keySystemWithoutConfig.getInitData({ pssh: { __text: btoa('pssh-box') } }, null)).toBeNull();
        });

        it('creates keyids init data with a null KID when the default KID is missing', () => {
            const initData = keySystem.getInitData({}, {});

            // Current behaviour, not the intended one (#5259): the failed KID conversion returns null, which
            // ends up in the init data instead of making getInitData return null
            expect(JSON.parse(toText(initData))).toEqual({ kids: [null] });
        });
    });

    describe('getClearKeysFromProtectionData', () => {
        it('returns null when there is no protection data', () => {
            expect(keySystem.getClearKeysFromProtectionData(null, message)).toBeNull();
        });

        it('returns the key pairs of the key IDs requested in the message', () => {
            const protData = { clearkeys: { [OTHER_KEY_ID]: OTHER_KEY, [KEY_ID]: KEY, unused: 'unused-key' } };

            const keySet = keySystem.getClearKeysFromProtectionData(protData, message);

            expect(keySet).toBeInstanceOf(ClearKeyKeySet);
            expect(keySet.keyPairs.map(({ keyID, key }) => [keyID, key])).toEqual([[KEY_ID, KEY],
                [OTHER_KEY_ID, OTHER_KEY]]);
        });

        [
            { title: 'a requested key ID is unknown', protData: { clearkeys: { [KEY_ID]: KEY } }, missing: OTHER_KEY_ID },
            { title: 'the protection data has no clear keys', protData: {}, missing: KEY_ID }
        ].forEach(({ title, protData, missing }) => {
            it(`throws when ${title}`, () => {
                expect(() => keySystem.getClearKeysFromProtectionData(protData, message))
                    .toThrow(`DRM: ClearKey keyID (${missing}) is not known!`);
            });
        });
    });
});
