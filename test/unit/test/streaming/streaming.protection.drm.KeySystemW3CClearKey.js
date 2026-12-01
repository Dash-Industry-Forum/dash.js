import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import KeySystemW3CClearKey from '../../../../src/streaming/protection/drm/KeySystemW3CClearKey.js';
import BASE64 from '../../../../externals/base64.js';

describe('KeySystemW3CClearKey', () => {
    const KEY_ID = 'aKErXHNGb3gaDbYb_rocpw';
    const KEY = 'FmY0xnWCPCNaSpRG-tUuTQ';
    const protData = { clearkeys: { [KEY_ID]: KEY } };
    // ClearKey license request message of the CDM
    const message = new TextEncoder().encode(JSON.stringify({ kids: [KEY_ID], type: 'temporary' }));
    let context;
    let logger;
    let keySystem;

    function createUnderTest() {
        const debug = { getLogger: () => logger };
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

    it('returns null from getCDMData', () => {
        expect(keySystem.getCDMData()).toBeNull();
    });

    it('warns that the W3C Common PSSH systemID is used when it returns the clear keys', () => {
        keySystem.getClearKeysFromProtectionData(protData, message);

        expect(logger.warn).toHaveBeenCalledWith('ClearKey schemeIdURI is using W3C Common PSSH systemID ' +
            '(1077efec-c0b2-4d02-ace3-3c1e52e2fb4b) in Content Protection. See DASH-IF IOP v4.1 section 7.6.2.4');
    });

    it('returns the key pair of the key ID requested in the message', () => {
        const keyPairs = keySystem.getClearKeysFromProtectionData(protData, message).keyPairs;

        expect(keyPairs).toHaveLength(1);
        expect(keyPairs[0].keyID).toBe(KEY_ID);
        expect(keyPairs[0].key).toBe(KEY);
    });
});
