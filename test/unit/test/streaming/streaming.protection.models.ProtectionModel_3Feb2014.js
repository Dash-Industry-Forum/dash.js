import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import ProtectionModel_3Feb2014 from '../../../../src/streaming/protection/models/ProtectionModel_3Feb2014.js';
import ProtectionKeyController from '../../../../src/streaming/protection/controllers/ProtectionKeyController.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import ProtectionErrors from '../../../../src/streaming/protection/errors/ProtectionErrors.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import KeySystemAccess from '../../../../src/streaming/protection/vo/KeySystemAccess.js';
import KeySystemConfiguration from '../../../../src/streaming/protection/vo/KeySystemConfiguration.js';
import NeedKey from '../../../../src/streaming/protection/vo/NeedKey.js';
import KeyMessage from '../../../../src/streaming/protection/vo/KeyMessage.js';
import DashJSError from '../../../../src/streaming/vo/DashJSError.js';
import EventBus from '../../../../src/core/EventBus.js';

// The MS-prefixed (IE11) entry of APIS_ProtectionModel_3Feb2014 in src/streaming/protection/Protection.js
const API = {
    setMediaKeys: 'msSetMediaKeys',
    MediaKeys: 'MSMediaKeys',
    release: 'close',
    needkey: 'msneedkey',
    error: 'mskeyerror',
    message: 'mskeymessage',
    ready: 'mskeyadded',
    close: 'mskeyclose'
};

const WIDEVINE = ProtectionConstants.WIDEVINE_KEYSTEM_STRING;
const PLAYREADY = ProtectionConstants.PLAYREADY_KEYSTEM_STRING;
const CLEARKEY = ProtectionConstants.CLEARKEY_KEYSTEM_STRING;
const VIDEO_TYPE = 'video/mp4;codecs="avc1.4d401f"';
const AUDIO_TYPE = 'audio/mp4;codecs="mp4a.40.2"';
const UNSUPPORTED_TYPE = 'video/webm;codecs="vp9"';

// A typed array that is a view on a part of a larger buffer, with other bytes before and after it
function partOfLargerBuffer(bytes) {
    const buffer = new Uint8Array(bytes.length + 4).fill(0xee);
    buffer.set(bytes, 2);
    return buffer.subarray(2, 2 + bytes.length);
}

function fire(target, type, properties = {}) {
    target.dispatchEvent(Object.assign(new Event(type), properties));
}

describe('ProtectionModel_3Feb2014', () => {
    let context;
    let eventBus;
    let protectionKeyController;
    let logger;
    let supportedTypes;
    let mediaKeysError;
    let createdMediaKeys;
    let sessionCount;
    let protectionModel;

    // A MediaKeySession of the 3 Feb 2014 draft: an event target with update() and close()
    class FakeKeySession extends EventTarget {
        constructor(contentType, initData, cdmData) {
            super();
            this.contentType = contentType;
            this.initData = initData;
            this.cdmData = cdmData;
            this.sessionId = `session-${++sessionCount}`;
            this.update = vi.fn();
            this.close = vi.fn();
        }
    }

    // Stands in for window.MSMediaKeys
    class FakeMediaKeys {
        constructor(systemString) {
            if (mediaKeysError) {
                throw mediaKeysError;
            }
            this.systemString = systemString;
            this.sessions = [];
            createdMediaKeys.push(this);
        }

        createSession(contentType, initData, cdmData) {
            const session = new FakeKeySession(contentType, initData, cdmData);
            this.sessions.push(session);
            return session;
        }
    }

    function createVideoElement(readyState = 1) {
        const videoElement = new EventTarget();
        videoElement.readyState = readyState;
        videoElement[API.setMediaKeys] = vi.fn();
        return videoElement;
    }

    function createUnderTest() {
        return ProtectionModel_3Feb2014(context).create({
            eventBus,
            events: ProtectionEvents,
            debug: { getLogger: () => logger },
            api: API
        });
    }

    function listen(event) {
        const handler = vi.fn();
        eventBus.on(event, handler);
        return handler;
    }

    function ksConfiguration(systemString, configs) {
        return { ks: protectionKeyController.getKeySystemBySystemString(systemString), configs };
    }

    function keySystemAccess(systemString, { audio, video } = { video: [{ contentType: VIDEO_TYPE }] }) {
        const keySystem = protectionKeyController.getKeySystemBySystemString(systemString);
        return new KeySystemAccess(keySystem, new KeySystemConfiguration(audio, video));
    }

    function createSession(ksInfo = { initData: new Uint8Array([1, 2, 3]).buffer, keyId: 'Key-1' }) {
        const onCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);
        protectionModel.createKeySession(ksInfo);
        eventBus.off(ProtectionEvents.KEY_SESSION_CREATED, onCreated);
        return onCreated.mock.calls[0][0].data;
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() };
        protectionKeyController = ProtectionKeyController(context).getInstance();
        protectionKeyController.setConfig({ debug: { getLogger: () => logger } });
        protectionKeyController.initialize();
        supportedTypes = [`${WIDEVINE} ${VIDEO_TYPE}`, `${WIDEVINE} ${AUDIO_TYPE}`];
        mediaKeysError = null;
        createdMediaKeys = [];
        sessionCount = 0;
        FakeMediaKeys.isTypeSupported = vi.fn((systemString, contentType) => {
            return supportedTypes.includes(`${systemString} ${contentType}`);
        });
        vi.stubGlobal(API.MediaKeys, FakeMediaKeys);
        protectionModel = createUnderTest();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    describe('requestKeySystemAccess', () => {
        it('resolves with and dispatches the supported capabilities of the first supported configuration', async () => {
            const onComplete = listen(ProtectionEvents.KEY_SYSTEM_ACCESS_COMPLETE);
            const video = { contentType: VIDEO_TYPE };
            const audio = { contentType: AUDIO_TYPE };

            const result = await protectionModel.requestKeySystemAccess([
                ksConfiguration(WIDEVINE, [{ audioCapabilities: [audio], videoCapabilities: [video] }])
            ]);

            expect(result.data).toBeInstanceOf(KeySystemAccess);
            expect(result.data.keySystem).toBe(protectionKeyController.getKeySystemBySystemString(WIDEVINE));
            expect(result.data.ksConfiguration.audioCapabilities).toEqual([audio]);
            expect(result.data.ksConfiguration.videoCapabilities).toEqual([video]);
            expect(onComplete).toHaveBeenCalledOnce();
            expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ data: result.data }));
            expect(FakeMediaKeys.isTypeSupported).toHaveBeenCalledWith(WIDEVINE, VIDEO_TYPE);
            expect(FakeMediaKeys.isTypeSupported).toHaveBeenCalledWith(WIDEVINE, AUDIO_TYPE);
        });

        it('keeps only the supported capabilities when a configuration mixes supported and unsupported ones', async () => {
            const supported = { contentType: VIDEO_TYPE };

            const result = await protectionModel.requestKeySystemAccess([
                ksConfiguration(WIDEVINE, [{ videoCapabilities: [{ contentType: UNSUPPORTED_TYPE }, supported] }])
            ]);

            expect(result.data.ksConfiguration.videoCapabilities).toEqual([supported]);
            expect(result.data.ksConfiguration.audioCapabilities).toBeUndefined();
        });

        it('resolves with audio capabilities only when the configuration requests audio only', async () => {
            const audio = { contentType: AUDIO_TYPE };

            const result = await protectionModel.requestKeySystemAccess([
                ksConfiguration(WIDEVINE, [{ audioCapabilities: [audio], videoCapabilities: [] }])
            ]);

            expect(result.data.ksConfiguration.audioCapabilities).toEqual([audio]);
            expect(result.data.ksConfiguration.videoCapabilities).toBeUndefined();
        });

        it('uses the next key system when no configuration of the first one is supported', async () => {
            const onComplete = listen(ProtectionEvents.KEY_SYSTEM_ACCESS_COMPLETE);
            const configs = [{ videoCapabilities: [{ contentType: VIDEO_TYPE }] }];

            const result = await protectionModel.requestKeySystemAccess([
                ksConfiguration(PLAYREADY, configs),
                ksConfiguration(WIDEVINE, configs)
            ]);

            expect(result.data.keySystem.systemString).toBe(WIDEVINE);
            expect(FakeMediaKeys.isTypeSupported).toHaveBeenCalledWith(PLAYREADY, VIDEO_TYPE);
            expect(onComplete).toHaveBeenCalledOnce();
        });

        it('stops at the first supported configuration', async () => {
            const first = { contentType: VIDEO_TYPE };

            const result = await protectionModel.requestKeySystemAccess([
                ksConfiguration(WIDEVINE, [
                    { videoCapabilities: [first] },
                    { audioCapabilities: [{ contentType: AUDIO_TYPE }] }
                ])
            ]);

            expect(result.data.ksConfiguration.videoCapabilities).toEqual([first]);
            expect(FakeMediaKeys.isTypeSupported).not.toHaveBeenCalledWith(WIDEVINE, AUDIO_TYPE);
        });

        [
            { name: 'no key system is requested', ksConfigurations: () => [] },
            { name: 'the configuration has no capabilities', ksConfigurations: () => [ksConfiguration(WIDEVINE, [{}])] },
            {
                name: 'the capability lists are empty',
                ksConfigurations: () => [ksConfiguration(WIDEVINE, [{ audioCapabilities: [], videoCapabilities: [] }])]
            },
            {
                name: 'the requested audio is not supported although the video is',
                ksConfigurations: () => [ksConfiguration(WIDEVINE, [{
                    audioCapabilities: [{ contentType: 'audio/unsupported' }],
                    videoCapabilities: [{ contentType: VIDEO_TYPE }]
                }])]
            },
            {
                name: 'the requested video is not supported although the audio is',
                ksConfigurations: () => [ksConfiguration(WIDEVINE, [{
                    audioCapabilities: [{ contentType: AUDIO_TYPE }],
                    videoCapabilities: [{ contentType: UNSUPPORTED_TYPE }]
                }])]
            }
        ].forEach(({ name, ksConfigurations }) => {
            it(`rejects and dispatches an access error when ${name}`, async () => {
                const onComplete = listen(ProtectionEvents.KEY_SYSTEM_ACCESS_COMPLETE);
                const error = 'Key system access denied! -- No valid audio/video content configurations detected!';

                const result = protectionModel.requestKeySystemAccess(ksConfigurations());

                await expect(result).rejects.toEqual({ error });
                expect(onComplete).toHaveBeenCalledOnce();
                expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ error }));
            });
        });

        it('rejects a supported audio-only configuration that follows an unsupported video configuration', async () => {
            const result = protectionModel.requestKeySystemAccess([
                ksConfiguration(WIDEVINE, [
                    { videoCapabilities: [{ contentType: UNSUPPORTED_TYPE }] },
                    { audioCapabilities: [{ contentType: AUDIO_TYPE }] }
                ])
            ]);

            // Current behaviour, not the intended one (#5255): supportedVideo = [] of the first config leaks into
            // the second one
            await expect(result).rejects.toEqual(expect.objectContaining({ error: expect.any(String) }));
        });
    });

    describe('selectKeySystem', () => {
        it('creates the MediaKeys for the key system and resolves with the key system', async () => {
            const access = keySystemAccess(WIDEVINE);

            const keySystem = await protectionModel.selectKeySystem(access);

            expect(keySystem).toBe(access.keySystem);
            expect(createdMediaKeys).toHaveLength(1);
            expect(createdMediaKeys[0].systemString).toBe(WIDEVINE);
            expect(access.mediaKeys).toBe(createdMediaKeys[0]);
        });

        it('sets the MediaKeys on an attached element that has metadata', async () => {
            const onSelected = listen(ProtectionEvents.VIDEO_ELEMENT_SELECTED);
            const videoElement = createVideoElement(1);
            protectionModel.setMediaElement(videoElement);

            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));

            expect(videoElement.msSetMediaKeys).toHaveBeenCalledOnce();
            expect(videoElement.msSetMediaKeys).toHaveBeenCalledWith(createdMediaKeys[0]);
            expect(onSelected).toHaveBeenCalledOnce();
        });

        it('does not set MediaKeys when no element is attached', async () => {
            const onSelected = listen(ProtectionEvents.VIDEO_ELEMENT_SELECTED);

            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));

            expect(onSelected).not.toHaveBeenCalled();
        });

        it('rejects with an error naming the previous key system when creating MediaKeys fails after a selection', async () => {
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));
            mediaKeysError = new Error('not supported');

            const result = protectionModel.selectKeySystem(keySystemAccess(PLAYREADY));

            // Current behaviour, not the intended one (#5255): the message names the old key system, not the
            // failing one
            await expect(result).rejects.toEqual({
                error: `Error selecting keys system (${WIDEVINE})! Could not create MediaKeys -- TODO`
            });
        });

        it('rejects with a TypeError when creating MediaKeys fails before any selection', async () => {
            mediaKeysError = new Error('not supported');

            const result = protectionModel.selectKeySystem(keySystemAccess(PLAYREADY));

            // Current behaviour, not the intended one (#5255): the catch block reads keySystem.systemString of null
            await expect(result).rejects.toBeInstanceOf(TypeError);
        });
    });

    describe('setMediaElement', () => {
        [
            { name: 'a typed array', toInitData: (bytes) => bytes },
            { name: 'a typed array that is a view on a part of its buffer', toInitData: partOfLargerBuffer },
            { name: 'an ArrayBuffer', toInitData: (bytes) => bytes.buffer }
        ].forEach(({ name, toInitData }) => {
            it(`dispatches NEED_KEY with the cenc init data when the element fires needkey with ${name}`, () => {
                const onNeedKey = listen(ProtectionEvents.NEED_KEY);
                const videoElement = createVideoElement();
                const bytes = new Uint8Array([0, 0, 0, 32]);
                protectionModel.setMediaElement(videoElement);

                fire(videoElement, API.needkey, { initData: toInitData(bytes) });

                expect(onNeedKey).toHaveBeenCalledOnce();
                const needKey = onNeedKey.mock.calls[0][0].key;
                expect(needKey).toBeInstanceOf(NeedKey);
                expect(needKey.initData).toBeInstanceOf(ArrayBuffer);
                expect(new Uint8Array(needKey.initData)).toEqual(bytes);
                expect(needKey.initDataType).toBe(ProtectionConstants.INITIALIZATION_DATA_TYPE_CENC);
            });
        });

        it('does not dispatch NEED_KEY when the needkey event has no init data', () => {
            const onNeedKey = listen(ProtectionEvents.NEED_KEY);
            const videoElement = createVideoElement();
            protectionModel.setMediaElement(videoElement);

            fire(videoElement, API.needkey);

            expect(onNeedKey).not.toHaveBeenCalled();
        });

        it('does nothing when the same element is set again', async () => {
            const videoElement = createVideoElement();
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));
            protectionModel.setMediaElement(videoElement);
            const addEventListener = vi.spyOn(videoElement, 'addEventListener');

            protectionModel.setMediaElement(videoElement);

            expect(addEventListener).not.toHaveBeenCalled();
            expect(videoElement.msSetMediaKeys).toHaveBeenCalledOnce();
        });

        it('stops listening to the previous element when it is replaced', () => {
            const onNeedKey = listen(ProtectionEvents.NEED_KEY);
            const previous = createVideoElement();
            const next = createVideoElement();
            protectionModel.setMediaElement(previous);

            protectionModel.setMediaElement(next);
            fire(previous, API.needkey, { initData: new ArrayBuffer(4) });
            fire(next, API.needkey, { initData: new ArrayBuffer(8) });

            expect(onNeedKey).toHaveBeenCalledOnce();
            expect(onNeedKey.mock.calls[0][0].key.initData.byteLength).toBe(8);
        });

        it('stops listening to the element when it is detached', () => {
            const onNeedKey = listen(ProtectionEvents.NEED_KEY);
            const videoElement = createVideoElement();
            protectionModel.setMediaElement(videoElement);

            protectionModel.setMediaElement(null);
            fire(videoElement, API.needkey, { initData: new ArrayBuffer(4) });

            expect(onNeedKey).not.toHaveBeenCalled();
        });

        it('sets the selected MediaKeys right away when the element has metadata', async () => {
            const onSelected = listen(ProtectionEvents.VIDEO_ELEMENT_SELECTED);
            const videoElement = createVideoElement(1);
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));

            protectionModel.setMediaElement(videoElement);

            expect(videoElement.msSetMediaKeys).toHaveBeenCalledWith(createdMediaKeys[0]);
            expect(onSelected).toHaveBeenCalledOnce();
        });

        // IE11 refuses MediaKeys before readyState HAVE_METADATA (1)
        it('sets the selected MediaKeys once on loadedmetadata when the element has no metadata yet', async () => {
            const onSelected = listen(ProtectionEvents.VIDEO_ELEMENT_SELECTED);
            const videoElement = createVideoElement(0);
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));
            protectionModel.setMediaElement(videoElement);
            const callsBeforeMetadata = videoElement.msSetMediaKeys.mock.calls.length;

            fire(videoElement, 'loadedmetadata');
            fire(videoElement, 'loadedmetadata');

            expect(callsBeforeMetadata).toBe(0);
            expect(videoElement.msSetMediaKeys).toHaveBeenCalledOnce();
            expect(videoElement.msSetMediaKeys).toHaveBeenCalledWith(createdMediaKeys[0]);
            expect(onSelected).toHaveBeenCalledOnce();
        });
    });

    describe('createKeySession', () => {
        it('throws when no key system has been selected', () => {
            expect(() => protectionModel.createKeySession({ initData: new ArrayBuffer(4) }))
                .toThrow('Can not create sessions until you have selected a key system');
        });

        it('throws when the selected configuration has no capabilities', async () => {
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE, {}));

            expect(() => protectionModel.createKeySession({ initData: new ArrayBuffer(4) }))
                .toThrow('Can not create sessions for unknown content types.');
        });

        [
            {
                name: 'the first video capability when video is configured',
                capabilities: { audio: [{ contentType: AUDIO_TYPE }], video: [{ contentType: VIDEO_TYPE }, { contentType: 'x' }] },
                contentType: VIDEO_TYPE
            },
            {
                name: 'the first audio capability when only audio is configured',
                capabilities: { audio: [{ contentType: AUDIO_TYPE }, { contentType: 'y' }] },
                contentType: AUDIO_TYPE
            }
        ].forEach(({ name, capabilities, contentType }) => {
            it(`creates the session with the content type of ${name}`, async () => {
                await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE, capabilities));

                createSession();

                expect(createdMediaKeys[0].sessions[0].contentType).toBe(contentType);
            });
        });

        [
            { name: 'with cdm data', cdmData: new Uint8Array([9, 8]).buffer, expected: new Uint8Array([9, 8]) },
            { name: 'without cdm data', cdmData: undefined, expected: null }
        ].forEach(({ name, cdmData, expected }) => {
            it(`passes the init data and cdm data as Uint8Array when created ${name}`, async () => {
                await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));

                createSession({ initData: new Uint8Array([1, 2, 3]).buffer, cdmData });

                const session = createdMediaKeys[0].sessions[0];
                expect(session.initData).toEqual(new Uint8Array([1, 2, 3]));
                expect(session.cdmData).toEqual(expected);
            });
        });

        it('dispatches KEY_SESSION_CREATED with a session token for the new session', async () => {
            const initData = new Uint8Array([1, 2, 3]).buffer;
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));

            const token = createSession({ initData, keyId: 'AB-CD-EF' });

            const session = createdMediaKeys[0].sessions[0];
            expect(token.session).toBe(session);
            expect(token.getSessionId()).toBe(session.sessionId);
            expect(token.getKeyId()).toBe('AB-CD-EF');
            expect(token.normalizedKeyId).toBe('abcdef');
            expect(token.initData).toBe(initData);
            expect(token.hasTriggeredKeyStatusMapUpdate).toBe(false);
            expect(token.getExpirationTime()).toBeNaN();
            expect(token.getSessionType()).toBe('temporary');
        });

        it('gives the session token an empty key status map', async () => {
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));

            const keyStatuses = createSession().getKeyStatuses();

            expect(keyStatuses.size).toBe(0);
            expect(keyStatuses.has('any')).toBe(false);
            expect(keyStatuses.get('any')).toBeUndefined();
        });

        [
            { keyId: undefined, normalizedKeyId: '' },
            { keyId: 1234, normalizedKeyId: '' }
        ].forEach(({ keyId, normalizedKeyId }) => {
            it(`sets an empty normalized key id when the key id is ${keyId}`, async () => {
                await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));

                const token = createSession({ initData: new ArrayBuffer(4), keyId });

                expect(token.normalizedKeyId).toBe(normalizedKeyId);
            });
        });

        it('adds the session to the session tokens and init data', async () => {
            const first = new Uint8Array([1]).buffer;
            const second = new Uint8Array([2]).buffer;
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));

            const firstToken = createSession({ initData: first });
            const secondToken = createSession({ initData: second });

            expect(protectionModel.getSessionTokens()).toEqual([firstToken, secondToken]);
            expect(protectionModel.getAllInitData()).toEqual([first, second]);
        });
    });

    describe('session events', () => {
        let token;
        let session;

        beforeEach(async () => {
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));
            token = createSession();
            session = token.session;
        });

        it('dispatches KEY_ERROR with the session token when the session fires an error', () => {
            const onError = listen(ProtectionEvents.KEY_ERROR);

            fire(session, API.error);

            expect(onError).toHaveBeenCalledOnce();
            const error = onError.mock.calls[0][0].error;
            expect(error).toBeInstanceOf(DashJSError);
            expect(error.code).toBe(ProtectionErrors.MEDIA_KEYERR_CODE);
            expect(error.message).toBe('KeyError');
            expect(error.data).toBe(token);
        });

        [
            { name: 'a typed array', toMessage: (bytes) => bytes },
            { name: 'a typed array that is a view on a part of its buffer', toMessage: partOfLargerBuffer },
            { name: 'an ArrayBuffer', toMessage: (bytes) => bytes.buffer }
        ].forEach(({ name, toMessage }) => {
            it(`dispatches INTERNAL_KEY_MESSAGE with the message buffer when the session fires a message as ${name}`, () => {
                const onMessage = listen(ProtectionEvents.INTERNAL_KEY_MESSAGE);
                const bytes = new Uint8Array([4, 5, 6]);

                fire(session, API.message, { message: toMessage(bytes), destinationURL: 'https://license.example.com/' });

                expect(onMessage).toHaveBeenCalledOnce();
                const keyMessage = onMessage.mock.calls[0][0].data;
                expect(keyMessage).toBeInstanceOf(KeyMessage);
                expect(keyMessage.sessionToken).toBe(token);
                expect(keyMessage.message).toBeInstanceOf(ArrayBuffer);
                expect(new Uint8Array(keyMessage.message)).toEqual(bytes);
                expect(keyMessage.defaultURL).toBe('https://license.example.com/');
            });
        });

        it('dispatches KEY_ADDED when the session fires ready', () => {
            const onKeyAdded = listen(ProtectionEvents.KEY_ADDED);

            fire(session, API.ready);

            expect(onKeyAdded).toHaveBeenCalledOnce();
        });

        it('dispatches KEY_SESSION_CLOSED with the session id when the session fires close', () => {
            const onClosed = listen(ProtectionEvents.KEY_SESSION_CLOSED);

            fire(session, API.close);

            expect(onClosed).toHaveBeenCalledOnce();
            expect(onClosed).toHaveBeenCalledWith(expect.objectContaining({ data: session.sessionId }));
        });
    });

    describe('updateKeySession', () => {
        it('passes the license as Uint8Array to the session when the key system is not ClearKey', async () => {
            const onUpdated = listen(ProtectionEvents.KEY_SESSION_UPDATED);
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));
            const token = createSession();

            protectionModel.updateKeySession(token, new Uint8Array([7, 8]).buffer);

            expect(token.session.update).toHaveBeenCalledWith(new Uint8Array([7, 8]));
            expect(onUpdated).toHaveBeenCalledOnce();
        });

        it('passes the JWK of the key set to the session when the key system is ClearKey', async () => {
            const onUpdated = listen(ProtectionEvents.KEY_SESSION_UPDATED);
            await protectionModel.selectKeySystem(keySystemAccess(CLEARKEY));
            const token = createSession();
            const keySet = { toJWK: vi.fn(() => new Uint8Array([1, 2]).buffer) };

            protectionModel.updateKeySession(token, keySet);

            expect(token.session.update).toHaveBeenCalledWith(new Uint8Array([1, 2]));
            expect(onUpdated).toHaveBeenCalledOnce();
        });
    });

    describe('closeKeySession', () => {
        it('releases the session, forgets it and stops forwarding its events', async () => {
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));
            const token = createSession();
            const handlers = [
                ProtectionEvents.KEY_ERROR,
                ProtectionEvents.INTERNAL_KEY_MESSAGE,
                ProtectionEvents.KEY_ADDED,
                ProtectionEvents.KEY_SESSION_CLOSED
            ].map((event) => listen(event));

            protectionModel.closeKeySession(token);
            [API.error, API.message, API.ready, API.close].forEach((type) => {
                fire(token.session, type, { message: new ArrayBuffer(1) });
            });

            expect(token.session.close).toHaveBeenCalledOnce();
            expect(protectionModel.getSessionTokens()).toEqual([]);
            handlers.forEach((handler) => expect(handler).not.toHaveBeenCalled());
        });

        it('keeps the other sessions', async () => {
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));
            const first = createSession();
            const second = createSession();

            protectionModel.closeKeySession(second);

            expect(protectionModel.getSessionTokens()).toEqual([first]);
            expect(first.session.close).not.toHaveBeenCalled();
        });
    });

    describe('reset', () => {
        it('stops listening to the element and dispatches TEARDOWN_COMPLETE without error', () => {
            const onNeedKey = listen(ProtectionEvents.NEED_KEY);
            const onTeardown = listen(ProtectionEvents.TEARDOWN_COMPLETE);
            const videoElement = createVideoElement();
            protectionModel.setMediaElement(videoElement);

            protectionModel.reset();
            fire(videoElement, API.needkey, { initData: new ArrayBuffer(4) });

            expect(onNeedKey).not.toHaveBeenCalled();
            expect(onTeardown).toHaveBeenCalledOnce();
            expect(onTeardown.mock.calls[0][0].error).toBeUndefined();
        });

        it('closes the open session', async () => {
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));
            const token = createSession();

            protectionModel.reset();

            expect(token.session.close).toHaveBeenCalledOnce();
            expect(protectionModel.getSessionTokens()).toEqual([]);
        });

        it('closes only every other session when several are open', async () => {
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));
            const first = createSession();
            const second = createSession();

            protectionModel.reset();

            expect(first.session.close).toHaveBeenCalledOnce();
            // Current behaviour, not the intended one (#5251): closeKeySession splices the array reset() iterates
            expect(second.session.close).not.toHaveBeenCalled();
            expect(protectionModel.getSessionTokens()).toEqual([second]);
        });

        it('dispatches TEARDOWN_COMPLETE with an error when closing a session fails', async () => {
            const onTeardown = listen(ProtectionEvents.TEARDOWN_COMPLETE);
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));
            const token = createSession();
            token.session.close.mockImplementation(() => {
                throw new Error('CDM gone');
            });

            protectionModel.reset();

            expect(onTeardown).toHaveBeenCalledOnce();
            expect(onTeardown).toHaveBeenCalledWith(expect.objectContaining({
                error: 'Error tearing down key sessions and MediaKeys! -- CDM gone'
            }));
        });
    });

    describe('unsupported operations', () => {
        it('resolves setServerCertificate without passing the certificate on', async () => {
            const videoElement = createVideoElement();
            protectionModel.setMediaElement(videoElement);

            await expect(protectionModel.setServerCertificate(new ArrayBuffer(8))).resolves.toBeUndefined();

            expect(videoElement.msSetMediaKeys).not.toHaveBeenCalled();
        });

        it('ignores loadKeySession and removeKeySession', async () => {
            await protectionModel.selectKeySystem(keySystemAccess(WIDEVINE));
            const token = createSession();
            const onCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);

            const loaded = protectionModel.loadKeySession({ initData: new ArrayBuffer(4) });
            const removed = protectionModel.removeKeySession(token);

            expect(loaded).toBeUndefined();
            expect(removed).toBeUndefined();
            expect(createdMediaKeys[0].sessions).toHaveLength(1);
            expect(token.session.close).not.toHaveBeenCalled();
            expect(onCreated).not.toHaveBeenCalled();
        });
    });
});
