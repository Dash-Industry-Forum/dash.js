import { describe, it, expect } from 'vite-plus/test';
import KeySystemMetadata from '../../../../src/streaming/protection/vo/KeySystemMetadata.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';

describe('KeySystemMetadata', () => {
    describe('constructor', () => {
        it('takes the key system, key ID, init data, protection data, CDM data and session of the config', () => {
            const config = {
                ks: { systemString: ProtectionConstants.WIDEVINE_KEYSTEM_STRING },
                keyId: 'key-id',
                initData: new ArrayBuffer(4),
                protData: { serverURL: 'https://license.example.com/' },
                cdmData: 'cdm-data',
                sessionId: 'session-id',
                sessionType: 'persistent-license'
            };

            const metadata = new KeySystemMetadata({ ...config, ignored: true });

            expect({ ...metadata }).toEqual(config);
        });
    });

    describe('getSystemStringsToApply', () => {
        const playReady = { systemString: ProtectionConstants.PLAYREADY_KEYSTEM_STRING };

        it('returns the systemStringPriority defined by the application', () => {
            const systemStringPriority = [ProtectionConstants.PLAYREADY_RECOMMENDATION_3000_KEYSTEM_STRING];

            const systemStrings = KeySystemMetadata.getSystemStringsToApply(playReady, { systemStringPriority });

            expect(systemStrings).toEqual(systemStringPriority);
        });

        it('returns the default PlayReady system strings without .recommendation.3000', () => {
            const systemStrings = KeySystemMetadata.getSystemStringsToApply(playReady, {});

            expect(systemStrings).toEqual([
                ProtectionConstants.PLAYREADY_KEYSTEM_STRING,
                ProtectionConstants.PLAYREADY_RECOMMENDATION_KEYSTEM_STRING
            ]);
        });

        it('returns the defaults when the systemStringPriority is empty', () => {
            const systemStrings = KeySystemMetadata.getSystemStringsToApply(playReady, { systemStringPriority: [] });

            expect(systemStrings).toEqual(ProtectionConstants.DEFAULT_SYSTEM_STRING_PRIORITY[playReady.systemString]);
        });

        it('falls back to the key system string when no defaults exist', () => {
            const widevine = { systemString: ProtectionConstants.WIDEVINE_KEYSTEM_STRING };

            const systemStrings = KeySystemMetadata.getSystemStringsToApply(widevine, null);

            expect(systemStrings).toEqual([ProtectionConstants.WIDEVINE_KEYSTEM_STRING]);
        });

        it('returns frozen defaults that callers cannot modify', () => {
            const systemStrings = KeySystemMetadata.getSystemStringsToApply(playReady, null);

            expect(Object.isFrozen(ProtectionConstants.DEFAULT_SYSTEM_STRING_PRIORITY)).toBe(true);
            expect(Object.isFrozen(systemStrings)).toBe(true);
        });
    });
});
