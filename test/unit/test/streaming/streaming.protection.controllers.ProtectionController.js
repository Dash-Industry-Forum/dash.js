import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import ProtectionController from '../../../../src/streaming/protection/controllers/ProtectionController.js';
import ProtectionKeyController from '../../../../src/streaming/protection/controllers/ProtectionKeyController.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import ProtectionErrors from '../../../../src/streaming/protection/errors/ProtectionErrors.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import CommonEncryption from '../../../../src/streaming/protection/CommonEncryption.js';
import KeySystemAccess from '../../../../src/streaming/protection/vo/KeySystemAccess.js';
import KeyMessage from '../../../../src/streaming/protection/vo/KeyMessage.js';
import KeyPair from '../../../../src/streaming/protection/vo/KeyPair.js';
import NeedKey from '../../../../src/streaming/protection/vo/NeedKey.js';
import MediaCapability from '../../../../src/streaming/protection/vo/MediaCapability.js';
import KeySystemConfiguration from '../../../../src/streaming/protection/vo/KeySystemConfiguration.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import Utils from '../../../../src/core/Utils.js';
import CmcdController from '../../../../src/streaming/controllers/CmcdController.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import BASE64 from '../../../../externals/base64.js';
import ProtectionModelMock from '../../mocks/ProtectionModelMock.js';

const WIDEVINE = ProtectionConstants.WIDEVINE_KEYSTEM_STRING;
const PLAYREADY = ProtectionConstants.PLAYREADY_KEYSTEM_STRING;
const FAIRPLAY = ProtectionConstants.FAIRPLAY_KEYSTEM_STRING;
const CLEARKEY = ProtectionConstants.CLEARKEY_KEYSTEM_STRING;
const WIDEVINE_SCHEME = 'urn:uuid:' + ProtectionConstants.WIDEVINE_UUID;
const PLAYREADY_SCHEME = 'urn:uuid:' + ProtectionConstants.PLAYREADY_UUID;
const FAIRPLAY_SCHEME = 'urn:uuid:' + ProtectionConstants.FAIRPLAY_UUID;
const CLEARKEY_SCHEME = 'urn:uuid:' + ProtectionConstants.CLEARKEY_UUID;
const W3C_CLEARKEY_SCHEME = 'urn:uuid:' + ProtectionConstants.W3C_CLEARKEY_UUID;

const KEY_ID = '01234567-89ab-cdef-fedc-ba9876543210';
const OTHER_KEY_ID = '11111111-2222-3333-4444-555555555555';
const VIDEO_CODEC = 'video/mp4;codecs="avc1.4d401f"';
const AUDIO_CODEC = 'audio/mp4;codecs="mp4a.40.2"';
const LICENSE_URL = 'https://license.example.com/license';
const CERT_URL = 'https://cert.example.com/cert.bin';
const OTHER_CERT_URL = 'https://cert-backup.example.com/cert.bin';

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
function createPsshBox(systemId, data) {
    const payload = new Uint8Array(4 + 16 + 4 + data.length);
    payload.set(uuidToBytes(systemId), 4);
    new DataView(payload.buffer).setUint32(20, data.length);
    payload.set(data, 24);
    return createBox('pssh', payload);
}

// sinf > frma + schi > tenc, as FairPlay content signals it in the 'encrypted' event. The tenc box has a constant IV
// (size 16) after the KID: no per-sample IV, as in cbcs content.
function createSinf() {
    const constantIv = new Array(16).fill(0x07);
    const tenc = createBox('tenc', [0x01, 0, 0, 0, 0, 0x19, 0x01, 0x00, ...uuidToBytes(KEY_ID), 16, ...constantIv]);
    const frma = createBox('frma', [0x61, 0x76, 0x63, 0x31]);
    return createBox('sinf', concat(frma, createBox('schi', tenc)));
}

function toBase64(bytes) {
    return btoa(String.fromCharCode(...bytes));
}

function bytesOf(buffer) {
    return new Uint8Array(buffer.buffer || buffer);
}

// Two Widevine pssh boxes that differ only in their data, so they count as different init data
const WIDEVINE_PSSH = createPsshBox(ProtectionConstants.WIDEVINE_UUID, [0x01, 0x02, 0x03]);
const OTHER_WIDEVINE_PSSH = createPsshBox(ProtectionConstants.WIDEVINE_UUID, [0x04, 0x05, 0x06]);
const PLAYREADY_PSSH = createPsshBox(ProtectionConstants.PLAYREADY_UUID, [0x07, 0x08]);
// A pssh box of a DRM system dash.js does not support
const UNKNOWN_PSSH = createPsshBox('00000000-1111-2222-3333-444444444444', [0x09]);
const LICENSE_CHALLENGE = new Uint8Array([0x08, 0x04, 0x12, 0x10]).buffer;

let xhrs;

// Records every request the controller sends. respond(), fail(), expire() and abort() call the handlers the
// controller set, like a real XMLHttpRequest does.
class FakeXhr {
    constructor() {
        this.requestHeaders = {};
        this.timeout = 0;
        this.withCredentials = false;
        this.readyState = 0;
        this.status = 0;
        this.statusText = '';
        this.response = null;
        this.responseURL = '';
        this.responseHeaders = '';
        this.abort = vi.fn(() => {
            this.readyState = 4;
            this.status = 0;
            if (this.onabort) {
                this.onabort();
            }
        });
        xhrs.push(this);
    }

    open(method, url, async) {
        this.method = method;
        this.url = url;
        this.async = async;
        this.readyState = 1;
    }

    setRequestHeader(name, value) {
        this.requestHeaders[name] = value;
    }

    send(body) {
        this.body = body;
    }

    getAllResponseHeaders() {
        return this.responseHeaders;
    }

    respond(status, response = null, { statusText = '', headers = '' } = {}) {
        this.status = status;
        this.statusText = statusText;
        this.response = response;
        this.responseHeaders = headers;
        this.responseURL = this.url;
        this.readyState = 4;
        this.onload();
    }

    fail() {
        this.readyState = 4;
        this.onerror();
    }

    expire() {
        this.readyState = 4;
        this.ontimeout();
    }
}

function createSessionToken({ keyId = KEY_ID, initData = WIDEVINE_PSSH.buffer, normalizedKeyId } = {}) {
    return {
        keyId,
        initData,
        normalizedKeyId,
        hasTriggeredKeyStatusMapUpdate: false,
        getKeyId() {
            return this.keyId;
        },
        getSessionId() {
            return 'session-id-1';
        }
    };
}

// Fake protection model: keeps the created sessions like the EME protection models do, without EME
function createProtectionModel() {
    const sessionTokens = [];
    return {
        // Grants access to the first requested key system, like a CDM that supports all of them
        requestKeySystemAccess: vi.fn((configurations) => Promise.resolve({
            data: new KeySystemAccess(configurations[0].ks, configurations[0].configs[0])
        })),
        selectKeySystem: vi.fn((keySystemAccess) => Promise.resolve(keySystemAccess.keySystem)),
        setServerCertificate: vi.fn(() => Promise.resolve()),
        setMediaElement: vi.fn(),
        createKeySession: vi.fn((keySystemMetadata) => {
            sessionTokens.push(createSessionToken(keySystemMetadata));
        }),
        loadKeySession: vi.fn(),
        removeKeySession: vi.fn(),
        closeKeySession: vi.fn((sessionToken) => {
            sessionTokens.splice(sessionTokens.indexOf(sessionToken), 1);
        }),
        updateKeySession: vi.fn(),
        getSessionTokens: vi.fn(() => sessionTokens),
        getAllInitData: vi.fn(() => sessionTokens.map((sessionToken) => sessionToken.initData)),
        stop: vi.fn(),
        reset: vi.fn()
    };
}

function createContentProtection(schemeIdUri, pssh, extra = {}) {
    const contentProtection = { schemeIdUri, keyId: KEY_ID, ...extra };
    if (pssh) {
        contentProtection.pssh = { __text: toBase64(pssh) };
    }
    return contentProtection;
}

function createMediaInfo({ type = 'video', codec = VIDEO_CODEC, contentProtection } = {}) {
    return {
        type,
        codec,
        contentProtection: contentProtection || [createContentProtection(WIDEVINE_SCHEME, WIDEVINE_PSSH)]
    };
}

// Lets all pending promise callbacks of the controller run. Works with real and with fake timers.
async function flushPromises() {
    for (let i = 0; i < 100; i++) {
        await Promise.resolve();
    }
}

describe('ProtectionController', () => {
    let context;
    let eventBus;
    let logger;
    let debug;
    let settings;
    let protectionKeyController;
    let protectionModel;
    let cmcdController;
    let customParametersModel;
    let protectionController;

    function createUnderTest(overrides = {}) {
        return ProtectionController(context).create({
            BASE64,
            cmcdController,
            constants: Constants,
            customParametersModel,
            debug,
            eventBus,
            events: ProtectionEvents,
            protectionKeyController,
            protectionModel,
            settings,
            ...overrides
        });
    }

    function listen(eventName) {
        const handler = vi.fn();
        eventBus.on(eventName, handler);
        return handler;
    }

    function getKeySystem(systemString) {
        return protectionKeyController.getKeySystemBySystemString(systemString);
    }

    async function selectKeySystem(mediaInfos = [createMediaInfo()]) {
        mediaInfos.forEach((mediaInfo) => protectionController.initializeForMedia(mediaInfo));
        protectionController.handleKeySystemFromManifest();
        await flushPromises();
    }

    async function sendKeyMessage(keyMessage) {
        eventBus.trigger(ProtectionEvents.INTERNAL_KEY_MESSAGE, { data: keyMessage });
        await flushPromises();
    }

    function triggerNeedKey(initData, initDataType = ProtectionConstants.INITIALIZATION_DATA_TYPE_CENC) {
        eventBus.trigger(ProtectionEvents.NEED_KEY, { key: new NeedKey(initData, initDataType) });
    }

    // Replaces the controller of the beforeEach, which is reset first so it no longer reacts to events
    function recreateUnderTest() {
        protectionController.reset();
        protectionModel = createProtectionModel();
        protectionController = createUnderTest();
    }

    function setRetries(type, attempts, interval) {
        settings.update({
            streaming: {
                retryAttempts: { [type]: attempts },
                retryIntervals: { [type]: interval }
            }
        });
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() };
        debug = { getLogger: () => logger };
        settings = Settings(context).getInstance();
        protectionKeyController = ProtectionKeyController(context).getInstance();
        protectionKeyController.setConfig({ debug, BASE64, settings });
        protectionKeyController.initialize();
        protectionModel = createProtectionModel();
        cmcdController = { applyCmcdToRequest: vi.fn(() => false) };
        customParametersModel = CustomParametersModel(context).getInstance();
        xhrs = [];
        vi.stubGlobal('XMLHttpRequest', FakeXhr);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    describe('without protectionKeyController in the config', () => {
        beforeEach(() => {
            protectionController = ProtectionController(context).create({
                debug,
                events: ProtectionEvents,
                eventBus
            });
        });

        it('throws from initializeForMedia when no mediaInfo is given', () => {
            expect(() => protectionController.initializeForMedia()).toThrow('mediaInfo can not be null or undefined');
        });

        [
            { method: 'initializeForMedia', args: [{}] },
            { method: 'getSupportedKeySystemMetadataFromContentProtection', args: [] },
            { method: 'loadKeySession', args: [] },
            { method: 'removeKeySession', args: [] },
            { method: 'closeKeySession', args: [] },
            { method: 'setServerCertificate', args: [] },
            { method: 'setMediaElement', args: [] },
            { method: 'reset', args: [] }
        ].forEach(({ method, args }) => {
            it(`throws from ${method} because the config is incomplete`, () => {
                expect(() => protectionController[method](...args)).toThrow('Missing config parameter(s)');
            });
        });

        it('returns an empty array from getKeySystems', () => {
            expect(protectionController.getKeySystems()).toEqual([]);
        });

        it('ignores setKeySystems', () => {
            expect(() => protectionController.setKeySystems([])).not.toThrow();
            expect(protectionController.getKeySystems()).toEqual([]);
        });
    });

    describe('with a stubbed ProtectionKeyController and the ProtectionModelMock', () => {
        beforeEach(() => {
            protectionKeyController = {
                getSupportedKeySystemMetadataFromContentProtection: vi.fn(() => [{}]),
                getLicenseServerModelInstance: vi.fn(() => ({})),
                setProtectionData: vi.fn()
            };
            protectionModel = new ProtectionModelMock({ events: ProtectionEvents, eventBus });
            protectionController = createUnderTest();
        });

        describe('setServerCertificate', () => {
            it('passes the certificate to the protection model, which reports the result', () => {
                const certificate = new ArrayBuffer(8);
                const onCertificateUpdated = listen(ProtectionEvents.SERVER_CERTIFICATE_UPDATED);
                vi.spyOn(protectionModel, 'setServerCertificate');

                protectionController.setServerCertificate(certificate);

                expect(protectionModel.setServerCertificate).toHaveBeenCalledWith(certificate);
                expect(onCertificateUpdated).toHaveBeenCalledWith(expect.objectContaining({
                    error: expect.objectContaining({
                        code: ProtectionErrors.SERVER_CERTIFICATE_UPDATED_ERROR_CODE,
                        message: ProtectionErrors.SERVER_CERTIFICATE_UPDATED_ERROR_MESSAGE
                    })
                }));
            });
        });

        describe('setProtectionData', () => {
            it('normalizes and dedupes string-form certUrls', () => {
                const protectionData = {
                    'com.apple.fps': {
                        certUrls: [
                            'https://example.com/cert.cer',
                            'https://example.com/cert.cer',
                            { url: 'https://example.com/other.cer', certType: 'primary' }
                        ]
                    }
                };

                protectionController.setProtectionData(protectionData);

                const protData = protectionController.getProtectionData();
                expect(protData['com.apple.fps'].certUrls).toEqual([
                    { url: 'https://example.com/cert.cer', certType: null },
                    { url: 'https://example.com/other.cer', certType: 'primary' }
                ]);
                expect(protectionKeyController.setProtectionData).toHaveBeenCalledWith(protData);
            });

            it('returns undefined from getProtectionData before protection data is set', () => {
                expect(protectionController.getProtectionData()).toBeUndefined();
            });
        });

        describe('on a key message', () => {
            it('dispatches LICENSE_REQUEST_COMPLETE with a no-challenge error when the message is empty', () => {
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                protectionController.initializeForMedia({ type: 'VIDEO' });

                eventBus.trigger(ProtectionEvents.INTERNAL_KEY_MESSAGE, { data: {} });

                expect(onLicenseRequestComplete).toHaveBeenCalledOnce();
                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    error: expect.objectContaining({
                        code: ProtectionErrors.MEDIA_KEY_MESSAGE_NO_CHALLENGE_ERROR_CODE,
                        message: ProtectionErrors.MEDIA_KEY_MESSAGE_NO_CHALLENGE_ERROR_MESSAGE
                    })
                }));
            });
        });

        describe('getSupportedKeySystemMetadataFromContentProtection', () => {
            it('returns the key system metadata of the ProtectionKeyController', () => {
                const contentProtection = [{ schemeIdUri: 'urn:mpeg:dash:mp4protection:2011' }];

                const keySystemsMetadata = protectionController
                    .getSupportedKeySystemMetadataFromContentProtection(contentProtection);

                expect(keySystemsMetadata).toEqual([{}]);
                expect(protectionKeyController.getSupportedKeySystemMetadataFromContentProtection)
                    .toHaveBeenCalledWith(contentProtection, undefined, 'temporary');
            });

            it('passes the session type set by setSessionType and the protection data', () => {
                const contentProtection = [{ schemeIdUri: WIDEVINE_SCHEME }];
                const protectionData = { [WIDEVINE]: { serverURL: LICENSE_URL } };
                protectionController.setProtectionData(protectionData);

                protectionController.setSessionType('persistent-license');
                protectionController.getSupportedKeySystemMetadataFromContentProtection(contentProtection);

                expect(protectionKeyController.getSupportedKeySystemMetadataFromContentProtection)
                    .toHaveBeenCalledWith(contentProtection, protectionData, 'persistent-license');
            });
        });

        describe('createKeySession', () => {
            it('dispatches KEY_SESSION_CREATED with an error when no key system metadata is given', () => {
                const onKeySessionCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);

                protectionController.createKeySession();

                expect(onKeySessionCreated).toHaveBeenCalledWith(expect.objectContaining({
                    data: null,
                    error: expect.objectContaining({ code: ProtectionErrors.KEY_SESSION_CREATED_ERROR_CODE })
                }));
            });

            describe('with a limit of open sessions', () => {
                function createKeySessions(count) {
                    for (let i = 1; i <= count; i++) {
                        protectionController.createKeySession({
                            initData: new ArrayBuffer(8 * i),
                            keyId: `session-${i}`,
                            sessionType: 'temporary'
                        });
                    }
                }

                beforeEach(() => {
                    // Use the initData as PSSH of the selected key system
                    vi.spyOn(CommonEncryption, 'getPSSHForKeySystem')
                        .mockImplementation((keySystem, initData) => initData);
                });

                [
                    {
                        title: 'closes the oldest session when the maximum number of open sessions is reached ' +
                            'and keepProtectionMediaKeys is enabled',
                        protectionSettings: {
                            keepProtectionMediaKeys: true,
                            keepProtectionMediaKeysMaximumOpenSessions: 2
                        },
                        expectedKeyIds: ['session-2', 'session-3']
                    },
                    {
                        title: 'keeps all sessions open when keepProtectionMediaKeys is disabled',
                        protectionSettings: {
                            keepProtectionMediaKeys: false,
                            keepProtectionMediaKeysMaximumOpenSessions: 2
                        },
                        expectedKeyIds: ['session-1', 'session-2', 'session-3']
                    },
                    {
                        title: 'keeps all sessions open when keepProtectionMediaKeys is enabled without a maximum',
                        protectionSettings: { keepProtectionMediaKeys: true },
                        expectedKeyIds: ['session-1', 'session-2', 'session-3']
                    }
                ].forEach(({ title, protectionSettings, expectedKeyIds }) => {
                    it(title, () => {
                        settings.update({ streaming: { protection: protectionSettings } });

                        createKeySessions(3);

                        expect(protectionModel.getSessionTokens().map(session => session.keyId))
                            .toEqual(expectedKeyIds);
                    });
                });

                it('warns that the maximum is ignored when keepProtectionMediaKeys is disabled', () => {
                    settings.update({
                        streaming: {
                            protection: {
                                keepProtectionMediaKeys: false,
                                keepProtectionMediaKeysMaximumOpenSessions: 2
                            }
                        }
                    });

                    createKeySessions(1);

                    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('will be ignored'));
                });

                it('keeps all sessions open when no settings are configured', () => {
                    protectionController = createUnderTest({ settings: undefined });

                    createKeySessions(3);

                    expect(protectionModel.getSessionTokens()).toHaveLength(3);
                });
            });
        });

        describe('hasLicenseBeenApplied', () => {
            it('returns false when no license has been applied', () => {
                expect(protectionController.hasLicenseBeenApplied()).toBe(false);
            });

            it('returns true once a license has been applied to a key session', () => {
                eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);

                expect(protectionController.hasLicenseBeenApplied()).toBe(true);
            });

            it('keeps the state when playback is stopped', () => {
                eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);

                protectionController.stop();

                expect(protectionController.hasLicenseBeenApplied()).toBe(true);
            });

            it('clears the state on reset', () => {
                eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);
                expect(protectionController.hasLicenseBeenApplied()).toBe(true);

                protectionController.reset();

                expect(protectionController.hasLicenseBeenApplied()).toBe(false);
            });

            it('ignores a license that is applied after reset', () => {
                protectionController.reset();

                eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);

                expect(protectionController.hasLicenseBeenApplied()).toBe(false);
            });
        });
    });

    describe('with the ProtectionKeyController and a fake protection model', () => {
        beforeEach(() => {
            protectionController = createUnderTest();
        });

        describe('handleKeySystemFromManifest', () => {
            it('does not request key system access when no media has been initialized', async () => {
                protectionController.handleKeySystemFromManifest();
                await flushPromises();

                expect(protectionModel.requestKeySystemAccess).not.toHaveBeenCalled();
            });

            it('does not request key system access when no content protection matches a supported key system', async () => {
                const contentProtection = [{ schemeIdUri: 'urn:uuid:00000000-1111-2222-3333-444444444444' }];

                await selectKeySystem([createMediaInfo({ contentProtection })]);

                expect(protectionModel.requestKeySystemAccess).not.toHaveBeenCalled();
            });

            it('does not request key system access after clearMediaInfoArray', async () => {
                protectionController.initializeForMedia(createMediaInfo());

                protectionController.clearMediaInfoArray();
                protectionController.handleKeySystemFromManifest();
                await flushPromises();

                expect(protectionModel.requestKeySystemAccess).not.toHaveBeenCalled();
            });

            it('requests access with the audio and video capabilities of all initialized media', async () => {
                protectionController.setRobustnessLevel('SW_SECURE_CRYPTO');
                const mediaInfos = [
                    createMediaInfo({ type: Constants.VIDEO, codec: VIDEO_CODEC }),
                    createMediaInfo({ type: Constants.AUDIO, codec: AUDIO_CODEC }),
                    // Text tracks are not decrypted by the CDM: no capability
                    createMediaInfo({ type: Constants.TEXT, codec: 'application/mp4;codecs="stpp"' })
                ];

                await selectKeySystem(mediaInfos);

                expect(protectionModel.requestKeySystemAccess).toHaveBeenCalledOnce();
                const [configurations] = protectionModel.requestKeySystemAccess.mock.calls[0];
                expect(configurations).toHaveLength(1);
                expect(configurations[0].ks).toBe(getKeySystem(WIDEVINE));
                expect(configurations[0].protData).toBeNull();
                expect(configurations[0].configs).toEqual([new KeySystemConfiguration(
                    [new MediaCapability(AUDIO_CODEC, 'SW_SECURE_CRYPTO')],
                    [new MediaCapability(VIDEO_CODEC, 'SW_SECURE_CRYPTO')],
                    'optional',
                    'optional',
                    ['temporary'],
                    ['cenc']
                )]);
            });

            [
                {
                    title: 'takes init data types, robustness, distinctive identifier and persistent state from the ' +
                        'protection data',
                    protData: {
                        initDataTypes: ['keyids'],
                        audioRobustness: 'SW_SECURE_CRYPTO',
                        videoRobustness: 'HW_SECURE_ALL',
                        distinctiveIdentifier: 'required',
                        persistentState: 'not-allowed'
                    },
                    expected: {
                        initDataTypes: ['keyids'],
                        audioRobustness: 'SW_SECURE_CRYPTO',
                        videoRobustness: 'HW_SECURE_ALL',
                        distinctiveIdentifier: 'required',
                        persistentState: 'not-allowed',
                        sessionTypes: ['temporary']
                    }
                },
                {
                    title: 'requires a persistent state for the persistent-license session type of the protection data',
                    protData: { sessionType: 'persistent-license' },
                    expected: {
                        initDataTypes: ['cenc'],
                        audioRobustness: 'SW_SECURE_DECODE',
                        videoRobustness: 'SW_SECURE_DECODE',
                        distinctiveIdentifier: 'optional',
                        persistentState: 'required',
                        sessionTypes: ['persistent-license']
                    }
                },
                {
                    title: 'uses the robustness level for empty robustness and init data types in the protection data',
                    protData: { initDataTypes: [], audioRobustness: '', videoRobustness: '' },
                    expected: {
                        initDataTypes: ['cenc'],
                        audioRobustness: 'SW_SECURE_DECODE',
                        videoRobustness: 'SW_SECURE_DECODE',
                        distinctiveIdentifier: 'optional',
                        persistentState: 'optional',
                        sessionTypes: ['temporary']
                    }
                }
            ].forEach(({ title, protData, expected }) => {
                it(title, async () => {
                    protectionController.setRobustnessLevel('SW_SECURE_DECODE');
                    protectionController.setProtectionData({ [WIDEVINE]: protData });
                    const mediaInfos = [
                        createMediaInfo({ type: Constants.VIDEO, codec: VIDEO_CODEC }),
                        createMediaInfo({ type: Constants.AUDIO, codec: AUDIO_CODEC })
                    ];

                    await selectKeySystem(mediaInfos);

                    const [configurations] = protectionModel.requestKeySystemAccess.mock.calls[0];
                    expect(configurations[0].protData).toBe(protData);
                    expect(configurations[0].configs[0]).toEqual(new KeySystemConfiguration(
                        [new MediaCapability(AUDIO_CODEC, expected.audioRobustness)],
                        [new MediaCapability(VIDEO_CODEC, expected.videoRobustness)],
                        expected.distinctiveIdentifier,
                        expected.persistentState,
                        expected.sessionTypes,
                        expected.initDataTypes
                    ));
                });
            });

            it('requires a persistent state when the session type is persistent-license', async () => {
                protectionController.setSessionType('persistent-license');

                await selectKeySystem();

                const [configurations] = protectionModel.requestKeySystemAccess.mock.calls[0];
                expect(configurations[0].configs[0].persistentState).toBe('required');
                expect(configurations[0].configs[0].sessionTypes).toEqual(['persistent-license']);
            });

            it('requests the sinf init data type and cbcs encryption for FairPlay', async () => {
                const contentProtection = [createContentProtection(FAIRPLAY_SCHEME)];

                await selectKeySystem([createMediaInfo({ contentProtection })]);

                const [configurations] = protectionModel.requestKeySystemAccess.mock.calls[0];
                expect(configurations[0].ks).toBe(getKeySystem(FAIRPLAY));
                expect(configurations[0].configs[0].initDataTypes).toEqual(['sinf']);
                expect(configurations[0].configs[0].videoCapabilities).toEqual([
                    new MediaCapability(VIDEO_CODEC, '', ProtectionConstants.ENCRYPTION_SCHEME_CBCS)
                ]);
            });

            it('requests the key systems in the order of the ProtectionKeyController without priorities', async () => {
                const contentProtection = [
                    createContentProtection(WIDEVINE_SCHEME, WIDEVINE_PSSH),
                    createContentProtection(PLAYREADY_SCHEME, PLAYREADY_PSSH)
                ];

                await selectKeySystem([createMediaInfo({ contentProtection })]);

                const [configurations] = protectionModel.requestKeySystemAccess.mock.calls[0];
                expect(configurations.map(({ ks }) => ks.systemString)).toEqual([PLAYREADY, WIDEVINE]);
            });

            [
                { priorities: { [PLAYREADY]: 0, [WIDEVINE]: 1 }, expectedOrder: [PLAYREADY, WIDEVINE] },
                { priorities: { [PLAYREADY]: 1, [WIDEVINE]: 0 }, expectedOrder: [WIDEVINE, PLAYREADY] },
                // A key system without priority comes after the ones with priority
                { priorities: { [WIDEVINE]: 0 }, expectedOrder: [WIDEVINE, PLAYREADY] },
                { priorities: { [PLAYREADY]: 0 }, expectedOrder: [PLAYREADY, WIDEVINE] }
            ].forEach(({ priorities, expectedOrder }) => {
                it(`requests the key systems in the order ${expectedOrder.join(', ')} for priorities ` +
                    `${JSON.stringify(priorities)}`, async () => {
                    const protectionData = {};
                    Object.keys(priorities).forEach((systemString) => {
                        protectionData[systemString] = { priority: priorities[systemString] };
                    });
                    protectionController.setProtectionData(protectionData);
                    const contentProtection = [
                        createContentProtection(WIDEVINE_SCHEME, WIDEVINE_PSSH),
                        createContentProtection(PLAYREADY_SCHEME, PLAYREADY_PSSH)
                    ];

                    await selectKeySystem([createMediaInfo({ contentProtection })]);

                    const [configurations] = protectionModel.requestKeySystemAccess.mock.calls[0];
                    expect(configurations.map(({ ks }) => ks.systemString)).toEqual(expectedOrder);
                });
            });

            it('selects the key system the protection model granted access to', async () => {
                await selectKeySystem();

                const [keySystemAccess] = protectionModel.selectKeySystem.mock.calls[0];
                expect(keySystemAccess.keySystem).toBe(getKeySystem(WIDEVINE));
            });

            it('logs the system string the CDM selected when there is one', async () => {
                protectionModel.requestKeySystemAccess.mockImplementation((configurations) => {
                    const keySystemAccess = new KeySystemAccess(configurations[0].ks, configurations[0].configs[0]);
                    keySystemAccess.selectedSystemString = 'com.widevine.alpha.experiment';
                    return Promise.resolve({ data: keySystemAccess });
                });

                await selectKeySystem();

                expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('com.widevine.alpha.experiment'));
            });

            it('dispatches KEY_SYSTEM_SELECTED with the key system access once the media keys are created', async () => {
                const onKeySystemSelected = listen(ProtectionEvents.KEY_SYSTEM_SELECTED);

                await selectKeySystem();

                expect(onKeySystemSelected).toHaveBeenCalledOnce();
                const [{ data }] = onKeySystemSelected.mock.calls[0];
                expect(data).toBeInstanceOf(KeySystemAccess);
                expect(data.keySystem).toBe(getKeySystem(WIDEVINE));
            });

            it('creates a key session with the key id and the PSSH of the selected key system', async () => {
                await selectKeySystem();

                expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
                const [keySystemMetadata] = protectionModel.createKeySession.mock.calls[0];
                expect(keySystemMetadata.ks).toBe(getKeySystem(WIDEVINE));
                expect(keySystemMetadata.keyId).toBe(KEY_ID);
                expect(bytesOf(keySystemMetadata.initData)).toEqual(WIDEVINE_PSSH);
            });

            it('creates a key session only for the metadata of the selected key system', async () => {
                const contentProtection = [
                    createContentProtection(WIDEVINE_SCHEME, WIDEVINE_PSSH),
                    createContentProtection(PLAYREADY_SCHEME, PLAYREADY_PSSH)
                ];

                // Without priorities the fake grants access to PlayReady, the first requested key system
                await selectKeySystem([createMediaInfo({ contentProtection })]);

                expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
                expect(protectionModel.createKeySession.mock.calls[0][0].ks).toBe(getKeySystem(PLAYREADY));
            });

            it('creates the key session for the key system the CDM granted access to', async () => {
                // The CDM does not support PlayReady, the first requested key system
                protectionModel.requestKeySystemAccess.mockImplementation((configurations) => Promise.resolve({
                    data: new KeySystemAccess(configurations[1].ks, configurations[1].configs[0])
                }));
                const contentProtection = [
                    createContentProtection(WIDEVINE_SCHEME, WIDEVINE_PSSH),
                    createContentProtection(PLAYREADY_SCHEME, PLAYREADY_PSSH)
                ];

                await selectKeySystem([createMediaInfo({ contentProtection })]);

                expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
                expect(protectionModel.createKeySession.mock.calls[0][0].ks).toBe(getKeySystem(WIDEVINE));
            });

            it('creates one key session for media that share the key id', async () => {
                await selectKeySystem([
                    createMediaInfo({ type: Constants.VIDEO }),
                    createMediaInfo({ type: Constants.AUDIO, codec: AUDIO_CODEC })
                ]);

                expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
            });

            it('creates a key session per key id and init data', async () => {
                const audioContentProtection = [
                    createContentProtection(WIDEVINE_SCHEME, OTHER_WIDEVINE_PSSH, { keyId: OTHER_KEY_ID })
                ];

                await selectKeySystem([
                    createMediaInfo({ type: Constants.VIDEO }),
                    createMediaInfo({
                        type: Constants.AUDIO,
                        codec: AUDIO_CODEC,
                        contentProtection: audioContentProtection
                    })
                ]);

                expect(protectionModel.createKeySession.mock.calls.map(([metadata]) => metadata.keyId))
                    .toEqual([KEY_ID, OTHER_KEY_ID]);
            });

            it('requests key system access only once while the selection is in progress', async () => {
                protectionController.initializeForMedia(createMediaInfo());

                protectionController.handleKeySystemFromManifest();
                protectionController.handleKeySystemFromManifest();
                await flushPromises();

                expect(protectionModel.requestKeySystemAccess).toHaveBeenCalledOnce();
            });

            it('creates the key sessions of new media without a new key system selection', async () => {
                await selectKeySystem();
                const contentProtection = [
                    createContentProtection(WIDEVINE_SCHEME, OTHER_WIDEVINE_PSSH, { keyId: OTHER_KEY_ID })
                ];

                await selectKeySystem([createMediaInfo({ contentProtection })]);

                expect(protectionModel.requestKeySystemAccess).toHaveBeenCalledOnce();
                expect(protectionModel.createKeySession.mock.calls.map(([metadata]) => metadata.keyId))
                    .toEqual([KEY_ID, OTHER_KEY_ID]);
            });

            [
                {
                    title: 'key system access is denied',
                    arrange: () => protectionModel.requestKeySystemAccess.mockRejectedValue({ error: 'no CDM' })
                },
                {
                    title: 'the media keys cannot be created',
                    arrange: () => protectionModel.selectKeySystem.mockRejectedValue({ error: 'no MediaKeys' })
                }
            ].forEach(({ title, arrange }) => {
                it(`dispatches no event and allows a new selection when ${title}`, async () => {
                    arrange();
                    const onKeySystemSelected = listen(ProtectionEvents.KEY_SYSTEM_SELECTED);
                    await selectKeySystem();

                    protectionController.handleKeySystemFromManifest();
                    await flushPromises();

                    expect(onKeySystemSelected).not.toHaveBeenCalled();
                    expect(protectionModel.createKeySession).not.toHaveBeenCalled();
                    expect(protectionModel.requestKeySystemAccess).toHaveBeenCalledTimes(2);
                });
            });

            it('loads the key session when the protection data provides a session id', async () => {
                protectionController.setProtectionData({ [WIDEVINE]: { sessionId: 'stored-session-id' } });

                await selectKeySystem();

                expect(protectionModel.loadKeySession).toHaveBeenCalledOnce();
                expect(protectionModel.loadKeySession.mock.calls[0][0].sessionId).toBe('stored-session-id');
                expect(protectionModel.createKeySession).not.toHaveBeenCalled();
            });

            it('creates no key session when the content protection has no init data', async () => {
                const contentProtection = [createContentProtection(WIDEVINE_SCHEME)];

                await selectKeySystem([createMediaInfo({ contentProtection })]);

                expect(protectionModel.createKeySession).not.toHaveBeenCalled();
            });

            it('creates the ClearKey session with init data built from the key ids of the protection data', async () => {
                protectionController.setProtectionData({
                    [CLEARKEY]: { clearkeys: { 'a2V5LWlkLTE': 'a2V5LTE', 'a2V5LWlkLTI': 'a2V5LTI' } }
                });
                const contentProtection = [createContentProtection(W3C_CLEARKEY_SCHEME)];

                await selectKeySystem([createMediaInfo({ contentProtection })]);

                expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
                const [{ initData }] = protectionModel.createKeySession.mock.calls[0];
                expect(JSON.parse(new TextDecoder().decode(initData))).toEqual({ kids: ['a2V5LWlkLTE', 'a2V5LWlkLTI'] });
            });

            it('keeps the ClearKey init data of the manifest when the protection data has no key ids', async () => {
                protectionController.setProtectionData({ [CLEARKEY]: { clearkeys: {} } });
                const clearKeyPssh = createPsshBox(ProtectionConstants.W3C_CLEARKEY_UUID, [0x0a]);
                const contentProtection = [createContentProtection(W3C_CLEARKEY_SCHEME, clearKeyPssh)];

                await selectKeySystem([createMediaInfo({ contentProtection })]);

                const [{ initData }] = protectionModel.createKeySession.mock.calls[0];
                expect(bytesOf(initData)).toEqual(clearKeyPssh);
            });

            it('sets the server certificate of the protection data on the protection model', async () => {
                const certificate = [0x63, 0x65, 0x72, 0x74];
                protectionController.setProtectionData({ [WIDEVINE]: { serverCertificate: toBase64(certificate) } });

                await selectKeySystem();

                expect(protectionModel.setServerCertificate).toHaveBeenCalledOnce();
                const [appliedCertificate] = protectionModel.setServerCertificate.mock.calls[0];
                expect(bytesOf(appliedCertificate)).toEqual(new Uint8Array(certificate));
            });

            it('logs the error and creates no key session when setting the server certificate throws', async () => {
                const error = new Error('certificate rejected');
                protectionModel.setServerCertificate.mockImplementation(() => {
                    throw error;
                });
                protectionController.setProtectionData({ [WIDEVINE]: { serverCertificate: toBase64([0x01]) } });

                await selectKeySystem();

                expect(logger.error).toHaveBeenCalledWith(error);
                expect(protectionModel.createKeySession).not.toHaveBeenCalled();
            });
        });

        describe('certificate download', () => {
            const CERTIFICATE = new Uint8Array([0x63, 0x65, 0x72, 0x74]).buffer;

            function createMediaInfoWithCertUrls(certUrls, schemeIdUri = WIDEVINE_SCHEME) {
                const pssh = schemeIdUri === FAIRPLAY_SCHEME ? null : WIDEVINE_PSSH;
                const contentProtection = [createContentProtection(schemeIdUri, pssh, { certUrls })];
                return createMediaInfo({ contentProtection });
            }

            beforeEach(() => {
                setRetries(HTTPRequest.LICENSE_CERTIFICATE, 0, 0);
            });

            it('downloads the certificate of the manifest and applies it to the protection model', async () => {
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL, certType: null }])]);

                expect(xhrs).toHaveLength(1);
                expect(xhrs[0]).toMatchObject({
                    method: 'GET',
                    url: CERT_URL,
                    async: true,
                    responseType: 'arraybuffer',
                    timeout: 8000,
                    withCredentials: false,
                    body: null
                });

                xhrs[0].respond(200, CERTIFICATE);
                await flushPromises();

                expect(protectionModel.setServerCertificate).toHaveBeenCalledWith(CERTIFICATE);
                expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('applied successfully from ' + CERT_URL));
            });

            it('names the certificate type in the success log', async () => {
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL, certType: 'primary' }])]);

                xhrs[0].respond(200, CERTIFICATE);
                await flushPromises();

                expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('certType=primary'));
            });

            it('creates the key sessions without waiting for the certificate when the key system is not FairPlay', async () => {
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL, certType: null }])]);

                expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
                expect(protectionModel.setServerCertificate).not.toHaveBeenCalled();
            });

            it('downloads nothing when no certificate URL is known', async () => {
                await selectKeySystem();

                expect(xhrs).toHaveLength(0);
            });

            it('ignores the certificate URLs of other content protection schemes', async () => {
                const contentProtection = [
                    createContentProtection(WIDEVINE_SCHEME, WIDEVINE_PSSH),
                    { schemeIdUri: 'urn:uuid:00000000-1111-2222-3333-444444444444', certUrls: [{ url: CERT_URL }] }
                ];

                await selectKeySystem([createMediaInfo({ contentProtection })]);

                expect(xhrs).toHaveLength(0);
            });

            it('compares the scheme of the content protection case-insensitively', async () => {
                const mediaInfo = createMediaInfoWithCertUrls([{ url: CERT_URL }], WIDEVINE_SCHEME.toUpperCase());

                await selectKeySystem([mediaInfo]);

                expect(xhrs.map(({ url }) => url)).toEqual([CERT_URL]);
            });

            it('skips media without content protection when it collects the certificate URLs', async () => {
                await selectKeySystem([
                    { type: Constants.VIDEO, codec: VIDEO_CODEC },
                    createMediaInfoWithCertUrls([{ url: CERT_URL }])
                ]);

                expect(xhrs.map(({ url }) => url)).toEqual([CERT_URL]);
            });

            it('tries the certificate URLs of the protection data before the ones of the manifest', async () => {
                protectionController.setProtectionData({ [WIDEVINE]: { certUrls: [OTHER_CERT_URL] } });
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }])]);

                xhrs[0].respond(404);
                await flushPromises();

                expect(xhrs.map(({ url }) => url)).toEqual([OTHER_CERT_URL, CERT_URL]);
            });

            it('requests a certificate URL of both the protection data and the manifest only once', async () => {
                protectionController.setProtectionData({ [WIDEVINE]: { certUrls: [CERT_URL] } });
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }])]);

                xhrs[0].respond(404);
                await flushPromises();

                expect(xhrs).toHaveLength(1);
            });

            it('sends the headers, credentials and timeout of the protection data with the request', async () => {
                protectionController.setProtectionData({
                    [WIDEVINE]: { httpRequestHeaders: { 'X-Token': 'abc' }, withCredentials: true, httpTimeout: 3000 }
                });

                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }])]);

                expect(xhrs[0].requestHeaders).toEqual({ 'X-Token': 'abc' });
                expect(xhrs[0].withCredentials).toBe(true);
                expect(xhrs[0].timeout).toBe(3000);
            });

            it('sets no timeout when the httpTimeout of the protection data is 0', async () => {
                protectionController.setProtectionData({ [WIDEVINE]: { httpTimeout: 0 } });

                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }])]);

                expect(xhrs[0].timeout).toBe(0);
            });

            it('lets the certificate request filters change the request before it is sent', async () => {
                const filter = vi.fn((request) => {
                    request.url = OTHER_CERT_URL;
                    return Promise.resolve();
                });
                customParametersModel.registerCertificateRequestFilter(filter);

                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }])]);

                expect(filter).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET', headers: {} }));
                expect(xhrs[0].url).toBe(OTHER_CERT_URL);
            });

            it('passes the response to the certificate response filters and applies it even if one rejects', async () => {
                const filter = vi.fn(() => Promise.reject(new Error('filter failed')));
                customParametersModel.registerCertificateResponseFilter(filter);
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }])]);

                xhrs[0].respond(200, CERTIFICATE, { headers: 'Content-Type: application/octet-stream' });
                await flushPromises();

                expect(filter).toHaveBeenCalledWith(expect.objectContaining({
                    url: CERT_URL,
                    headers: { 'Content-Type': 'application/octet-stream' },
                    data: CERTIFICATE
                }));
                expect(protectionModel.setServerCertificate).toHaveBeenCalledWith(CERTIFICATE);
            });

            it('applies the certificate when the protection model returns no promise', async () => {
                protectionModel.setServerCertificate.mockReturnValue(undefined);
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }, { url: OTHER_CERT_URL }])]);

                xhrs[0].respond(200, CERTIFICATE);
                await flushPromises();

                expect(xhrs).toHaveLength(1);
                expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('applied successfully'));
            });

            [
                { title: 'the server responds with an error status', fail: (xhr) => xhr.respond(404), reason: 'HTTP 404' },
                { title: 'the server responds with status 300', fail: (xhr) => xhr.respond(300), reason: 'HTTP 300' },
                { title: 'the request fails', fail: (xhr) => xhr.fail(), reason: 'network error' },
                { title: 'the request times out', fail: (xhr) => xhr.expire(), reason: 'timeout' },
                { title: 'the request is aborted', fail: (xhr) => xhr.abort(), reason: 'aborted' },
                {
                    title: 'the certificate is empty',
                    fail: (xhr) => xhr.respond(200, new ArrayBuffer(0)),
                    reason: 'Empty certificate response'
                },
                {
                    title: 'the response has no body',
                    fail: (xhr) => xhr.respond(200, null),
                    reason: 'Empty certificate response'
                },
                {
                    title: 'the CDM rejects the certificate',
                    arrange: () => protectionModel.setServerCertificate.mockResolvedValue(false),
                    fail: (xhr) => xhr.respond(200, CERTIFICATE),
                    reason: 'CDM rejected certificate'
                },
                {
                    title: 'setting the certificate fails',
                    arrange: () => protectionModel.setServerCertificate.mockRejectedValue(new Error('invalid cert')),
                    fail: (xhr) => xhr.respond(200, CERTIFICATE),
                    reason: 'invalid cert'
                },
                {
                    title: 'setting the certificate throws',
                    arrange: () => protectionModel.setServerCertificate.mockImplementation(() => {
                        throw new Error('no media keys');
                    }),
                    fail: (xhr) => xhr.respond(200, CERTIFICATE),
                    reason: 'no media keys'
                }
            ].forEach(({ title, arrange, fail, reason }) => {
                it(`tries the next certificate URL when ${title}`, async () => {
                    if (arrange) {
                        arrange();
                    }
                    await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }, { url: OTHER_CERT_URL }])]);

                    fail(xhrs[0]);
                    await flushPromises();

                    expect(xhrs.map(({ url }) => url)).toEqual([CERT_URL, OTHER_CERT_URL]);
                    expect(logger.warn).toHaveBeenCalledWith(
                        'DRM: Certificate attempt failed (' + CERT_URL + '): ' + reason
                    );
                });
            });

            it('tries the next certificate URL when sending the request throws', async () => {
                vi.spyOn(FakeXhr.prototype, 'send').mockImplementationOnce(() => {
                    throw new Error('send failed');
                });

                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }, { url: OTHER_CERT_URL }])]);

                expect(xhrs.map(({ url }) => url)).toEqual([CERT_URL, OTHER_CERT_URL]);
                expect(logger.warn).toHaveBeenCalledWith('DRM: Certificate attempt failed (' + CERT_URL + '): send failed');
            });

            it('passes no response headers to the response filters when the XHR cannot list them', async () => {
                const filter = vi.fn(() => Promise.resolve());
                customParametersModel.registerCertificateResponseFilter(filter);
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }])]);
                xhrs[0].getAllResponseHeaders = undefined;

                xhrs[0].respond(200, CERTIFICATE);
                await flushPromises();

                expect(filter).toHaveBeenCalledWith(expect.objectContaining({ headers: {} }));
                expect(protectionModel.setServerCertificate).toHaveBeenCalledWith(CERTIFICATE);
            });

            it('logs an error when all certificate URLs fail', async () => {
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }])]);

                xhrs[0].respond(500);
                await flushPromises();

                expect(logger.warn).toHaveBeenCalledWith('DRM: All certificate candidates failed for ' + WIDEVINE + '.');
                expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({
                    message: 'All certificate candidates failed'
                }));
            });

            it('reports the error of the CDM when all certificate URLs fail', async () => {
                protectionModel.setServerCertificate.mockRejectedValue(new Error('invalid cert'));
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }])]);

                xhrs[0].respond(200, CERTIFICATE);
                await flushPromises();

                expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ message: 'invalid cert' }));
            });

            it('retries a failed download after the retry interval of the settings', async () => {
                vi.useFakeTimers();
                setRetries(HTTPRequest.LICENSE_CERTIFICATE, 1, 200);
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }])]);

                xhrs[0].respond(500);
                await vi.advanceTimersByTimeAsync(199);
                expect(xhrs).toHaveLength(1);
                await vi.advanceTimersByTimeAsync(1);
                expect(xhrs.map(({ url }) => url)).toEqual([CERT_URL, CERT_URL]);

                xhrs[1].respond(200, CERTIFICATE);
                await flushPromises();

                expect(protectionModel.setServerCertificate).toHaveBeenCalledWith(CERTIFICATE);
            });

            it('retries a failed download 3 times every 500 ms when the settings give no values', async () => {
                vi.useFakeTimers();
                setRetries(HTTPRequest.LICENSE_CERTIFICATE, NaN, NaN);
                await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }])]);

                for (let i = 0; i < 3; i++) {
                    xhrs[i].fail();
                    await vi.advanceTimersByTimeAsync(499);
                    expect(xhrs).toHaveLength(i + 1);
                    await vi.advanceTimersByTimeAsync(1);
                    expect(xhrs).toHaveLength(i + 2);
                }
                xhrs[3].fail();
                await vi.advanceTimersByTimeAsync(10000);

                expect(xhrs).toHaveLength(4);
                expect(logger.warn).toHaveBeenCalledWith(
                    'DRM: Certificate attempt failed (' + CERT_URL + '): network error'
                );
            });

            describe('for FairPlay', () => {
                const SINF = createSinf();

                beforeEach(() => {
                    protectionController.setMediaElement({});
                });

                it('creates the key sessions only after the certificate has been applied', async () => {
                    await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }], FAIRPLAY_SCHEME)]);

                    triggerNeedKey(SINF.buffer, ProtectionConstants.INITIALIZATION_DATA_TYPE_SINF);
                    await flushPromises();
                    expect(protectionModel.createKeySession).not.toHaveBeenCalled();

                    xhrs[0].respond(200, CERTIFICATE);
                    await flushPromises();

                    expect(protectionModel.setServerCertificate).toHaveBeenCalledWith(CERTIFICATE);
                    expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
                    const [keySystemMetadata] = protectionModel.createKeySession.mock.calls[0];
                    expect(keySystemMetadata.ks).toBe(getKeySystem(FAIRPLAY));
                    expect(keySystemMetadata.keyId).toBe(KEY_ID);
                    expect(bytesOf(keySystemMetadata.initData)).toEqual(SINF);
                });

                it('creates the key sessions when the certificate download fails', async () => {
                    await selectKeySystem([createMediaInfoWithCertUrls([{ url: CERT_URL }], FAIRPLAY_SCHEME)]);
                    triggerNeedKey(SINF.buffer, ProtectionConstants.INITIALIZATION_DATA_TYPE_SINF);
                    await flushPromises();

                    xhrs[0].respond(500);
                    await flushPromises();

                    expect(logger.warn).toHaveBeenCalledWith(
                        'DRM: Certificate acquisition failed for FairPlay: All certificate candidates failed. ' +
                        'Proceeding anyway.'
                    );
                    expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
                });

                it('creates the key sessions right away when no certificate URL is known', async () => {
                    const contentProtection = [createContentProtection(FAIRPLAY_SCHEME)];
                    await selectKeySystem([createMediaInfo({ contentProtection })]);

                    triggerNeedKey(SINF.buffer, ProtectionConstants.INITIALIZATION_DATA_TYPE_SINF);
                    await flushPromises();

                    expect(xhrs).toHaveLength(0);
                    expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
                });
            });
        });

        describe('createKeySession', () => {
            beforeEach(async () => {
                await selectKeySystem();
            });

            it('creates no second key session for a key id that already has one', () => {
                protectionController.createKeySession({ keyId: KEY_ID, initData: OTHER_WIDEVINE_PSSH.buffer });

                expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
            });

            it('creates no second key session for init data that already has one', () => {
                protectionController.createKeySession({ keyId: OTHER_KEY_ID, initData: WIDEVINE_PSSH.buffer });

                expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
                expect(logger.debug).toHaveBeenCalledWith('DRM: Ignoring initData because we have already seen it!');
            });

            it('creates a key session with the PSSH of the selected key system out of several PSSH boxes', () => {
                const initData = concat(PLAYREADY_PSSH, OTHER_WIDEVINE_PSSH).buffer;

                protectionController.createKeySession({ keyId: OTHER_KEY_ID, initData });

                expect(protectionModel.createKeySession).toHaveBeenCalledTimes(2);
                const [secondKeySystemMetadata] = protectionModel.createKeySession.mock.calls[1];
                expect(bytesOf(secondKeySystemMetadata.initData)).toEqual(OTHER_WIDEVINE_PSSH);
            });

            it('creates the key session when the protection model cannot list its sessions and init data', () => {
                protectionModel.getSessionTokens.mockImplementation(() => {
                    throw new Error('no sessions');
                });
                protectionModel.getAllInitData.mockImplementation(() => {
                    throw new Error('no init data');
                });

                protectionController.createKeySession({ keyId: KEY_ID, initData: WIDEVINE_PSSH.buffer });

                expect(protectionModel.createKeySession).toHaveBeenCalledTimes(2);
            });

            it('dispatches KEY_SESSION_CREATED with an error when the protection model throws', () => {
                const onKeySessionCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);
                protectionModel.createKeySession.mockImplementation(() => {
                    throw new Error('session limit');
                });

                protectionController.createKeySession({ keyId: OTHER_KEY_ID, initData: OTHER_WIDEVINE_PSSH.buffer });

                expect(onKeySessionCreated).toHaveBeenCalledWith(expect.objectContaining({
                    data: null,
                    error: expect.objectContaining({
                        code: ProtectionErrors.KEY_SESSION_CREATED_ERROR_CODE,
                        message: ProtectionErrors.KEY_SESSION_CREATED_ERROR_MESSAGE + 'session limit'
                    })
                }));
            });

            it('dispatches KEY_SESSION_CREATED with an error naming the key system when the init data has no PSSH for it', () => {
                const onKeySessionCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);

                protectionController.createKeySession({ keyId: OTHER_KEY_ID, initData: null });

                expect(onKeySessionCreated).toHaveBeenCalledWith(expect.objectContaining({
                    data: null,
                    error: expect.objectContaining({
                        code: ProtectionErrors.KEY_SESSION_CREATED_ERROR_CODE,
                        message: expect.stringContaining('Selected key system is ' + WIDEVINE + '.')
                    })
                }));
            });

            it('closes the oldest key session when the init data is a duplicate and the session limit is reached', () => {
                settings.update({
                    streaming: {
                        protection: { keepProtectionMediaKeys: true, keepProtectionMediaKeysMaximumOpenSessions: 1 }
                    }
                });
                const [existingSession] = protectionModel.getSessionTokens();
                // Like DefaultProtectionModel, the session is removed only once the CDM has closed it
                protectionModel.closeKeySession.mockImplementation(() => {});

                protectionController.createKeySession({ keyId: OTHER_KEY_ID, initData: WIDEVINE_PSSH.buffer });

                expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
                // Current behaviour, not the intended one (#5260): the limit is enforced before the duplicate
                // init data check, so the session for this init data is closed and no new session replaces it
                expect(protectionModel.closeKeySession).toHaveBeenCalledWith(existingSession);
            });

            [
                { title: 'returns no session list', arrange: () => protectionModel.getSessionTokens.mockReturnValue(null) },
                {
                    title: 'has no getSessionTokens',
                    arrange: () => {
                        delete protectionModel.getSessionTokens;
                    }
                }
            ].forEach(({ title, arrange }) => {
                it(`closes no key session for the session limit when the protection model ${title}`, () => {
                    settings.update({
                        streaming: {
                            protection: { keepProtectionMediaKeys: true, keepProtectionMediaKeysMaximumOpenSessions: 1 }
                        }
                    });
                    arrange();

                    protectionController.createKeySession({
                        keyId: OTHER_KEY_ID,
                        initData: OTHER_WIDEVINE_PSSH.buffer
                    });

                    expect(protectionModel.closeKeySession).not.toHaveBeenCalled();
                    expect(protectionModel.createKeySession).toHaveBeenCalledTimes(2);
                });
            });
        });

        describe('on a key message', () => {
            let sessionToken;

            function createKeyMessage({ message = LICENSE_CHALLENGE, defaultURL, messageType } = {}) {
                return new KeyMessage(sessionToken, message, defaultURL, messageType);
            }

            async function selectWith(protectionData, contentProtection) {
                if (protectionData) {
                    protectionController.setProtectionData(protectionData);
                }
                await selectKeySystem(contentProtection ? [createMediaInfo({ contentProtection })] : undefined);
            }

            beforeEach(() => {
                sessionToken = createSessionToken();
                setRetries(HTTPRequest.LICENSE, 0, 0);
            });

            it('dispatches KEY_MESSAGE with the key message', async () => {
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                const onKeyMessage = listen(ProtectionEvents.KEY_MESSAGE);
                const keyMessage = createKeyMessage();

                await sendKeyMessage(keyMessage);

                expect(onKeyMessage).toHaveBeenCalledWith(expect.objectContaining({ data: keyMessage }));
            });

            it('sends the license challenge to the license server', async () => {
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });

                await sendKeyMessage(createKeyMessage());

                expect(xhrs).toHaveLength(1);
                expect(xhrs[0]).toMatchObject({
                    method: 'POST',
                    url: LICENSE_URL,
                    async: true,
                    responseType: 'arraybuffer',
                    timeout: 8000,
                    withCredentials: false,
                    requestHeaders: {}
                });
                expect(xhrs[0].body).toEqual(new Uint8Array(LICENSE_CHALLENGE));
            });

            it('dispatches LICENSE_REQUEST_SENDING with the request data', async () => {
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                const onLicenseRequestSending = listen(ProtectionEvents.LICENSE_REQUEST_SENDING);

                await sendKeyMessage(createKeyMessage());

                expect(onLicenseRequestSending).toHaveBeenCalledWith(expect.objectContaining({
                    url: LICENSE_URL,
                    headers: {},
                    payload: new Uint8Array(LICENSE_CHALLENGE),
                    sessionId: 'session-id-1'
                }));
            });

            it('sends a null session id when the session has none yet', async () => {
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                const onLicenseRequestSending = listen(ProtectionEvents.LICENSE_REQUEST_SENDING);
                sessionToken.getSessionId = () => '';

                await sendKeyMessage(createKeyMessage());

                expect(onLicenseRequestSending).toHaveBeenCalledWith(expect.objectContaining({ sessionId: null }));
            });

            [
                {
                    title: 'the serverURL string of the protection data',
                    protectionData: { [WIDEVINE]: { serverURL: LICENSE_URL, laURL: 'https://legacy.example.com/' } },
                    expectedUrl: LICENSE_URL
                },
                {
                    title: 'the serverURL entry of the protection data for the message type',
                    protectionData: {
                        [WIDEVINE]: {
                            serverURL: {
                                'license-request': LICENSE_URL,
                                'individualization-request': 'https://individualization.example.com/'
                            }
                        }
                    },
                    expectedUrl: LICENSE_URL
                },
                {
                    title: 'the laURL of the protection data',
                    protectionData: { [WIDEVINE]: { laURL: 'https://legacy.example.com/' } },
                    expectedUrl: 'https://legacy.example.com/'
                },
                {
                    title: 'the license server of the manifest',
                    contentProtection: [createContentProtection(WIDEVINE_SCHEME, WIDEVINE_PSSH, {
                        laUrl: { __prefix: 'dashif', __text: 'https://manifest.example.com/' }
                    })],
                    expectedUrl: 'https://manifest.example.com/'
                },
                {
                    title: 'the laURL property of the key message',
                    keyMessageLaUrl: 'https://cdm.example.com/',
                    expectedUrl: 'https://cdm.example.com/'
                }
            ].forEach(({ title, protectionData, contentProtection, keyMessageLaUrl, expectedUrl }) => {
                it(`sends the license request to ${title}`, async () => {
                    await selectWith(protectionData, contentProtection);
                    const keyMessage = createKeyMessage();
                    keyMessage.laURL = keyMessageLaUrl;

                    await sendKeyMessage(keyMessage);

                    expect(xhrs.map(({ url }) => url)).toEqual([expectedUrl]);
                });
            });

            it('sends the license request to the license server of the PSSH of the session', async () => {
                await selectWith();
                const widevine = getKeySystem(WIDEVINE);
                vi.spyOn(widevine, 'getLicenseServerURLFromInitData').mockReturnValue('https://pssh.example.com/');

                await sendKeyMessage(createKeyMessage());

                // The key system gets the data of the PSSH box of the session
                const [psshData] = widevine.getLicenseServerURLFromInitData.mock.calls[0];
                expect(bytesOf(psshData)).toEqual(new Uint8Array([1, 2, 3]));
                expect(xhrs.map(({ url }) => url)).toEqual(['https://pssh.example.com/']);
            });

            [
                { title: 'no license server is known', protectionData: undefined },
                {
                    title: 'the serverURL of the protection data has no entry for the message type',
                    protectionData: { [WIDEVINE]: { serverURL: { 'individualization-request': LICENSE_URL } } }
                }
            ].forEach(({ title, protectionData }) => {
                it(`dispatches LICENSE_REQUEST_COMPLETE with an error when ${title}`, async () => {
                    await selectWith(protectionData);
                    const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);

                    await sendKeyMessage(createKeyMessage());

                    expect(xhrs).toHaveLength(0);
                    expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                        data: { sessionToken, messageType: 'license-request' },
                        error: expect.objectContaining({
                            code: ProtectionErrors.MEDIA_KEY_MESSAGE_NO_LICENSE_SERVER_URL_ERROR_CODE,
                            message: ProtectionErrors.MEDIA_KEY_MESSAGE_NO_LICENSE_SERVER_URL_ERROR_MESSAGE
                        })
                    }));
                });
            });

            it('ignores the protection data of other key systems', async () => {
                await selectWith({ [PLAYREADY]: { serverURL: LICENSE_URL } });
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);

                await sendKeyMessage(createKeyMessage());

                expect(xhrs).toHaveLength(0);
                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    error: expect.objectContaining({
                        code: ProtectionErrors.MEDIA_KEY_MESSAGE_NO_LICENSE_SERVER_URL_ERROR_CODE
                    })
                }));
            });

            it('ignores the license server URL the CDM provides with the key message', async () => {
                await selectWith();
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);

                await sendKeyMessage(createKeyMessage({ defaultURL: 'https://cdm.example.com/' }));

                // Current behaviour, not the intended one (#5260): the controller reads keyMessage.laURL, but
                // KeyMessage stores the URL of the CDM as defaultURL, so this fallback never applies
                expect(xhrs).toHaveLength(0);
                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    error: expect.objectContaining({
                        code: ProtectionErrors.MEDIA_KEY_MESSAGE_NO_LICENSE_SERVER_URL_ERROR_CODE
                    })
                }));
            });

            it('dispatches LICENSE_REQUEST_COMPLETE with a no-challenge error for an empty message', async () => {
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);

                await sendKeyMessage(createKeyMessage({ message: new ArrayBuffer(0) }));

                expect(xhrs).toHaveLength(0);
                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    data: { sessionToken, messageType: 'license-request' },
                    error: expect.objectContaining({ code: ProtectionErrors.MEDIA_KEY_MESSAGE_NO_CHALLENGE_ERROR_CODE })
                }));
            });

            [
                ProtectionConstants.MEDIA_KEY_MESSAGE_TYPES.LICENSE_RELEASE,
                ProtectionConstants.MEDIA_KEY_MESSAGE_TYPES.INDIVIDUALIZATION_REQUEST
            ].forEach((messageType) => {
                it(`completes a ${messageType} message without a license request`, async () => {
                    await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                    const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);

                    await sendKeyMessage(createKeyMessage({ messageType }));

                    expect(xhrs).toHaveLength(0);
                    expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                        data: { sessionToken, messageType },
                        error: null
                    }));
                });
            });

            it('treats a key message without a message type as a license request', async () => {
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                const keyMessage = createKeyMessage();
                keyMessage.messageType = undefined;

                await sendKeyMessage(keyMessage);
                xhrs[0].respond(200, new ArrayBuffer(4));
                await flushPromises();

                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    data: { sessionToken, messageType: 'license-request' },
                    error: null
                }));
            });

            it('sends the headers of the protection data and of the key system', async () => {
                await selectWith(
                    { [FAIRPLAY]: { serverURL: LICENSE_URL, httpRequestHeaders: { 'X-Token': 'abc' } } },
                    [createContentProtection(FAIRPLAY_SCHEME)]
                );

                await sendKeyMessage(createKeyMessage());

                expect(xhrs[0].requestHeaders).toEqual({
                    'X-Token': 'abc',
                    'Content-Type': 'application/octet-stream'
                });
            });

            [
                { protData: {}, expected: false },
                { protData: { httpRequestHeaders: { Authorization: 'Bearer token' } }, expected: true },
                { protData: { httpRequestHeaders: { authorization: 'Bearer token' } }, expected: true },
                { protData: { httpRequestHeaders: { 'X-Token': 'abc' } }, expected: false },
                { protData: { withCredentials: true }, expected: true },
                {
                    protData: { httpRequestHeaders: { Authorization: 'Bearer token' }, withCredentials: false },
                    expected: false
                }
            ].forEach(({ protData, expected }) => {
                it(`sets withCredentials to ${expected} for protection data ${JSON.stringify(protData)}`, async () => {
                    await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL, ...protData } });

                    await sendKeyMessage(createKeyMessage());

                    expect(xhrs[0].withCredentials).toBe(expected);
                });
            });

            [
                { httpTimeout: 2000, expected: 2000 },
                { httpTimeout: 0, expected: 0 }
            ].forEach(({ httpTimeout, expected }) => {
                it(`sets the timeout to ${expected} for the httpTimeout ${httpTimeout} of the protection data`, async () => {
                    await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL, httpTimeout } });

                    await sendKeyMessage(createKeyMessage());

                    expect(xhrs[0].timeout).toBe(expected);
                });
            });

            it('lets the license request filters change the request before it is sent', async () => {
                const requestsSeen = [];
                customParametersModel.registerLicenseRequestFilter((request) => {
                    requestsSeen.push({ ...request });
                    request.url = 'https://filtered.example.com/';
                    request.headers['X-Filtered'] = 'yes';
                    return Promise.resolve();
                });
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });

                await sendKeyMessage(createKeyMessage());

                expect(requestsSeen).toEqual([expect.objectContaining({
                    url: LICENSE_URL,
                    method: 'POST',
                    responseType: 'arraybuffer',
                    messageType: 'license-request',
                    sessionId: 'session-id-1',
                    data: new Uint8Array(LICENSE_CHALLENGE)
                })]);
                expect(xhrs[0].url).toBe('https://filtered.example.com/');
                expect(xhrs[0].requestHeaders).toEqual({ 'X-Filtered': 'yes' });
            });

            it('passes the license request through CmcdController.applyCmcdToRequest', async () => {
                cmcdController.applyCmcdToRequest.mockImplementation((request) => {
                    request.url += '?CMCD=sid%3D%22abc%22';
                    request.headers = { ...request.headers, 'CMCD-Session': 'sid="abc"' };
                    return true;
                });
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL, httpRequestHeaders: { 'X-Token': 'abc' } } });

                await sendKeyMessage(createKeyMessage());

                expect(cmcdController.applyCmcdToRequest).toHaveBeenCalledWith(expect.objectContaining({
                    type: HTTPRequest.LICENSE,
                    method: 'POST'
                }));
                expect(xhrs[0].url).toBe(LICENSE_URL + '?CMCD=sid%3D%22abc%22');
                expect(xhrs[0].requestHeaders).toEqual({ 'X-Token': 'abc', 'CMCD-Session': 'sid="abc"' });
            });

            it('adds the CMCD data of the real CmcdController to the license request', async () => {
                settings.update({ streaming: { cmcd: { enabled: true, sid: 'session-abc' } } });
                cmcdController = CmcdController(context).getInstance();
                cmcdController.initialize();
                try {
                    recreateUnderTest();
                    await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });

                    await sendKeyMessage(createKeyMessage());

                    const url = new URL(xhrs[0].url);
                    expect(url.origin + url.pathname).toBe(LICENSE_URL);
                    expect(url.searchParams.get('CMCD')).toContain('sid="session-abc"');
                } finally {
                    cmcdController.reset();
                }
            });

            it('updates the key session with the license and dispatches LICENSE_REQUEST_COMPLETE', async () => {
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                await sendKeyMessage(createKeyMessage());
                const license = new Uint8Array([0x0a, 0x0b]).buffer;

                xhrs[0].respond(200, license);
                await flushPromises();

                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    data: { sessionToken, messageType: 'license-request' },
                    error: null
                }));
                expect(protectionModel.updateKeySession).toHaveBeenCalledWith(sessionToken, license);
            });

            it('lets the license response filters change the response before the key session is updated', async () => {
                const filteredLicense = new Uint8Array([0x0c]).buffer;
                const filter = vi.fn((response) => {
                    response.data = filteredLicense;
                    return Promise.resolve();
                });
                customParametersModel.registerLicenseResponseFilter(filter);
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                await sendKeyMessage(createKeyMessage());
                const license = new Uint8Array([0x0a, 0x0b]).buffer;

                xhrs[0].respond(200, license, { headers: 'X-License: v1\r\nX-Other: 2' });
                await flushPromises();

                expect(filter).toHaveBeenCalledWith(expect.objectContaining({
                    url: LICENSE_URL,
                    headers: { 'X-License': 'v1', 'X-Other': '2' }
                }));
                expect(protectionModel.updateKeySession).toHaveBeenCalledWith(sessionToken, filteredLicense);
            });

            it('sends the request and applies the license when the application model returns no filters', async () => {
                customParametersModel = {
                    getCertificateRequestFilters: () => undefined,
                    getCertificateResponseFilters: () => undefined,
                    getLicenseRequestFilters: () => undefined,
                    getLicenseResponseFilters: () => undefined
                };
                recreateUnderTest();
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                await sendKeyMessage(createKeyMessage());
                const license = new Uint8Array([0x0a]).buffer;

                xhrs[0].respond(200, license);
                await flushPromises();

                expect(protectionModel.updateKeySession).toHaveBeenCalledWith(sessionToken, license);
            });

            it('passes no response headers to the response filters when the XHR cannot list them', async () => {
                const filter = vi.fn(() => Promise.resolve());
                customParametersModel.registerLicenseResponseFilter(filter);
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                await sendKeyMessage(createKeyMessage());
                xhrs[0].getAllResponseHeaders = undefined;

                xhrs[0].respond(200, new Uint8Array([0x0a]).buffer);
                await flushPromises();

                expect(filter).toHaveBeenCalledWith(expect.objectContaining({ headers: {} }));
            });

            it('dispatches a licenser error when the response contains no license', async () => {
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                await sendKeyMessage(createKeyMessage());

                xhrs[0].respond(200, null, { statusText: 'OK' });
                await flushPromises();

                expect(protectionModel.updateKeySession).not.toHaveBeenCalled();
                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    data: { sessionToken, messageType: 'license-request' },
                    error: expect.objectContaining({
                        code: ProtectionErrors.MEDIA_KEY_MESSAGE_LICENSER_ERROR_CODE,
                        message: ProtectionErrors.MEDIA_KEY_MESSAGE_LICENSER_ERROR_MESSAGE + WIDEVINE +
                            ' update, XHR complete. status is "OK" (200), readyState is 4.  Response is NONE',
                        data: null
                    })
                }));
            });

            it('dispatches a licenser error with the server response when the server rejects the request', async () => {
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                await sendKeyMessage(createKeyMessage());
                const serverResponse = new TextEncoder().encode('access denied').buffer;

                xhrs[0].respond(403, serverResponse, { statusText: 'Forbidden' });
                await flushPromises();

                expect(protectionModel.updateKeySession).not.toHaveBeenCalled();
                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    data: { sessionToken, messageType: 'license-request' },
                    error: expect.objectContaining({
                        code: ProtectionErrors.MEDIA_KEY_MESSAGE_LICENSER_ERROR_CODE,
                        message: ProtectionErrors.MEDIA_KEY_MESSAGE_LICENSER_ERROR_MESSAGE + WIDEVINE +
                            ' update, XHR complete. status is "Forbidden" (403), readyState is 4.  Response is access denied',
                        data: { serverResponse, responseCode: 403, responseText: 'Forbidden' }
                    })
                }));
            });

            it('reports no response text when the rejecting server sends no status text', async () => {
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                await sendKeyMessage(createKeyMessage());
                const serverResponse = new TextEncoder().encode('denied').buffer;

                xhrs[0].respond(403, serverResponse);
                await flushPromises();

                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    error: expect.objectContaining({
                        data: { serverResponse, responseCode: 403, responseText: null }
                    })
                }));
            });

            [
                { title: 'fails', fail: (xhr) => xhr.fail() },
                { title: 'times out', fail: (xhr) => xhr.expire() }
            ].forEach(({ title, fail }) => {
                it(`dispatches a licenser error when the request ${title} and no retry is left`, async () => {
                    await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                    const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                    await sendKeyMessage(createKeyMessage());

                    fail(xhrs[0]);

                    expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                        data: { sessionToken, messageType: 'license-request' },
                        error: expect.objectContaining({
                            code: ProtectionErrors.MEDIA_KEY_MESSAGE_LICENSER_ERROR_CODE,
                            message: ProtectionErrors.MEDIA_KEY_MESSAGE_LICENSER_ERROR_MESSAGE + WIDEVINE +
                                ' update, XHR error. status is "" (0), readyState is 4'
                        })
                    }));
                });
            });

            it('dispatches a licenser error when the request is aborted', async () => {
                await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                await sendKeyMessage(createKeyMessage());

                xhrs[0].abort();

                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    data: { sessionToken, messageType: 'license-request' },
                    error: expect.objectContaining({
                        code: ProtectionErrors.MEDIA_KEY_MESSAGE_LICENSER_ERROR_CODE,
                        message: ProtectionErrors.MEDIA_KEY_MESSAGE_LICENSER_ERROR_MESSAGE + WIDEVINE +
                            ' update, XHR aborted. status is "" (0), readyState is 4'
                    })
                }));
            });

            describe('with retries', () => {
                beforeEach(() => {
                    vi.useFakeTimers();
                });

                it('retries a rejected request after the retry interval until no retry is left', async () => {
                    setRetries(HTTPRequest.LICENSE, 2, 100);
                    await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                    const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                    await sendKeyMessage(createKeyMessage());

                    for (let i = 0; i < 2; i++) {
                        xhrs[i].respond(500);
                        await vi.advanceTimersByTimeAsync(99);
                        expect(xhrs).toHaveLength(i + 1);
                        await vi.advanceTimersByTimeAsync(1);
                    }
                    expect(onLicenseRequestComplete).not.toHaveBeenCalled();
                    xhrs[2].respond(500, null, { statusText: 'Internal Server Error' });
                    await flushPromises();

                    expect(xhrs.map(({ url }) => url)).toEqual([LICENSE_URL, LICENSE_URL, LICENSE_URL]);
                    expect(onLicenseRequestComplete).toHaveBeenCalledOnce();
                    expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                        error: expect.objectContaining({ message: expect.stringContaining('(500)') })
                    }));
                });

                it('retries a failed request and applies the license of the retry', async () => {
                    setRetries(HTTPRequest.LICENSE, 1, 100);
                    await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                    const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                    await sendKeyMessage(createKeyMessage());
                    const license = new Uint8Array([0x0a]).buffer;

                    xhrs[0].expire();
                    await vi.advanceTimersByTimeAsync(100);
                    xhrs[1].respond(200, license);
                    await flushPromises();

                    expect(onLicenseRequestComplete).toHaveBeenCalledOnce();
                    expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({ error: null }));
                    expect(protectionModel.updateKeySession).toHaveBeenCalledWith(sessionToken, license);
                });

                it('retries a request 3 times every 1000 ms when the settings give no values', async () => {
                    setRetries(HTTPRequest.LICENSE, NaN, NaN);
                    await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                    const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                    await sendKeyMessage(createKeyMessage());

                    for (let i = 0; i < 3; i++) {
                        xhrs[i].fail();
                        await vi.advanceTimersByTimeAsync(999);
                        expect(xhrs).toHaveLength(i + 1);
                        await vi.advanceTimersByTimeAsync(1);
                    }
                    expect(onLicenseRequestComplete).not.toHaveBeenCalled();
                    xhrs[3].fail();

                    expect(xhrs).toHaveLength(4);
                    expect(onLicenseRequestComplete).toHaveBeenCalledOnce();
                });

                it('sends no retry after stop', async () => {
                    setRetries(HTTPRequest.LICENSE, 1, 100);
                    await selectWith({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                    await sendKeyMessage(createKeyMessage());
                    xhrs[0].respond(500);

                    protectionController.stop();
                    await vi.advanceTimersByTimeAsync(1000);

                    expect(xhrs).toHaveLength(1);
                });
            });

            describe('for ClearKey', () => {
                const CLEARKEY_MESSAGE = new TextEncoder().encode(JSON.stringify({ kids: ['a2V5LWlk'] })).buffer;

                beforeEach(() => {
                    sessionToken = createSessionToken({ initData: null });
                });

                it('updates the key session with the keys of the protection data without a license request', async () => {
                    await selectWith(
                        { [CLEARKEY]: { clearkeys: { 'a2V5LWlk': 'a2V5' } } },
                        [createContentProtection(CLEARKEY_SCHEME)]
                    );
                    const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);

                    await sendKeyMessage(createKeyMessage({ message: CLEARKEY_MESSAGE }));

                    expect(xhrs).toHaveLength(0);
                    expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                        data: { sessionToken, messageType: 'license-request' },
                        error: null
                    }));
                    expect(protectionModel.updateKeySession).toHaveBeenCalledWith(
                        sessionToken,
                        expect.objectContaining({ keyPairs: [new KeyPair('a2V5LWlk', 'a2V5')] })
                    );
                });

                it('requests the keys from the license server when the protection data has none', async () => {
                    await selectWith(
                        { [CLEARKEY]: { serverURL: LICENSE_URL } },
                        [createContentProtection(CLEARKEY_SCHEME)]
                    );

                    await sendKeyMessage(createKeyMessage({ message: CLEARKEY_MESSAGE }));
                    xhrs[0].respond(200, { keys: [{ kid: 'a2V5LWlk', k: 'a2V5' }] });
                    await flushPromises();

                    expect(xhrs[0]).toMatchObject({
                        url: LICENSE_URL,
                        responseType: 'json',
                        requestHeaders: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ kids: ['a2V5LWlk'] })
                    });
                    expect(protectionModel.updateKeySession).toHaveBeenCalledWith(
                        sessionToken,
                        expect.objectContaining({ keyPairs: [new KeyPair('a2V5LWlk', 'a2V5')] })
                    );
                });

                it('requests the keys from the license server of the manifest without looking into the PSSH', async () => {
                    const contentProtection = [createContentProtection(CLEARKEY_SCHEME, null, {
                        laUrl: { __prefix: 'clearkey', __text: 'https://clearkey.example.com/' }
                    })];
                    await selectWith(undefined, contentProtection);

                    await sendKeyMessage(createKeyMessage({ message: CLEARKEY_MESSAGE }));

                    expect(xhrs.map(({ url }) => url)).toEqual(['https://clearkey.example.com/']);
                });

                it('uses no license server of the key message', async () => {
                    await selectWith(undefined, [createContentProtection(CLEARKEY_SCHEME)]);
                    const keyMessage = createKeyMessage({ message: CLEARKEY_MESSAGE });
                    keyMessage.laURL = 'https://cdm.example.com/';

                    await sendKeyMessage(keyMessage);

                    expect(xhrs).toHaveLength(0);
                });
            });
        });

        describe('on a needkey event', () => {
            beforeEach(() => {
                protectionController.setMediaElement({});
            });

            it('selects the key system of the PSSH and creates a key session with it', async () => {
                const onKeySystemSelected = listen(ProtectionEvents.KEY_SYSTEM_SELECTED);
                protectionController.initializeForMedia(createMediaInfo());

                triggerNeedKey(WIDEVINE_PSSH.buffer);
                await flushPromises();

                expect(onKeySystemSelected).toHaveBeenCalledOnce();
                expect(protectionModel.createKeySession).toHaveBeenCalledOnce();
                expect(bytesOf(protectionModel.createKeySession.mock.calls[0][0].initData)).toEqual(WIDEVINE_PSSH);
            });

            it('accepts init data as a typed array', async () => {
                protectionController.initializeForMedia(createMediaInfo());

                triggerNeedKey(new Uint8Array(WIDEVINE_PSSH));
                await flushPromises();

                expect(bytesOf(protectionModel.createKeySession.mock.calls[0][0].initData)).toEqual(WIDEVINE_PSSH);
            });

            it('reads only the bytes of a typed array that is a view on a part of its buffer', async () => {
                protectionController.initializeForMedia(createMediaInfo());
                const buffer = new Uint8Array(WIDEVINE_PSSH.length + 8).fill(0xee);
                buffer.set(WIDEVINE_PSSH, 4);

                triggerNeedKey(buffer.subarray(4, 4 + WIDEVINE_PSSH.length));
                await flushPromises();

                expect(bytesOf(protectionModel.createKeySession.mock.calls[0][0].initData)).toEqual(WIDEVINE_PSSH);
            });

            [
                {
                    title: 'ignoreEmeEncryptedEvent is set',
                    arrange: () => settings.update({ streaming: { protection: { ignoreEmeEncryptedEvent: true } } }),
                    initData: WIDEVINE_PSSH.buffer,
                    initDataType: 'cenc'
                },
                { title: 'the init data type is keyids', initData: WIDEVINE_PSSH.buffer, initDataType: 'keyids' },
                { title: 'the init data type is webm', initData: WIDEVINE_PSSH.buffer, initDataType: 'webm' },
                { title: 'no PSSH is of a supported key system', initData: UNKNOWN_PSSH.buffer, initDataType: 'cenc' },
                {
                    title: 'the media element was removed',
                    arrange: () => protectionController.setMediaElement(null),
                    initData: WIDEVINE_PSSH.buffer,
                    initDataType: 'cenc'
                }
            ].forEach(({ title, arrange, initData, initDataType }) => {
                it(`ignores the event when ${title}`, async () => {
                    if (arrange) {
                        arrange();
                    }
                    protectionController.initializeForMedia(createMediaInfo());

                    triggerNeedKey(initData, initDataType);
                    await flushPromises();

                    expect(protectionModel.requestKeySystemAccess).not.toHaveBeenCalled();
                });
            });

            it('ignores init data that already has a key session and creates one for new init data', async () => {
                protectionController.initializeForMedia(createMediaInfo());
                triggerNeedKey(WIDEVINE_PSSH.buffer);
                await flushPromises();

                triggerNeedKey(WIDEVINE_PSSH.buffer);
                triggerNeedKey(OTHER_WIDEVINE_PSSH.buffer);
                await flushPromises();

                expect(protectionModel.requestKeySystemAccess).toHaveBeenCalledOnce();
                expect(protectionModel.createKeySession).toHaveBeenCalledTimes(2);
                const [secondKeySystemMetadata] = protectionModel.createKeySession.mock.calls[1];
                expect(bytesOf(secondKeySystemMetadata.initData)).toEqual(OTHER_WIDEVINE_PSSH);
            });

            it('dispatches KEY_SYSTEM_SELECTED with an error when key system access is denied', async () => {
                protectionModel.requestKeySystemAccess.mockRejectedValue({ error: 'no CDM' });
                const onKeySystemSelected = listen(ProtectionEvents.KEY_SYSTEM_SELECTED);
                protectionController.initializeForMedia(createMediaInfo());

                triggerNeedKey(WIDEVINE_PSSH.buffer);
                await flushPromises();

                expect(onKeySystemSelected).toHaveBeenCalledWith(expect.objectContaining({
                    data: null,
                    error: expect.objectContaining({
                        code: ProtectionErrors.KEY_SYSTEM_ACCESS_DENIED_ERROR_CODE,
                        message: ProtectionErrors.KEY_SYSTEM_ACCESS_DENIED_ERROR_MESSAGE +
                            'Error selecting key system! -- no CDM'
                    })
                }));
            });

            describe('before initializeForMedia', () => {
                beforeEach(() => {
                    vi.useFakeTimers();
                });

                it('handles the event 500 ms later when the media has been initialized by then', async () => {
                    triggerNeedKey(WIDEVINE_PSSH.buffer);
                    protectionController.initializeForMedia(createMediaInfo());
                    await flushPromises();
                    expect(protectionModel.requestKeySystemAccess).not.toHaveBeenCalled();

                    await vi.advanceTimersByTimeAsync(500);

                    expect(protectionModel.requestKeySystemAccess).toHaveBeenCalledOnce();
                    const [configurations] = protectionModel.requestKeySystemAccess.mock.calls[0];
                    expect(configurations[0].configs[0].videoCapabilities).toEqual([new MediaCapability(VIDEO_CODEC, '')]);
                });

                it('handles the event without media after 4 retries of 500 ms', async () => {
                    triggerNeedKey(WIDEVINE_PSSH.buffer);

                    await vi.advanceTimersByTimeAsync(1999);
                    expect(protectionModel.requestKeySystemAccess).not.toHaveBeenCalled();
                    await vi.advanceTimersByTimeAsync(1);

                    expect(protectionModel.requestKeySystemAccess).toHaveBeenCalledOnce();
                    const [configurations] = protectionModel.requestKeySystemAccess.mock.calls[0];
                    expect(configurations[0].configs[0].videoCapabilities).toBeUndefined();
                });

                it('drops the pending retries on reset', async () => {
                    triggerNeedKey(WIDEVINE_PSSH.buffer);

                    protectionController.reset();
                    await vi.advanceTimersByTimeAsync(5000);

                    expect(protectionModel.requestKeySystemAccess).not.toHaveBeenCalled();
                });
            });
        });

        describe('setMediaElement', () => {
            it('passes the element to the protection model', () => {
                const element = {};

                protectionController.setMediaElement(element);

                expect(protectionModel.setMediaElement).toHaveBeenCalledWith(element);
            });

            it('detaches the protection model from the element for null', () => {
                protectionController.setMediaElement(null);

                expect(protectionModel.setMediaElement).toHaveBeenCalledWith(null);
            });

            it('ignores undefined', async () => {
                protectionController.setMediaElement(undefined);
                protectionController.initializeForMedia(createMediaInfo());
                triggerNeedKey(WIDEVINE_PSSH.buffer);
                await flushPromises();

                expect(protectionModel.setMediaElement).not.toHaveBeenCalled();
                expect(protectionModel.requestKeySystemAccess).not.toHaveBeenCalled();
            });
        });

        describe('session delegation', () => {
            [
                { method: 'loadKeySession', argument: { sessionId: 'stored-session-id' } },
                { method: 'removeKeySession', argument: createSessionToken() },
                { method: 'closeKeySession', argument: createSessionToken() }
            ].forEach(({ method, argument }) => {
                it(`passes ${method} to the protection model`, () => {
                    protectionController[method](argument);

                    expect(protectionModel[method]).toHaveBeenCalledWith(argument);
                });
            });

            it('returns the result of the protection model from setServerCertificate', () => {
                const result = Promise.resolve();
                protectionModel.setServerCertificate.mockReturnValue(result);

                expect(protectionController.setServerCertificate(new ArrayBuffer(1))).toBe(result);
            });
        });

        describe('getKeySystems and setKeySystems', () => {
            it('returns the key systems of the ProtectionKeyController', () => {
                expect(protectionController.getKeySystems()).toBe(protectionKeyController.getKeySystems());
            });

            it('passes new key systems to the ProtectionKeyController', () => {
                const keySystems = [getKeySystem(WIDEVINE)];

                protectionController.setKeySystems(keySystems);

                expect(protectionKeyController.getKeySystems()).toEqual(keySystems);
            });
        });

        describe('stop', () => {
            it('stops the protection model', () => {
                protectionController.stop();

                expect(protectionModel.stop).toHaveBeenCalledOnce();
            });

            it('aborts a pending license request', async () => {
                protectionController.setProtectionData({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                await selectKeySystem();
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                await sendKeyMessage(new KeyMessage(createSessionToken(), LICENSE_CHALLENGE));

                protectionController.stop();

                expect(xhrs[0].abort).toHaveBeenCalledOnce();
                // Current behaviour, not the intended one (#5260): _abortLicenseRequest clears onloadend, onerror and
                // onprogress to ignore the aborted request, but onabort stays set and reports a licenser error
                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    error: expect.objectContaining({ code: ProtectionErrors.MEDIA_KEY_MESSAGE_LICENSER_ERROR_CODE })
                }));
            });

            it('does not stop the protection model again after reset', () => {
                protectionController.reset();

                protectionController.stop();

                expect(protectionModel.stop).not.toHaveBeenCalled();
            });

            it('aborts a license request only once', async () => {
                protectionController.setProtectionData({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                await selectKeySystem();
                await sendKeyMessage(new KeyMessage(createSessionToken(), LICENSE_CHALLENGE));

                protectionController.stop();
                protectionController.stop();

                expect(xhrs[0].abort).toHaveBeenCalledOnce();
            });
        });

        describe('reset', () => {
            it('detaches and resets the protection model', () => {
                protectionController.reset();

                expect(protectionModel.setMediaElement).toHaveBeenCalledWith(null);
                expect(protectionModel.reset).toHaveBeenCalledOnce();
            });

            it('stops handling key messages', async () => {
                const onKeyMessage = listen(ProtectionEvents.KEY_MESSAGE);

                protectionController.reset();
                await sendKeyMessage(new KeyMessage(createSessionToken(), LICENSE_CHALLENGE));

                expect(onKeyMessage).not.toHaveBeenCalled();
            });

            it('forgets the initialized media', async () => {
                protectionController.initializeForMedia(createMediaInfo());

                protectionController.reset();
                protectionController.handleKeySystemFromManifest();
                await flushPromises();

                expect(protectionModel.requestKeySystemAccess).not.toHaveBeenCalled();
            });

            it('ignores a license response that arrives after reset', async () => {
                protectionController.setProtectionData({ [WIDEVINE]: { serverURL: LICENSE_URL } });
                await selectKeySystem();
                await sendKeyMessage(new KeyMessage(createSessionToken(), LICENSE_CHALLENGE));
                const onLicenseRequestComplete = listen(ProtectionEvents.LICENSE_REQUEST_COMPLETE);
                protectionController.reset();
                onLicenseRequestComplete.mockClear();

                xhrs[0].respond(200, new ArrayBuffer(4));
                await flushPromises();

                expect(protectionModel.updateKeySession).not.toHaveBeenCalled();
                expect(onLicenseRequestComplete).not.toHaveBeenCalled();
            });

            it('throws when called a second time', () => {
                protectionController.reset();

                // Current behaviour, not the intended one (#5259): reset sets protectionModel to null and the second
                // reset calls setMediaElement(null), which has no null check
                expect(() => protectionController.reset()).toThrow(TypeError);
            });
        });

        describe('key statuses', () => {
            // 16 byte key ids and their hex representation, which is the key of the key status map
            const KEY_ID_A = new Uint8Array(uuidToBytes(KEY_ID));
            const KEY_ID_A_HEX = KEY_ID.replace(/-/g, '');
            const KEY_ID_B = new Uint8Array(uuidToBytes(OTHER_KEY_ID));
            const KEY_ID_B_HEX = OTHER_KEY_ID.replace(/-/g, '');

            function updateKeyStatuses(parsedKeyStatuses, sessionToken = createSessionToken()) {
                protectionController.updateKeyStatusesMap({ sessionToken, parsedKeyStatuses });
            }

            describe('updateKeyStatusesMap', () => {
                it('dispatches KEY_STATUSES_MAP_UPDATED with the status per hex key id', () => {
                    const onKeyStatusesMapUpdated = listen(ProtectionEvents.KEY_STATUSES_MAP_UPDATED);
                    const sessionToken = createSessionToken();

                    updateKeyStatuses([
                        { keyId: KEY_ID_A, status: 'usable' },
                        { keyId: KEY_ID_B.buffer, status: 'expired' },
                        // Entries without key id are skipped
                        { keyId: new Uint8Array(0), status: 'usable' }
                    ], sessionToken);

                    expect(onKeyStatusesMapUpdated).toHaveBeenCalledOnce();
                    const [{ keyStatusMap }] = onKeyStatusesMapUpdated.mock.calls[0];
                    expect([...keyStatusMap.entries()]).toEqual([[KEY_ID_A_HEX, 'usable'], [KEY_ID_B_HEX, 'expired']]);
                    expect(sessionToken.hasTriggeredKeyStatusMapUpdate).toBe(true);
                });

                [
                    { title: 'no event', event: undefined },
                    { title: 'no session token', event: { parsedKeyStatuses: [] } },
                    { title: 'no key statuses', event: { sessionToken: createSessionToken() } }
                ].forEach(({ title, event }) => {
                    it(`does nothing for ${title}`, () => {
                        const onKeyStatusesMapUpdated = listen(ProtectionEvents.KEY_STATUSES_MAP_UPDATED);

                        protectionController.updateKeyStatusesMap(event);

                        expect(onKeyStatusesMapUpdated).not.toHaveBeenCalled();
                    });
                });

                [
                    // Edge reports PlayReady key ids with the first three fields in little endian
                    { browser: 'edge', keySystem: PLAYREADY, expectedKey: KEY_ID_A_HEX },
                    { browser: 'chrome', keySystem: PLAYREADY, expectedKey: '67452301ab89efcdfedcba9876543210' },
                    { browser: 'edge', keySystem: WIDEVINE, expectedKey: '67452301ab89efcdfedcba9876543210' }
                ].forEach(({ browser, keySystem, expectedKey }) => {
                    it(`stores the key id as ${expectedKey} for ${keySystem} on ${browser}`, async () => {
                        vi.spyOn(Utils, 'parseUserAgent').mockReturnValue({ browser: { name: browser } });
                        const scheme = keySystem === PLAYREADY ? PLAYREADY_SCHEME : WIDEVINE_SCHEME;
                        const pssh = keySystem === PLAYREADY ? PLAYREADY_PSSH : WIDEVINE_PSSH;
                        const contentProtection = [createContentProtection(scheme, pssh)];
                        await selectKeySystem([createMediaInfo({ contentProtection })]);
                        const onKeyStatusesMapUpdated = listen(ProtectionEvents.KEY_STATUSES_MAP_UPDATED);
                        // KEY_ID with its first three fields in little endian
                        const littleEndianKeyId = new Uint8Array([
                            0x67, 0x45, 0x23, 0x01, 0xab, 0x89, 0xef, 0xcd, ...uuidToBytes(KEY_ID).slice(8)
                        ]);

                        updateKeyStatuses([{ keyId: littleEndianKeyId, status: 'usable' }]);

                        const [{ keyStatusMap }] = onKeyStatusesMapUpdated.mock.calls[0];
                        expect([...keyStatusMap.keys()]).toEqual([expectedKey]);
                    });
                });

                it('logs the error and dispatches nothing on Edge before a key system is selected', () => {
                    vi.spyOn(Utils, 'parseUserAgent').mockReturnValue({ browser: { name: 'Edge' } });
                    const onKeyStatusesMapUpdated = listen(ProtectionEvents.KEY_STATUSES_MAP_UPDATED);

                    updateKeyStatuses([{ keyId: KEY_ID_A, status: 'usable' }]);

                    // A session reports key statuses only after a key system was selected, so selectedKeySystem is
                    // null here only in this test. It covers the catch block of updateKeyStatusesMap
                    expect(logger.error).toHaveBeenCalledWith(expect.any(TypeError));
                    expect(onKeyStatusesMapUpdated).not.toHaveBeenCalled();
                });
            });

            describe('areKeyIdsUsable and areKeyIdsExpired', () => {
                [
                    {
                        title: 'no key ids are given',
                        statuses: [],
                        keyIds: [],
                        usable: true,
                        expired: false
                    },
                    {
                        title: 'all keys are usable',
                        statuses: [['A', 'usable'], ['B', 'usable']],
                        keyIds: ['A', 'B'],
                        usable: true,
                        expired: false
                    },
                    {
                        title: 'the key has an internal error',
                        statuses: [['A', 'internal-error']],
                        keyIds: ['A'],
                        usable: false,
                        expired: false
                    },
                    {
                        title: 'the output of the key is restricted',
                        statuses: [['A', 'output-restricted']],
                        keyIds: ['A'],
                        usable: false,
                        expired: false
                    },
                    {
                        title: 'one of the keys is usable',
                        statuses: [['A', 'output-restricted'], ['B', 'usable']],
                        keyIds: ['A', 'B'],
                        usable: true,
                        expired: false
                    },
                    {
                        title: 'all keys are expired',
                        statuses: [['A', 'expired'], ['B', 'expired']],
                        keyIds: ['A', 'B'],
                        usable: true,
                        expired: true
                    },
                    {
                        title: 'one of the keys is expired',
                        statuses: [['A', 'expired'], ['B', 'usable']],
                        keyIds: ['A', 'B'],
                        usable: true,
                        expired: false
                    }
                ].forEach(({ title, statuses, keyIds, usable, expired }) => {
                    it(`returns ${usable} and ${expired} when ${title}`, () => {
                        const keyIdBytes = { A: KEY_ID_A, B: KEY_ID_B };
                        const keyIdHex = { A: KEY_ID_A_HEX, B: KEY_ID_B_HEX };
                        updateKeyStatuses(statuses.map(([keyId, status]) => ({ keyId: keyIdBytes[keyId], status })));
                        const normalizedKeyIds = new Set(keyIds.map((keyId) => keyIdHex[keyId]));

                        expect(protectionController.areKeyIdsUsable(normalizedKeyIds)).toBe(usable);
                        expect(protectionController.areKeyIdsExpired(normalizedKeyIds)).toBe(expired);
                    });
                });

                describe('when a key id has no status yet', () => {
                    beforeEach(() => {
                        // Only key B has a status, key A is asked for
                        updateKeyStatuses([{ keyId: KEY_ID_B, status: 'usable' }]);
                    });

                    [
                        {
                            title: 'its session has not reported key statuses yet',
                            sessionTokens: [{ normalizedKeyId: KEY_ID_A_HEX, hasTriggeredKeyStatusMapUpdate: false }],
                            usable: true
                        },
                        {
                            title: 'no session is known for it',
                            sessionTokens: [{ normalizedKeyId: KEY_ID_B_HEX, hasTriggeredKeyStatusMapUpdate: true }],
                            usable: true
                        },
                        {
                            title: 'its session has reported key statuses without it',
                            sessionTokens: [{ normalizedKeyId: KEY_ID_A_HEX, hasTriggeredKeyStatusMapUpdate: true }],
                            usable: false
                        },
                        {
                            title: 'there are no sessions',
                            sessionTokens: [],
                            usable: false
                        },
                        {
                            title: 'its session has reported key statuses without it, but ignoreKeyStatuses is set',
                            ignoreKeyStatuses: true,
                            sessionTokens: [{ normalizedKeyId: KEY_ID_A_HEX, hasTriggeredKeyStatusMapUpdate: true }],
                            usable: true
                        }
                    ].forEach(({ title, ignoreKeyStatuses, sessionTokens, usable }) => {
                        it(`returns ${usable} from areKeyIdsUsable when ${title}`, () => {
                            settings.update({ streaming: { protection: { ignoreKeyStatuses: !!ignoreKeyStatuses } } });
                            protectionModel.getSessionTokens.mockReturnValue(sessionTokens);

                            expect(protectionController.areKeyIdsUsable(new Set([KEY_ID_A_HEX]))).toBe(usable);
                            expect(protectionController.areKeyIdsExpired(new Set([KEY_ID_A_HEX]))).toBe(false);
                        });
                    });
                });

                it('checks the key statuses although ignoreKeyStatuses is set when all keys have a status', () => {
                    settings.update({ streaming: { protection: { ignoreKeyStatuses: true } } });
                    updateKeyStatuses([{ keyId: KEY_ID_A, status: 'output-restricted' }]);

                    const usable = protectionController.areKeyIdsUsable(new Set([KEY_ID_A_HEX]));

                    // Current behaviour, not the intended one (#5260): _shouldCheckKeyStatusMap returns true before it
                    // reads ignoreKeyStatuses when every key id has a status, so the setting has no effect then
                    expect(usable).toBe(false);
                });

                it('logs the error and treats the keys as usable and not expired when the check fails', () => {
                    protectionModel.getSessionTokens.mockImplementation(() => {
                        throw new Error('no sessions');
                    });

                    expect(protectionController.areKeyIdsUsable(new Set([KEY_ID_A_HEX]))).toBe(true);
                    expect(protectionController.areKeyIdsExpired(new Set([KEY_ID_A_HEX]))).toBe(false);
                    expect(logger.error).toHaveBeenCalledTimes(2);
                });
            });
        });
    });

    describe('CMCD integration', () => {
        // ProtectionController passes each license request to CmcdController.applyCmcdToRequest in
        // _doLicenseRequest. This checks the contract of that call for a license request.
        it('leaves a license request unchanged in CmcdController.applyCmcdToRequest before CMCD is initialized', () => {
            const realCmcdController = CmcdController(context).getInstance();
            const request = {
                url: 'http://license-server.com',
                type: HTTPRequest.LICENSE,
                method: 'POST',
                headers: {}
            };

            const applied = realCmcdController.applyCmcdToRequest(request);

            expect(applied).toBe(false);
            expect(request).toEqual({
                url: 'http://license-server.com',
                type: HTTPRequest.LICENSE,
                method: 'POST',
                headers: {}
            });
        });
    });
});
