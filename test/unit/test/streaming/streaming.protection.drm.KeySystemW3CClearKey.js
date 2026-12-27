import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import KeySystemW3CClearKey from '../../../../src/streaming/protection/drm/KeySystemW3CClearKey.js';
import ClearKeyKeySet from '../../../../src/streaming/protection/vo/ClearKeyKeySet.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import BASE64 from '../../../../externals/base64.js';

describe('KeySystemW3CClearKey', () => {
    const KEY_ID = 'aKErXHNGb3gaDbYb_rocpw';
    const KEY = 'FmY0xnWCPCNaSpRG-tUuTQ';
    const protData = { clearkeys: { [KEY_ID]: KEY } };
    // ClearKey license request message of the CDM
    const message = new TextEncoder().encode(JSON.stringify({ kids: [KEY_ID], type: 'temporary' }));
    let context;
    let logger;
    let debug;
    let keySystem;

    function createUnderTest() {
        debug = { getLogger: vi.fn(() => logger) };
        return KeySystemW3CClearKey(context).getInstance({ BASE64, debug });
    }

    beforeEach(() => {
        context = {};
        logger = { warn: vi.fn() };
        keySystem = createUnderTest();
    });

    it('returns the same instance for the same context', () => {
        expect(KeySystemW3CClearKey(context).getInstance()).toBe(keySystem);
    });

    it('creates its logger without an instance', () => {
        // Current behaviour, not the intended one (#5259): the logger is created before instance is assigned
        expect(debug.getLogger).toHaveBeenCalledWith(undefined);
    });

    it('exposes the W3C common PSSH UUID with the ClearKey system string', () => {
        expect(keySystem.uuid).toBe(ProtectionConstants.W3C_CLEARKEY_UUID);
        expect(keySystem.schemeIdURI).toBe(`urn:uuid:${ProtectionConstants.W3C_CLEARKEY_UUID}`);
        expect(keySystem.systemString).toBe(ProtectionConstants.CLEARKEY_KEYSTEM_STRING);
    });

    it('returns null from getCDMData', () => {
        expect(keySystem.getCDMData()).toBeNull();
    });

    it('returns null from getRequestHeadersFromMessage', () => {
        expect(keySystem.getRequestHeadersFromMessage(message)).toBeNull();
    });

    it('returns null from getLicenseServerURLFromInitData', () => {
        expect(keySystem.getLicenseServerURLFromInitData(new ArrayBuffer(8))).toBeNull();
    });

    it('returns the message bytes as license request', () => {
        const licenseRequest = keySystem.getLicenseRequestFromMessage(message.buffer);

        expect(licenseRequest).toBeInstanceOf(Uint8Array);
        expect(licenseRequest).toEqual(message);
    });

    describe('getInitData', () => {
        it('returns the decoded cenc:pssh element', () => {
            const initData = keySystem.getInitData({ pssh: { __text: btoa('pssh-box') } });

            expect(new TextDecoder().decode(initData)).toBe('pssh-box');
        });

        it('returns null when there is no cenc:pssh element', () => {
            expect(keySystem.getInitData({})).toBeNull();
        });
    });

    describe('getClearKeysFromProtectionData', () => {
        it('warns that the W3C Common PSSH systemID is used when it returns the clear keys', () => {
            keySystem.getClearKeysFromProtectionData(protData, message);

            expect(logger.warn).toHaveBeenCalledWith('ClearKey schemeIdURI is using W3C Common PSSH systemID ' +
                '(1077efec-c0b2-4d02-ace3-3c1e52e2fb4b) in Content Protection. See DASH-IF IOP v4.1 section 7.6.2.4');
        });

        it('returns the key pair of the key ID requested in the message', () => {
            const keySet = keySystem.getClearKeysFromProtectionData(protData, message);

            expect(keySet).toBeInstanceOf(ClearKeyKeySet);
            expect(keySet.keyPairs).toHaveLength(1);
            expect(keySet.keyPairs[0].keyID).toBe(KEY_ID);
            expect(keySet.keyPairs[0].key).toBe(KEY);
        });

        it('returns null and does not warn when there is no protection data', () => {
            const keySet = keySystem.getClearKeysFromProtectionData(null, message);

            expect(keySet).toBeNull();
            expect(logger.warn).not.toHaveBeenCalled();
        });

        [
            { title: 'the requested key ID is unknown', protectionData: { clearkeys: { other: KEY } } },
            { title: 'the protection data has no clear keys', protectionData: {} }
        ].forEach(({ title, protectionData }) => {
            it(`throws when ${title}`, () => {
                expect(() => keySystem.getClearKeysFromProtectionData(protectionData, message))
                    .toThrow(`DRM: ClearKey keyID (${KEY_ID}) is not known!`);
            });
        });
    });
});
