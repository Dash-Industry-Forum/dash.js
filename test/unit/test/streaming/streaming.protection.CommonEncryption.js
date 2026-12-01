import { describe, it, beforeEach, expect } from 'vite-plus/test';
import CommonEncryption from '../../../../src/streaming/protection/CommonEncryption.js';
import Base64 from '../../../../externals/base64.js';

describe('CommonEncryption', () => {
    const PSSH = 'AAAANHBzc2gAAAAA7e+LqXnWSs6jyCfc1R0h7QAAABQIARABGgZlbHV2aW8iBmVsdXZpbw==';

    describe('parseInitDataFromContentProtection', () => {
        function createContentProtection(psshText) {
            return {
                pssh: { __text: psshText },
                value: 'Widevine',
                schemeIdUri: 'urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed',
                KID: null
            };
        }

        it('returns null when the ContentProtection element has no pssh', () => {
            const result = CommonEncryption.parseInitDataFromContentProtection({}, Base64);

            expect(result).toBeNull();
        });

        [
            { title: 'the plain base64 pssh', psshText: PSSH },
            { title: 'the pssh without newlines', psshText: `\n${PSSH}\n` },
            {
                title: 'the pssh without whitespace',
                psshText: 'AAAANHBzc2gAAAAA7e+LqXnWSs6jy          Cfc1R0h7QAAABQIARABGgZlbHV2aW8iBmVsdXZpbw=='
            },
            {
                title: 'the pssh without whitespace and newlines',
                psshText: '\n\n\nAAAANHBzc2gAAAAA7e+LqXnWSs6jy          Cfc1R0h7QAAABQIARABGgZlbHV2aW8iBmVsdXZpbw==\n\n'
            }
        ].forEach(({ title, psshText }) => {
            it(`returns the decoded bytes of ${title}`, () => {
                const cpData = createContentProtection(psshText);

                const result = CommonEncryption.parseInitDataFromContentProtection(cpData, Base64);

                expect(new Uint8Array(result)).toEqual(Base64.decodeArray(PSSH));
            });
        });
    });

    describe('getLicenseServerUrlFromMediaInfo', () => {
        const SCHEME_ID_URI = 'abcd-efgh';
        let mediaInfo;

        beforeEach(() => {
            mediaInfo = [{
                contentProtection: [{
                    schemeIdUri: SCHEME_ID_URI,
                    laUrl: {
                        __prefix: 'dashif',
                        __text: 'license-server-url'
                    }
                }]
            }];
        });

        it('returns null when no ContentProtection element matches the schemeIdUri', () => {
            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, 'nomatch');

            expect(result).toBeNull();
        });

        it('returns null when the license server URL is empty', () => {
            mediaInfo[0].contentProtection[0].laUrl.__text = '';

            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, SCHEME_ID_URI);

            expect(result).toBeNull();
        });

        it('returns null when the laUrl element has an unknown prefix', () => {
            mediaInfo[0].contentProtection[0].laUrl.__prefix = 'wrongprefix';

            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, SCHEME_ID_URI);

            expect(result).toBeNull();
        });

        it('returns null when the ContentProtection element has no laUrl element', () => {
            delete mediaInfo[0].contentProtection[0].laUrl;

            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, SCHEME_ID_URI);

            expect(result).toBeNull();
        });

        ['dashif', 'clearkey', 'ck'].forEach((prefix) => {
            it(`returns the license server URL of a ${prefix}:laurl element`, () => {
                mediaInfo[0].contentProtection[0].laUrl.__prefix = prefix;

                const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, SCHEME_ID_URI);

                expect(result).toBe('license-server-url');
            });
        });
    });
});
