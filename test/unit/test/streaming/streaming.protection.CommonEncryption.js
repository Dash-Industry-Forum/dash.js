import { describe, it, beforeEach, expect } from 'vite-plus/test';
import CommonEncryption from '../../../../src/streaming/protection/CommonEncryption.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import Base64 from '../../../../externals/base64.js';

const WIDEVINE_UUID = ProtectionConstants.WIDEVINE_UUID;
const PLAYREADY_UUID = ProtectionConstants.PLAYREADY_UUID;
// Every byte below 0x10, so each of the five UUID groups needs its leading zero
const LOW_BYTES_UUID = '00010203-0405-0607-0809-0a0b0c0d0e0f';
const KID_1 = '01234567-89ab-cdef-fedc-ba9876543210';
const KID_2 = 'ffeeddcc-bbaa-9988-7766-554433221100';

function uuidToBytes(uuid) {
    return uuid.replace(/-/g, '').match(/.{2}/g).map((hex) => parseInt(hex, 16));
}

// ISO BMFF box: size (4), type (4), payload
function createBox(type, payload) {
    const box = new Uint8Array(8 + payload.length);
    new DataView(box.buffer).setUint32(0, box.length);
    box.set(Array.from(type).map((c) => c.charCodeAt(0)), 4);
    box.set(payload, 8);
    return box;
}

// pssh box payload: version (1), flags (3), SystemID (16), [version 1: KID count (4), KIDs (16 each)],
// data size (4), data
function createPsshBox(systemId, data, { version = 0, kids = [] } = {}) {
    const kidPart = version === 1 ? [0, 0, 0, kids.length, ...kids.flatMap(uuidToBytes)] : [];
    const payload = [version, 0, 0, 0, ...uuidToBytes(systemId), ...kidPart, 0, 0, 0, data.length, ...data];
    return createBox('pssh', payload);
}

function concat(...boxes) {
    return new Uint8Array(boxes.flatMap((box) => Array.from(box)));
}

describe('CommonEncryption', () => {
    const PSSH = 'AAAANHBzc2gAAAAA7e+LqXnWSs6jyCfc1R0h7QAAABQIARABGgZlbHV2aW8iBmVsdXZpbw==';

    describe('findMp4ProtectionElement', () => {
        const MP4_PROTECTION_SCHEME = 'urn:mpeg:dash:mp4protection:2011';

        it('returns null when there are no ContentProtection elements', () => {
            expect(CommonEncryption.findMp4ProtectionElement([])).toBeNull();
        });

        [
            { title: 'cenc', cp: { schemeIdUri: MP4_PROTECTION_SCHEME, value: 'cenc' } },
            { title: 'cbcs', cp: { schemeIdUri: MP4_PROTECTION_SCHEME, value: 'cbcs' } },
            { title: 'upper case values', cp: { schemeIdUri: MP4_PROTECTION_SCHEME.toUpperCase(), value: 'CENC' } }
        ].forEach(({ title, cp }) => {
            it(`returns the mp4protection element for ${title}`, () => {
                const widevine = { schemeIdUri: `urn:uuid:${WIDEVINE_UUID}`, value: 'cenc' };

                const result = CommonEncryption.findMp4ProtectionElement([widevine, cp]);

                expect(result).toBe(cp);
            });
        });

        [
            { title: 'the scheme is not cenc or cbcs', cp: { schemeIdUri: MP4_PROTECTION_SCHEME, value: 'cens' } },
            { title: 'the value is missing', cp: { schemeIdUri: MP4_PROTECTION_SCHEME } },
            { title: 'the schemeIdUri is missing', cp: { value: 'cenc' } },
            { title: 'the schemeIdUri is another one', cp: { schemeIdUri: `urn:uuid:${WIDEVINE_UUID}`, value: 'cenc' } }
        ].forEach(({ title, cp }) => {
            it(`returns null when ${title}`, () => {
                expect(CommonEncryption.findMp4ProtectionElement([cp])).toBeNull();
            });
        });

        it('returns the last element when several elements match', () => {
            const cenc = { schemeIdUri: MP4_PROTECTION_SCHEME, value: 'cenc' };
            const cbcs = { schemeIdUri: MP4_PROTECTION_SCHEME, value: 'cbcs' };

            expect(CommonEncryption.findMp4ProtectionElement([cenc, cbcs])).toBe(cbcs);
        });
    });

    describe('getPSSHData', () => {
        it('returns the data of a version 0 pssh box', () => {
            const box = createPsshBox(WIDEVINE_UUID, [0x0a, 0x0b, 0x0c]);

            const data = CommonEncryption.getPSSHData(box.buffer);

            expect(new Uint8Array(data)).toEqual(new Uint8Array([0x0a, 0x0b, 0x0c]));
        });

        it('skips the KIDs of a version 1 pssh box', () => {
            const box = createPsshBox(WIDEVINE_UUID, [0x0a, 0x0b], { version: 1, kids: [KID_1, KID_2] });

            const data = CommonEncryption.getPSSHData(box.buffer);

            expect(new Uint8Array(data)).toEqual(new Uint8Array([0x0a, 0x0b]));
        });
    });

    describe('parsePSSHList', () => {
        [null, undefined].forEach((data) => {
            it(`returns an empty list for ${data}`, () => {
                expect(CommonEncryption.parsePSSHList(data)).toEqual([]);
            });
        });

        it('maps the lower case system ID of each pssh box to the complete box', () => {
            const widevine = createPsshBox(WIDEVINE_UUID, [0x01]);
            const playReady = createPsshBox(PLAYREADY_UUID, [0x02, 0x03], { version: 1, kids: [KID_1] });

            const psshList = CommonEncryption.parsePSSHList(concat(widevine, playReady).buffer);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID, PLAYREADY_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(widevine);
            expect(new Uint8Array(psshList[PLAYREADY_UUID])).toEqual(playReady);
        });

        it('keeps the leading zeros of every system ID byte', () => {
            const box = createPsshBox(LOW_BYTES_UUID, [0x01]);

            const psshList = CommonEncryption.parsePSSHList(box.buffer);

            expect(Object.keys(psshList)).toEqual([LOW_BYTES_UUID]);
        });

        it('skips boxes that are not pssh boxes', () => {
            const free = createBox('free', [0x00, 0x00, 0x00, 0x00]);
            const widevine = createPsshBox(WIDEVINE_UUID, [0x01]);

            const psshList = CommonEncryption.parsePSSHList(concat(free, widevine).buffer);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(widevine);
        });

        it('skips pssh boxes with a version other than 0 or 1', () => {
            const version2 = createPsshBox(PLAYREADY_UUID, [0x01], { version: 2 });
            const widevine = createPsshBox(WIDEVINE_UUID, [0x01]);

            const psshList = CommonEncryption.parsePSSHList(concat(version2, widevine).buffer);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID]);
        });

        it('reads the buffer of a Uint8Array', () => {
            const box = createPsshBox(WIDEVINE_UUID, [0x01]);

            const psshList = CommonEncryption.parsePSSHList(box);

            expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(box);
        });

        it('parses the whole buffer of a Uint8Array that is a view on a part of it', () => {
            const playReady = createPsshBox(PLAYREADY_UUID, [0x01]);
            const widevine = createPsshBox(WIDEVINE_UUID, [0x02]);
            const view = concat(playReady, widevine).subarray(playReady.length);

            const psshList = CommonEncryption.parsePSSHList(view);

            // Current behaviour, not the intended one (#5256): data.buffer ignores byteOffset and length of the
            // view, so the PlayReady box before the view is parsed as well
            expect(Object.keys(psshList)).toEqual([PLAYREADY_UUID, WIDEVINE_UUID]);
        });
    });

    describe('getPSSHForKeySystem', () => {
        const initData = concat(createPsshBox(PLAYREADY_UUID, [0x01]), createPsshBox(WIDEVINE_UUID, [0x02]));

        it('returns the pssh box of the key system, also for an upper case UUID', () => {
            const keySystem = { uuid: WIDEVINE_UUID.toUpperCase() };

            const pssh = CommonEncryption.getPSSHForKeySystem(keySystem, initData.buffer);

            expect(new Uint8Array(pssh)).toEqual(createPsshBox(WIDEVINE_UUID, [0x02]));
        });

        [
            { title: 'the init data has no box for the key system', keySystem: { uuid: LOW_BYTES_UUID }, data: initData },
            { title: 'no key system is given', keySystem: null, data: initData },
            { title: 'no init data is given', keySystem: { uuid: WIDEVINE_UUID }, data: null }
        ].forEach(({ title, keySystem, data }) => {
            it(`returns null when ${title}`, () => {
                expect(CommonEncryption.getPSSHForKeySystem(keySystem, data ? data.buffer : data)).toBeNull();
            });
        });
    });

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

        it('returns null when the pssh of the ContentProtection element is null', () => {
            const result = CommonEncryption.parseInitDataFromContentProtection({ pssh: null }, Base64);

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

        function createContentProtection(url, prefix = 'dashif') {
            return { schemeIdUri: SCHEME_ID_URI, laUrl: { __prefix: prefix, __text: url } };
        }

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

        [null, []].forEach((mediaInfoArr) => {
            it(`returns null for ${JSON.stringify(mediaInfoArr)}`, () => {
                expect(CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfoArr, SCHEME_ID_URI)).toBeNull();
            });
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

        it('returns null when the laUrl element has no prefix', () => {
            delete mediaInfo[0].contentProtection[0].laUrl.__prefix;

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

        it('returns the first license server URL found in the media infos', () => {
            const mediaInfoArr = [
                null,
                { contentProtection: [] },
                { contentProtection: [createContentProtection('first-url', 'unknown')] },
                { contentProtection: [createContentProtection('second-url'), createContentProtection('third-url')] },
                { contentProtection: [createContentProtection('fourth-url')] }
            ];

            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfoArr, SCHEME_ID_URI);

            expect(result).toBe('second-url');
        });

        it('returns null when reading the media infos throws', () => {
            // A string has a length but no filter function
            const mediaInfoArr = [{ contentProtection: 'not-an-array' }];

            expect(CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfoArr, SCHEME_ID_URI)).toBeNull();
        });
    });

    describe('hexKidToBufferSource', () => {
        [
            { title: 'a KID with dashes', kid: KID_1 },
            { title: 'a KID without dashes', kid: KID_1.replace(/-/g, '') },
            { title: 'an upper case KID', kid: KID_1.toUpperCase() }
        ].forEach(({ title, kid }) => {
            it(`returns the 16 bytes of ${title}`, () => {
                const buffer = CommonEncryption.hexKidToBufferSource(kid);

                expect(buffer).toBeInstanceOf(ArrayBuffer);
                expect(new Uint8Array(buffer)).toEqual(new Uint8Array(uuidToBytes(KID_1)));
            });
        });
    });
});
