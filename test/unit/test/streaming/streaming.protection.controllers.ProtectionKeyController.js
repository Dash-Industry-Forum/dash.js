import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ProtectionKeyController from '../../../../src/streaming/protection/controllers/ProtectionKeyController.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import DRMToday from '../../../../src/streaming/protection/servers/DRMToday.js';
import Widevine from '../../../../src/streaming/protection/servers/Widevine.js';
import FairPlay from '../../../../src/streaming/protection/servers/FairPlay.js';
import PlayReady from '../../../../src/streaming/protection/servers/PlayReady.js';
import ClearKey from '../../../../src/streaming/protection/servers/ClearKey.js';
import Settings from '../../../../src/core/Settings.js';
import BASE64 from '../../../../externals/base64.js';

const PLAYREADY = ProtectionConstants.PLAYREADY_KEYSTEM_STRING;
const WIDEVINE = ProtectionConstants.WIDEVINE_KEYSTEM_STRING;
const FAIRPLAY = ProtectionConstants.FAIRPLAY_KEYSTEM_STRING;
const CLEARKEY = ProtectionConstants.CLEARKEY_KEYSTEM_STRING;
const MP4_PROTECTION_SCHEME = 'urn:mpeg:dash:mp4protection:2011';

const KID = '01234567-89ab-cdef-fedc-ba9876543210';

function uuidToBytes(uuid) {
    return uuid.replace(/-/g, '').match(/.{2}/g).map((hex) => parseInt(hex, 16));
}

function concat(...parts) {
    return new Uint8Array(parts.flatMap((part) => Array.from(part)));
}

function createBox(type, payload) {
    const box = new Uint8Array(8 + payload.length);
    new DataView(box.buffer).setUint32(0, box.length);
    box.set(Array.from(type).map((c) => c.charCodeAt(0)), 4);
    box.set(payload, 8);
    return box;
}

// pssh box, version 0: size, 'pssh', version + flags, SystemID, data size, data
function createPsshBox(systemId, data = [0x01, 0x02, 0x03]) {
    const payload = new Uint8Array(4 + 16 + 4 + data.length);
    payload.set(uuidToBytes(systemId), 4);
    new DataView(payload.buffer).setUint32(20, data.length);
    payload.set(data, 24);
    return createBox('pssh', payload);
}

// sinf > frma + schi > tenc. The KID starts 12 bytes after the 'tenc' fourcc.
function createSinf({ perSampleIvSize = 0, constantIv = [] } = {}) {
    const constantIvPart = constantIv.length > 0 ? [constantIv.length, ...constantIv] : [];
    const tencPayload = [0x01, 0, 0, 0, 0, 0x19, 0x01, perSampleIvSize, ...uuidToBytes(KID), ...constantIvPart];
    const tenc = createBox('tenc', tencPayload);
    const frma = createBox('frma', [0x61, 0x76, 0x63, 0x31]);
    return createBox('sinf', concat(frma, createBox('schi', tenc)));
}

// Safari sends sinf initData as JSON: {"sinf": ["<base64 sinf box>"]}
function toSafariInitData(sinfBytes) {
    const json = JSON.stringify({ sinf: [btoa(String.fromCharCode(...sinfBytes))] });
    return new TextEncoder().encode(json).buffer;
}

function textToBuffer(text) {
    return new TextEncoder().encode(text).buffer;
}

describe('ProtectionKeyController', () => {
    let context;
    let logger;
    let debug;
    let settings;
    let controller;

    function createUnderTest() {
        const protectionKeyController = ProtectionKeyController(context).getInstance();
        protectionKeyController.setConfig({ debug, BASE64, settings });
        protectionKeyController.initialize();
        return protectionKeyController;
    }

    function getKeySystemByUuid(uuid) {
        return controller.getKeySystems().find((ks) => ks.uuid === uuid);
    }

    beforeEach(() => {
        context = {};
        logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        debug = { getLogger: vi.fn(() => logger) };
        settings = Settings(context).getInstance();
        controller = createUnderTest();
    });

    describe('initialize', () => {
        it('creates the key systems in priority order PlayReady, Widevine, FairPlay, ClearKey, W3C ClearKey', () => {
            const uuids = controller.getKeySystems().map((ks) => ks.uuid);

            expect(uuids).toEqual([
                ProtectionConstants.PLAYREADY_UUID,
                ProtectionConstants.WIDEVINE_UUID,
                ProtectionConstants.FAIRPLAY_UUID,
                ProtectionConstants.CLEARKEY_UUID,
                ProtectionConstants.W3C_CLEARKEY_UUID
            ]);
        });

        it('replaces previously set key systems when called again', () => {
            controller.setKeySystems([]);

            controller.initialize();

            expect(controller.getKeySystems()).toHaveLength(5);
        });

        it('passes BASE64 to the key systems when it builds PlayReady init data from a PRO header', () => {
            const proHeader = [0x0a, 0x0b, 0x0c];
            const contentProtection = {
                schemeIdUri: 'urn:uuid:' + ProtectionConstants.PLAYREADY_UUID,
                pro: { __text: btoa(String.fromCharCode(...proHeader)) }
            };

            const [metadata] = controller.getSupportedKeySystemMetadataFromContentProtection([contentProtection]);

            // The PRO header is wrapped into a pssh box: the decoded header bytes are its last bytes
            expect(Array.from(new Uint8Array(metadata.initData)).slice(-3)).toEqual(proHeader);
        });

        it('passes the settings to the PlayReady key system', () => {
            settings.update({ streaming: { protection: { detectPlayreadyMessageFormat: true } } });
            const oddLengthMessage = new Uint8Array([0x01, 0x02, 0x03]).buffer;
            const playReady = controller.getKeySystemBySystemString(PLAYREADY);

            // With detectPlayreadyMessageFormat a message with an odd byte length is passed on unchanged
            const request = playReady.getLicenseRequestFromMessage(oddLengthMessage);

            expect(request).toBe(oddLengthMessage);
        });

        it('throws when no debug object was configured, because W3C ClearKey needs a logger', () => {
            const protectionKeyController = ProtectionKeyController({}).getInstance();
            protectionKeyController.setConfig({ BASE64, settings });

            // debug is required config, which Protection.js always passes; the test only documents the precondition
            expect(() => protectionKeyController.initialize()).toThrow(TypeError);
        });
    });

    describe('setConfig', () => {
        it('keeps the previous configuration when called without a config object', () => {
            controller.setConfig(null);
            controller.setConfig(undefined);
            const message = textToBuffer(JSON.stringify({ kids: ['unknown'] }));

            const keySet = controller.processClearKeyLicenseRequest(
                controller.getKeySystemBySystemString(CLEARKEY), { clearkeys: {} }, message);

            expect(keySet).toBeNull();
            expect(logger.error).toHaveBeenCalledOnce();
        });

        it('keeps the previous configuration for properties missing in a later config', () => {
            controller.setConfig({});
            const message = textToBuffer(JSON.stringify({ kids: ['unknown'] }));

            controller.processClearKeyLicenseRequest(
                controller.getKeySystemBySystemString(CLEARKEY), { clearkeys: {} }, message);

            expect(logger.error).toHaveBeenCalledOnce();
        });
    });

    describe('getKeySystems and setKeySystems', () => {
        it('returns the key systems set before', () => {
            const keySystems = [{ systemString: 'com.example.drm' }];

            controller.setKeySystems(keySystems);

            expect(controller.getKeySystems()).toBe(keySystems);
            expect(controller.getKeySystemBySystemString('com.example.drm')).toBe(keySystems[0]);
            expect(controller.getKeySystemBySystemString(WIDEVINE)).toBeNull();
        });
    });

    describe('getKeySystemBySystemString', () => {
        [
            { systemString: PLAYREADY, uuid: ProtectionConstants.PLAYREADY_UUID },
            { systemString: WIDEVINE, uuid: ProtectionConstants.WIDEVINE_UUID },
            { systemString: FAIRPLAY, uuid: ProtectionConstants.FAIRPLAY_UUID },
            // ClearKey and W3C ClearKey share the system string, the first one in the list wins
            { systemString: CLEARKEY, uuid: ProtectionConstants.CLEARKEY_UUID }
        ].forEach(({ systemString, uuid }) => {
            it(`returns the key system with uuid ${uuid} when asked for ${systemString}`, () => {
                const keySystem = controller.getKeySystemBySystemString(systemString);

                expect(keySystem.uuid).toBe(uuid);
            });
        });

        it('returns null when the system string is unknown', () => {
            expect(controller.getKeySystemBySystemString('com.example.drm')).toBeNull();
        });
    });

    describe('isClearKey', () => {
        [
            { name: 'ClearKey', uuid: ProtectionConstants.CLEARKEY_UUID, expected: true },
            { name: 'W3C ClearKey', uuid: ProtectionConstants.W3C_CLEARKEY_UUID, expected: true },
            { name: 'Widevine', uuid: ProtectionConstants.WIDEVINE_UUID, expected: false },
            { name: 'PlayReady', uuid: ProtectionConstants.PLAYREADY_UUID, expected: false },
            { name: 'FairPlay', uuid: ProtectionConstants.FAIRPLAY_UUID, expected: false }
        ].forEach(({ name, uuid, expected }) => {
            it(`returns ${expected} when the key system is ${name}`, () => {
                expect(controller.isClearKey(getKeySystemByUuid(uuid))).toBe(expected);
            });
        });

        it('returns false when an other object only has the ClearKey system string', () => {
            expect(controller.isClearKey({ systemString: CLEARKEY })).toBe(false);
        });
    });

    describe('initDataEquals', () => {
        [
            { name: 'both are equal', a: [1, 2, 3], b: [1, 2, 3], expected: true },
            { name: 'both are empty', a: [], b: [], expected: true },
            { name: 'the first byte differs', a: [9, 2, 3], b: [1, 2, 3], expected: false },
            { name: 'the last byte differs', a: [1, 2, 3], b: [1, 2, 9], expected: false },
            { name: 'one is a prefix of the other', a: [1, 2], b: [1, 2, 3], expected: false },
            { name: 'the lengths differ', a: [1, 2, 3, 4], b: [1, 2, 3], expected: false }
        ].forEach(({ name, a, b, expected }) => {
            it(`returns ${expected} when ${name}`, () => {
                const result = controller.initDataEquals(new Uint8Array(a).buffer, new Uint8Array(b).buffer);

                expect(result).toBe(expected);
            });
        });
    });

    describe('getSupportedKeySystemMetadataFromContentProtection', () => {
        function createPsshContentProtection(systemId, extra = {}) {
            const pssh = createPsshBox(systemId);
            return {
                schemeIdUri: 'urn:uuid:' + systemId,
                pssh: { __text: btoa(String.fromCharCode(...pssh)) },
                ...extra
            };
        }

        [null, undefined, []].forEach((contentProtections) => {
            it(`returns an empty list when the content protection elements are ${JSON.stringify(contentProtections)}`,
                () => {
                    const result = controller.getSupportedKeySystemMetadataFromContentProtection(contentProtections);

                    expect(result).toEqual([]);
                });
        });

        it('returns the metadata built from a Widevine ContentProtection element', () => {
            const contentProtection = createPsshContentProtection(ProtectionConstants.WIDEVINE_UUID, { keyId: KID });

            const result = controller.getSupportedKeySystemMetadataFromContentProtection(
                [contentProtection], null, 'temporary');

            expect(result).toHaveLength(1);
            expect(result[0]).toEqual(expect.objectContaining({
                ks: controller.getKeySystemBySystemString(WIDEVINE),
                keyId: KID,
                protData: null,
                cdmData: null,
                sessionId: null,
                sessionType: 'temporary'
            }));
            expect(new Uint8Array(result[0].initData)).toEqual(createPsshBox(ProtectionConstants.WIDEVINE_UUID));
        });

        it('matches the schemeIdUri case-insensitively', () => {
            const contentProtection = createPsshContentProtection(ProtectionConstants.WIDEVINE_UUID);
            contentProtection.schemeIdUri = contentProtection.schemeIdUri.toUpperCase();

            const result = controller.getSupportedKeySystemMetadataFromContentProtection([contentProtection]);

            expect(result.map((metadata) => metadata.ks.systemString)).toEqual([WIDEVINE]);
        });

        it('ignores ContentProtection elements of unsupported key systems', () => {
            const contentProtection = { schemeIdUri: 'urn:uuid:00000000-0000-0000-0000-000000000000' };

            const result = controller.getSupportedKeySystemMetadataFromContentProtection([contentProtection]);

            expect(result).toEqual([]);
        });

        it('returns the key systems in player priority order when no protection data is given', () => {
            const contentProtections = [
                createPsshContentProtection(ProtectionConstants.WIDEVINE_UUID),
                createPsshContentProtection(ProtectionConstants.PLAYREADY_UUID)
            ];

            const result = controller.getSupportedKeySystemMetadataFromContentProtection(contentProtections);

            expect(result.map((metadata) => metadata.ks.systemString)).toEqual([PLAYREADY, WIDEVINE]);
        });

        it('moves key systems with protection data in front of the others', () => {
            const contentProtections = [
                createPsshContentProtection(ProtectionConstants.PLAYREADY_UUID),
                createPsshContentProtection(ProtectionConstants.WIDEVINE_UUID)
            ];
            const protData = { [WIDEVINE]: { serverURL: 'https://license.example.com/widevine' } };

            const result = controller.getSupportedKeySystemMetadataFromContentProtection(contentProtections, protData);

            expect(result.map((metadata) => metadata.ks.systemString)).toEqual([WIDEVINE, PLAYREADY]);
            expect(result[0].protData).toBe(protData[WIDEVINE]);
            expect(result[1].protData).toBeNull();
        });

        it('reverses the player priority order among key systems that all have protection data', () => {
            const contentProtections = [
                createPsshContentProtection(ProtectionConstants.PLAYREADY_UUID),
                createPsshContentProtection(ProtectionConstants.WIDEVINE_UUID)
            ];
            const protData = { [PLAYREADY]: {}, [WIDEVINE]: {} };

            const result = controller.getSupportedKeySystemMetadataFromContentProtection(contentProtections, protData);

            // Current behaviour, not the intended one (#5253): unshift() puts the last configured key system first,
            // so PlayReady loses its default priority over Widevine as soon as both have protection data
            expect(result.map((metadata) => metadata.ks.systemString)).toEqual([WIDEVINE, PLAYREADY]);
        });

        it('takes sessionId and sessionType from the protection data when it defines them', () => {
            const contentProtection = createPsshContentProtection(ProtectionConstants.WIDEVINE_UUID,
                { sessionId: 'session-from-manifest' });
            const protData = { [WIDEVINE]: { sessionId: 'session-from-app', sessionType: 'persistent-license' } };

            const [metadata] = controller.getSupportedKeySystemMetadataFromContentProtection(
                [contentProtection], protData, 'temporary');

            expect(metadata.sessionId).toBe('session-from-app');
            expect(metadata.sessionType).toBe('persistent-license');
        });

        it('takes the sessionId from the ContentProtection element when the protection data has none', () => {
            const contentProtection = createPsshContentProtection(ProtectionConstants.WIDEVINE_UUID,
                { sessionId: 'session-from-manifest' });
            const protData = { [WIDEVINE]: {} };

            const [metadata] = controller.getSupportedKeySystemMetadataFromContentProtection(
                [contentProtection], protData, 'temporary');

            expect(metadata.sessionId).toBe('session-from-manifest');
            expect(metadata.sessionType).toBe('temporary');
        });

        it('passes the cdmData of the protection data to the key system', () => {
            const playReady = controller.getKeySystemBySystemString(PLAYREADY);
            const cdmData = new ArrayBuffer(4);
            const getCDMData = vi.spyOn(playReady, 'getCDMData').mockReturnValue(cdmData);
            const contentProtection = createPsshContentProtection(ProtectionConstants.PLAYREADY_UUID);
            const protData = { [PLAYREADY]: { cdmData: 'custom-data' } };

            const [metadata] = controller.getSupportedKeySystemMetadataFromContentProtection(
                [contentProtection], protData);

            expect(getCDMData).toHaveBeenCalledWith('custom-data');
            expect(metadata.cdmData).toBe(cdmData);
        });

        it('passes null as cdmData to the key system when there is no protection data', () => {
            const playReady = controller.getKeySystemBySystemString(PLAYREADY);
            const getCDMData = vi.spyOn(playReady, 'getCDMData');

            controller.getSupportedKeySystemMetadataFromContentProtection(
                [createPsshContentProtection(ProtectionConstants.PLAYREADY_UUID)]);

            expect(getCDMData).toHaveBeenCalledWith(null);
        });

        it('builds ClearKey init data from the default_KID of the mp4protection element', () => {
            const contentProtections = [
                { schemeIdUri: MP4_PROTECTION_SCHEME, value: 'cenc', cencDefaultKid: '10000000-1000-1000-1000-100000000001' },
                { schemeIdUri: 'urn:uuid:' + ProtectionConstants.CLEARKEY_UUID }
            ];

            const [metadata] = controller.getSupportedKeySystemMetadataFromContentProtection(contentProtections);

            // base64url of the 16 KID bytes 10 00 00 00 10 00 10 00 10 00 10 00 00 00 00 01, without padding
            expect(JSON.parse(new TextDecoder().decode(metadata.initData))).toEqual({ kids: ['EAAAABAAEAAQABAAAAAAAQ'] });
            expect(metadata.ks.uuid).toBe(ProtectionConstants.CLEARKEY_UUID);
        });

        it('returns the W3C ClearKey key system for a ContentProtection element with the W3C common SystemID', () => {
            const contentProtection = createPsshContentProtection(ProtectionConstants.W3C_CLEARKEY_UUID);

            const [metadata] = controller.getSupportedKeySystemMetadataFromContentProtection([contentProtection]);

            expect(metadata.ks.uuid).toBe(ProtectionConstants.W3C_CLEARKEY_UUID);
            expect(controller.isClearKey(metadata.ks)).toBe(true);
        });
    });

    describe('getSupportedKeySystemMetadataFromSegmentPssh', () => {
        it('returns one entry per supported pssh box in player priority order', () => {
            const widevinePssh = createPsshBox(ProtectionConstants.WIDEVINE_UUID, [0x0a]);
            const playReadyPssh = createPsshBox(ProtectionConstants.PLAYREADY_UUID, [0x0b]);
            const initData = concat(widevinePssh, playReadyPssh).buffer;

            const result = controller.getSupportedKeySystemMetadataFromSegmentPssh(initData, null, 'temporary');

            expect(result.map((metadata) => metadata.ks.systemString)).toEqual([PLAYREADY, WIDEVINE]);
            expect(new Uint8Array(result[0].initData)).toEqual(playReadyPssh);
            expect(new Uint8Array(result[1].initData)).toEqual(widevinePssh);
            expect(result[0]).toEqual(expect.objectContaining({
                protData: null, cdmData: null, sessionId: null, sessionType: 'temporary'
            }));
        });

        it('returns an empty list when no pssh box belongs to a supported key system', () => {
            const initData = createPsshBox('00000000-0000-0000-0000-000000000000').buffer;

            expect(controller.getSupportedKeySystemMetadataFromSegmentPssh(initData)).toEqual([]);
        });

        it('returns an empty list when there is no init data', () => {
            expect(controller.getSupportedKeySystemMetadataFromSegmentPssh(null)).toEqual([]);
        });

        it('takes protData, cdmData, sessionId and sessionType from the protection data of the key system', () => {
            const widevine = controller.getKeySystemBySystemString(WIDEVINE);
            const cdmData = new ArrayBuffer(2);
            const getCDMData = vi.spyOn(widevine, 'getCDMData').mockReturnValue(cdmData);
            const widevineProtData = { cdmData: 'custom', sessionId: 'session-1', sessionType: 'persistent-license' };
            const initData = createPsshBox(ProtectionConstants.WIDEVINE_UUID).buffer;

            const [metadata] = controller.getSupportedKeySystemMetadataFromSegmentPssh(
                initData, { [WIDEVINE]: widevineProtData }, 'temporary');

            expect(getCDMData).toHaveBeenCalledWith('custom');
            expect(metadata).toEqual(expect.objectContaining({
                protData: widevineProtData,
                cdmData,
                sessionId: 'session-1',
                sessionType: 'persistent-license'
            }));
        });

        it('passes null as cdmData to the key system when the key system has no protection data', () => {
            const widevine = controller.getKeySystemBySystemString(WIDEVINE);
            const getCDMData = vi.spyOn(widevine, 'getCDMData');
            const initData = createPsshBox(ProtectionConstants.WIDEVINE_UUID).buffer;

            const [metadata] = controller.getSupportedKeySystemMetadataFromSegmentPssh(
                initData, { [PLAYREADY]: { cdmData: 'other' } });

            expect(getCDMData).toHaveBeenCalledWith(null);
            expect(metadata.protData).toBeNull();
        });
    });

    describe('getSupportedKeySystemMetadataForSinf', () => {
        it('returns FairPlay metadata with the KID from a Safari sinf JSON', () => {
            const initData = toSafariInitData(createSinf({ constantIv: new Array(16).fill(0x07) }));

            const result = controller.getSupportedKeySystemMetadataForSinf(initData, null, 'temporary');

            expect(result).toEqual([{
                ks: controller.getKeySystemBySystemString(FAIRPLAY),
                keyId: KID,
                initData,
                protData: null,
                cdmData: null,
                sessionType: 'temporary'
            }]);
        });

        it('reads the KID from raw binary sinf init data', () => {
            const initData = createSinf({ constantIv: new Array(16).fill(0x07) }).buffer;

            const [metadata] = controller.getSupportedKeySystemMetadataForSinf(initData);

            expect(metadata.keyId).toBe(KID);
        });

        it('reads the KID when one byte follows it', () => {
            // A tenc box with an 8 byte per-sample IV ends with the KID, the extra byte moves the KID off the end
            const initData = concat(createSinf({ perSampleIvSize: 8 }), [0x00]).buffer;

            const [metadata] = controller.getSupportedKeySystemMetadataForSinf(initData);

            expect(metadata.keyId).toBe(KID);
        });

        it('returns no KID when the KID ends exactly at the end of the sinf data', () => {
            // A tenc box without constant IV ends with the KID; sinf > schi > tenc puts it at the end of the data
            const initData = createSinf({ perSampleIvSize: 8 }).buffer;

            const [metadata] = controller.getSupportedKeySystemMetadataForSinf(initData);

            // Current behaviour, not the intended one (#5254): the search loop stops at length - 28 exclusive,
            // so a 'tenc' whose KID ends at the last byte is never found (off by one)
            expect(metadata.keyId).toBeNull();
        });

        [
            { name: 'there is no init data', initData: null },
            { name: 'the init data is shorter than 12 bytes', initData: new Uint8Array(11).buffer },
            { name: 'the JSON has no sinf entry', initData: textToBuffer('{"other": ["AAAA"]}') },
            { name: 'the JSON has an empty sinf list', initData: textToBuffer('{"sinf": [], "pad": 1}') },
            { name: 'the decoded sinf is shorter than 12 bytes', initData: textToBuffer('{"sinf": ["AAAA"]}') },
            { name: 'the binary data contains no tenc box', initData: new Uint8Array(64).fill(0x01).buffer }
        ].forEach(({ name, initData }) => {
            it(`returns a null keyId when ${name}`, () => {
                const [metadata] = controller.getSupportedKeySystemMetadataForSinf(initData);

                expect(metadata.keyId).toBeNull();
                expect(metadata.initData).toBe(initData);
            });
        });

        it('takes the FairPlay protection data and passes its cdmData to the key system', () => {
            const fairPlay = controller.getKeySystemBySystemString(FAIRPLAY);
            const cdmData = new ArrayBuffer(1);
            const getCDMData = vi.spyOn(fairPlay, 'getCDMData').mockReturnValue(cdmData);
            const fairPlayProtData = { cdmData: 'custom' };

            const [metadata] = controller.getSupportedKeySystemMetadataForSinf(
                new ArrayBuffer(0), { [WIDEVINE]: {}, [FAIRPLAY]: fairPlayProtData });

            expect(getCDMData).toHaveBeenCalledWith('custom');
            expect(metadata.protData).toBe(fairPlayProtData);
            expect(metadata.cdmData).toBe(cdmData);
        });

        it('sets protData to null when the application has no FairPlay protection data', () => {
            const fairPlay = controller.getKeySystemBySystemString(FAIRPLAY);
            const getCDMData = vi.spyOn(fairPlay, 'getCDMData');

            const [metadata] = controller.getSupportedKeySystemMetadataForSinf(new ArrayBuffer(0), { [WIDEVINE]: {} });

            expect(metadata.protData).toBeNull();
            expect(getCDMData).toHaveBeenCalledWith(null);
        });

        it('ignores sessionType and sessionId of the FairPlay protection data', () => {
            const fairPlayProtData = { sessionType: 'persistent-license', sessionId: 'session-1' };

            const [metadata] = controller.getSupportedKeySystemMetadataForSinf(
                new ArrayBuffer(0), { [FAIRPLAY]: fairPlayProtData }, 'temporary');

            // Current behaviour, not the intended one (#5254): the content protection and pssh paths apply
            // protData.sessionType and protData.sessionId, the sinf path does not
            expect(metadata.sessionType).toBe('temporary');
            expect(metadata).not.toHaveProperty('sessionId');
        });

        it('returns an empty list when FairPlay is not among the key systems', () => {
            controller.setKeySystems(controller.getKeySystems().filter((ks) => ks.systemString !== FAIRPLAY));

            expect(controller.getSupportedKeySystemMetadataForSinf(new ArrayBuffer(0))).toEqual([]);
        });
    });

    describe('getLicenseServerModelInstance', () => {
        [
            ProtectionConstants.MEDIA_KEY_MESSAGE_TYPES.LICENSE_RELEASE,
            ProtectionConstants.MEDIA_KEY_MESSAGE_TYPES.INDIVIDUALIZATION_REQUEST
        ].forEach((messageType) => {
            it(`returns null for ${messageType} messages, even with DRMToday protection data`, () => {
                const keySystem = controller.getKeySystemBySystemString(WIDEVINE);

                expect(controller.getLicenseServerModelInstance(keySystem, { drmtoday: true }, messageType)).toBeNull();
            });
        });

        [
            { systemString: WIDEVINE, server: Widevine },
            { systemString: FAIRPLAY, server: FairPlay },
            { systemString: PLAYREADY, server: PlayReady },
            { systemString: CLEARKEY, server: ClearKey }
        ].forEach(({ systemString, server }) => {
            it(`returns the ${systemString} license server for a license request`, () => {
                const keySystem = controller.getKeySystemBySystemString(systemString);

                const result = controller.getLicenseServerModelInstance(
                    keySystem, {}, ProtectionConstants.MEDIA_KEY_MESSAGE_TYPES.LICENSE_REQUEST);

                expect(result).toBe(server(context).getInstance());
            });
        });

        it('returns the ClearKey license server for the W3C ClearKey key system', () => {
            const keySystem = getKeySystemByUuid(ProtectionConstants.W3C_CLEARKEY_UUID);

            expect(controller.getLicenseServerModelInstance(keySystem, null)).toBe(ClearKey(context).getInstance());
        });

        it('returns the DRMToday license server when the protection data has a drmtoday property', () => {
            const keySystem = controller.getKeySystemBySystemString(WIDEVINE);

            const result = controller.getLicenseServerModelInstance(keySystem, { drmtoday: false }, 'license-renewal');

            expect(result).toBe(DRMToday(context).getInstance());
        });

        it('returns null for an unknown key system', () => {
            expect(controller.getLicenseServerModelInstance({ systemString: 'com.example.drm' }, null)).toBeNull();
        });
    });

    describe('processClearKeyLicenseRequest', () => {
        const kid = 'a2lkLTE';
        const message = textToBuffer(JSON.stringify({ kids: [kid] }));

        it('returns the keys from the protection data', () => {
            const keySystem = controller.getKeySystemBySystemString(CLEARKEY);

            const keySet = controller.processClearKeyLicenseRequest(keySystem, { clearkeys: { [kid]: 'key-1' } }, message);

            expect(keySet.keyPairs).toEqual([expect.objectContaining({ keyID: kid, key: 'key-1' })]);
        });

        it('uses the configured logger in the W3C ClearKey key system', () => {
            const keySystem = getKeySystemByUuid(ProtectionConstants.W3C_CLEARKEY_UUID);

            const keySet = controller.processClearKeyLicenseRequest(keySystem, { clearkeys: { [kid]: 'key-1' } }, message);

            expect(keySet.keyPairs).toHaveLength(1);
            expect(logger.warn).toHaveBeenCalledOnce();
        });

        it('returns null and logs an error when the key system throws', () => {
            const keySystem = controller.getKeySystemBySystemString(CLEARKEY);

            const keySet = controller.processClearKeyLicenseRequest(keySystem, { clearkeys: {} }, message);

            expect(keySet).toBeNull();
            expect(logger.error).toHaveBeenCalledWith('Failed to retrieve clearkeys from ProtectionData');
        });

        it('returns null without an error when there is no protection data', () => {
            const keySystem = controller.getKeySystemBySystemString(CLEARKEY);

            expect(controller.processClearKeyLicenseRequest(keySystem, null, message)).toBeNull();
            expect(logger.error).not.toHaveBeenCalled();
        });
    });

    describe('setProtectionData', () => {
        function createKeySystemsWithInit() {
            return [
                { systemString: 'com.example.a', init: vi.fn() },
                { systemString: 'com.example.b', init: vi.fn() },
                { systemString: 'com.example.c' }
            ];
        }

        it('passes each key system with an init function its own protection data or null', () => {
            const keySystems = createKeySystemsWithInit();
            controller.setKeySystems(keySystems);
            const protDataA = { serverURL: 'https://license.example.com/a' };

            controller.setProtectionData({ 'com.example.a': protDataA });

            expect(keySystems[0].init).toHaveBeenCalledWith(protDataA);
            expect(keySystems[1].init).toHaveBeenCalledWith(null);
        });

        it('passes null to every key system when there is no protection data', () => {
            const keySystems = createKeySystemsWithInit();
            controller.setKeySystems(keySystems);

            controller.setProtectionData(null);

            expect(keySystems[0].init).toHaveBeenCalledWith(null);
            expect(keySystems[1].init).toHaveBeenCalledWith(null);
        });

        it('does not call init that a key system only inherits', () => {
            const init = vi.fn();
            controller.setKeySystems([Object.create({ init })]);

            controller.setProtectionData({});

            expect(init).not.toHaveBeenCalled();
        });
    });
});
