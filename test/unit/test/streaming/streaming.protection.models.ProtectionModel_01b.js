import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ProtectionModel_01b from '../../../../src/streaming/protection/models/ProtectionModel_01b.js';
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

// The webkit-prefixed entry of APIS_ProtectionModel_01b in src/streaming/protection/Protection.js
const API = {
    generateKeyRequest: 'webkitGenerateKeyRequest',
    addKey: 'webkitAddKey',
    cancelKeyRequest: 'webkitCancelKeyRequest',
    needkey: 'webkitneedkey',
    keyerror: 'webkitkeyerror',
    keyadded: 'webkitkeyadded',
    keymessage: 'webkitkeymessage'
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

describe('ProtectionModel_01b', () => {
    let context;
    let eventBus;
    let protectionKeyController;
    let logger;
    let errHandler;
    let supportedTypes;
    let protectionModel;

    // A video element with the EME v0.1b methods; it fires the key events itself
    function createVideoElement() {
        const videoElement = new EventTarget();
        videoElement.canPlayType = vi.fn((contentType, systemString) => {
            return supportedTypes.includes(`${systemString} ${contentType}`) ? 'probably' : '';
        });
        videoElement[API.generateKeyRequest] = vi.fn();
        videoElement[API.addKey] = vi.fn();
        videoElement[API.cancelKeyRequest] = vi.fn();
        return videoElement;
    }

    function createUnderTest() {
        return ProtectionModel_01b(context).create({
            eventBus,
            events: ProtectionEvents,
            debug: { getLogger: () => logger },
            errHandler,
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

    function keySystemAccess(systemString) {
        const keySystem = protectionKeyController.getKeySystemBySystemString(systemString);
        return new KeySystemAccess(keySystem, new KeySystemConfiguration(null, [{ contentType: VIDEO_TYPE }]));
    }

    async function attachWithKeySystem(systemString = WIDEVINE) {
        const videoElement = createVideoElement();
        protectionModel.setMediaElement(videoElement);
        await protectionModel.selectKeySystem(keySystemAccess(systemString));
        return videoElement;
    }

    // Creates a session and lets the CDM answer with its first key message, which moves it out of pending
    function createInitializedSession(videoElement, sessionId, initData = new Uint8Array([1, 2, 3]).buffer) {
        const token = protectionModel.createKeySession({ initData, keyId: 'Key-1' });
        fire(videoElement, API.keymessage, { sessionId, message: new Uint8Array([0]) });
        return token;
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() };
        errHandler = { error: vi.fn() };
        protectionKeyController = ProtectionKeyController(context).getInstance();
        protectionKeyController.setConfig({ debug: { getLogger: () => logger } });
        protectionKeyController.initialize();
        supportedTypes = [`${WIDEVINE} ${VIDEO_TYPE}`];
        protectionModel = createUnderTest();
    });

    describe('requestKeySystemAccess', () => {
        it('resolves with and dispatches the supported video capabilities of the attached element', async () => {
            const onComplete = listen(ProtectionEvents.KEY_SYSTEM_ACCESS_COMPLETE);
            const videoElement = createVideoElement();
            const video = { contentType: VIDEO_TYPE };
            protectionModel.setMediaElement(videoElement);

            const result = await protectionModel.requestKeySystemAccess([
                ksConfiguration(WIDEVINE, [{ videoCapabilities: [{ contentType: UNSUPPORTED_TYPE }, video] }])
            ]);

            expect(result.data).toBeInstanceOf(KeySystemAccess);
            expect(result.data.keySystem).toBe(protectionKeyController.getKeySystemBySystemString(WIDEVINE));
            expect(result.data.ksConfiguration.videoCapabilities).toEqual([video]);
            expect(result.data.ksConfiguration.audioCapabilities).toBeUndefined();
            expect(videoElement.canPlayType).toHaveBeenCalledWith(VIDEO_TYPE, WIDEVINE);
            expect(onComplete).toHaveBeenCalledOnce();
            expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ data: result.data }));
        });

        it('tests the capabilities on a new video element when no element is attached', async () => {
            const probe = createVideoElement();
            const createElement = vi.spyOn(document, 'createElement').mockReturnValue(probe);

            await protectionModel.requestKeySystemAccess([
                ksConfiguration(WIDEVINE, [{ videoCapabilities: [{ contentType: VIDEO_TYPE }] }])
            ]);

            expect(createElement).toHaveBeenCalledWith('video');
            expect(probe.canPlayType).toHaveBeenCalledWith(VIDEO_TYPE, WIDEVINE);
        });

        it('uses the next key system when no configuration of the first one is supported', async () => {
            const videoElement = createVideoElement();
            protectionModel.setMediaElement(videoElement);
            const configs = [{ videoCapabilities: [{ contentType: VIDEO_TYPE }] }];

            const result = await protectionModel.requestKeySystemAccess([
                ksConfiguration(PLAYREADY, configs),
                ksConfiguration(WIDEVINE, configs)
            ]);

            expect(result.data.keySystem.systemString).toBe(WIDEVINE);
            expect(videoElement.canPlayType).toHaveBeenCalledWith(VIDEO_TYPE, PLAYREADY);
        });

        it('stops at the first supported configuration', async () => {
            const videoElement = createVideoElement();
            protectionModel.setMediaElement(videoElement);
            supportedTypes.push(`${WIDEVINE} video/mp4`);
            const first = { contentType: VIDEO_TYPE };

            const result = await protectionModel.requestKeySystemAccess([
                ksConfiguration(WIDEVINE, [{ videoCapabilities: [first] }, { videoCapabilities: [{ contentType: 'video/mp4' }] }])
            ]);

            expect(result.data.ksConfiguration.videoCapabilities).toEqual([first]);
            expect(videoElement.canPlayType).not.toHaveBeenCalledWith('video/mp4', WIDEVINE);
        });

        [
            { name: 'no key system is requested', configs: null },
            { name: 'the configuration has no video capabilities', configs: [{}] },
            { name: 'the video capability list is empty', configs: [{ videoCapabilities: [] }] },
            { name: 'the requested video is not supported', configs: [{ videoCapabilities: [{ contentType: UNSUPPORTED_TYPE }] }] },
            // EME v0.1b has no way to test audio, so audio-only configurations are never supported
            { name: 'only audio is requested', configs: [{ audioCapabilities: [{ contentType: AUDIO_TYPE }] }] }
        ].forEach(({ name, configs }) => {
            it(`rejects and dispatches an access error when ${name}`, async () => {
                const onComplete = listen(ProtectionEvents.KEY_SYSTEM_ACCESS_COMPLETE);
                protectionModel.setMediaElement(createVideoElement());
                const error = 'Key system access denied! -- No valid audio/video content configurations detected!';
                const ksConfigurations = configs ? [ksConfiguration(WIDEVINE, configs)] : [];

                const result = protectionModel.requestKeySystemAccess(ksConfigurations);

                await expect(result).rejects.toEqual({ error });
                expect(onComplete).toHaveBeenCalledOnce();
                expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ error }));
            });
        });
    });

    describe('selectKeySystem', () => {
        it('resolves with the key system of the access', async () => {
            const access = keySystemAccess(WIDEVINE);

            const keySystem = await protectionModel.selectKeySystem(access);

            expect(keySystem).toBe(access.keySystem);
        });
    });

    describe('setMediaElement', () => {
        it('dispatches VIDEO_ELEMENT_SELECTED when an element is attached', () => {
            const onSelected = listen(ProtectionEvents.VIDEO_ELEMENT_SELECTED);

            protectionModel.setMediaElement(createVideoElement());

            expect(onSelected).toHaveBeenCalledOnce();
        });

        it('does nothing when the same element is set again', () => {
            const onSelected = listen(ProtectionEvents.VIDEO_ELEMENT_SELECTED);
            const videoElement = createVideoElement();
            protectionModel.setMediaElement(videoElement);
            const removeEventListener = vi.spyOn(videoElement, 'removeEventListener');

            protectionModel.setMediaElement(videoElement);

            expect(onSelected).toHaveBeenCalledOnce();
            expect(removeEventListener).not.toHaveBeenCalled();
        });

        [
            { name: 'replaced', next: () => createVideoElement(), selected: 2 },
            { name: 'detached', next: () => null, selected: 1 }
        ].forEach(({ name, next, selected }) => {
            it(`stops listening to the key events of the previous element when it is ${name}`, async () => {
                const onSelected = listen(ProtectionEvents.VIDEO_ELEMENT_SELECTED);
                const onNeedKey = listen(ProtectionEvents.NEED_KEY);
                const onKeyMessage = listen(ProtectionEvents.INTERNAL_KEY_MESSAGE);
                const previous = await attachWithKeySystem();
                protectionModel.createKeySession({ initData: new ArrayBuffer(4) });
                const removeEventListener = vi.spyOn(previous, 'removeEventListener');

                protectionModel.setMediaElement(next());
                fire(previous, API.needkey, { initData: new ArrayBuffer(4) });
                fire(previous, API.keymessage, { sessionId: 'session-1', message: new ArrayBuffer(1) });

                expect(onSelected).toHaveBeenCalledTimes(selected);
                expect(onNeedKey).not.toHaveBeenCalled();
                expect(onKeyMessage).not.toHaveBeenCalled();
                // keyerror and keyadded of the previous element can no longer match a session, so check the removal
                const removedTypes = removeEventListener.mock.calls.map(([type]) => type);
                const keyEvents = [API.keyerror, API.needkey, API.keymessage, API.keyadded];
                expect(removedTypes).toEqual(expect.arrayContaining(keyEvents));
                expect(new Set(removeEventListener.mock.calls.map(([, listener]) => listener)).size).toBe(1);
            });
        });

        it('cancels the key requests of the open sessions when the element is replaced', async () => {
            const previous = await attachWithKeySystem();
            const token = createInitializedSession(previous, 'session-1');

            protectionModel.setMediaElement(createVideoElement());

            expect(previous[API.cancelKeyRequest]).toHaveBeenCalledWith(WIDEVINE, 'session-1');
            expect(protectionModel.getSessionTokens()).not.toContain(token);
        });
    });

    describe('needkey event', () => {
        [
            { name: 'a typed array', toInitData: (bytes) => bytes },
            { name: 'a typed array that is a view on a part of its buffer', toInitData: partOfLargerBuffer },
            { name: 'an ArrayBuffer', toInitData: (bytes) => bytes.buffer }
        ].forEach(({ name, toInitData }) => {
            it(`dispatches NEED_KEY with the cenc init data when the init data is ${name}`, () => {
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
    });

    describe('createKeySession', () => {
        it('throws when no key system has been selected', () => {
            protectionModel.setMediaElement(createVideoElement());

            expect(() => protectionModel.createKeySession({ initData: new ArrayBuffer(4) }))
                .toThrow('Can not create sessions until you have selected a key system');
        });

        it('generates a key request for the init data and returns a pending session token', async () => {
            const videoElement = await attachWithKeySystem();
            const initData = new Uint8Array([1, 2, 3]).buffer;

            const token = protectionModel.createKeySession({ initData, keyId: 'AB-CD-EF' });

            expect(videoElement[API.generateKeyRequest]).toHaveBeenCalledWith(WIDEVINE, new Uint8Array([1, 2, 3]));
            expect(token.getSessionId()).toBeNull();
            expect(token.getKeyId()).toBe('AB-CD-EF');
            expect(token.normalizedKeyId).toBe('abcdef');
            expect(token.initData).toBe(initData);
            expect(token.hasTriggeredKeyStatusMapUpdate).toBe(false);
            expect(token.getExpirationTime()).toBeNaN();
            expect(token.getSessionType()).toBe('temporary');
            expect(protectionModel.getSessionTokens()).toEqual([token]);
            expect(protectionModel.getAllInitData()).toEqual([initData]);
        });

        it('gives the session token an empty key status map', async () => {
            await attachWithKeySystem();

            const keyStatuses = protectionModel.createKeySession({ initData: new ArrayBuffer(4) }).getKeyStatuses();

            expect(keyStatuses.size).toBe(0);
            expect(keyStatuses.has('any')).toBe(false);
            expect(keyStatuses.get('any')).toBeUndefined();
        });

        [
            { keyId: undefined, normalizedKeyId: '' },
            { keyId: 1234, normalizedKeyId: '' }
        ].forEach(({ keyId, normalizedKeyId }) => {
            it(`sets an empty normalized key id when the key id is ${keyId}`, async () => {
                await attachWithKeySystem();

                const token = protectionModel.createKeySession({ initData: new ArrayBuffer(4), keyId });

                expect(token.normalizedKeyId).toBe(normalizedKeyId);
            });
        });

        it('allows more sessions when the CDM supports session ids', async () => {
            const videoElement = await attachWithKeySystem();
            createInitializedSession(videoElement, 'session-1');

            const second = protectionModel.createKeySession({ initData: new ArrayBuffer(4) });

            expect(videoElement[API.generateKeyRequest]).toHaveBeenCalledTimes(2);
            expect(protectionModel.getSessionTokens()).toContain(second);
        });

        it('throws for a second session when the CDM does not support session ids', async () => {
            const videoElement = await attachWithKeySystem();
            createInitializedSession(videoElement, undefined);

            expect(() => protectionModel.createKeySession({ initData: new ArrayBuffer(4) }))
                .toThrow('Multiple sessions not allowed!');
            expect(videoElement[API.generateKeyRequest]).toHaveBeenCalledOnce();
        });

        it('lists initialized sessions before pending ones', async () => {
            const videoElement = await attachWithKeySystem();
            const firstInitData = new Uint8Array([1]).buffer;
            const secondInitData = new Uint8Array([2]).buffer;
            const first = createInitializedSession(videoElement, 'session-1', firstInitData);

            const second = protectionModel.createKeySession({ initData: secondInitData });

            expect(protectionModel.getSessionTokens()).toEqual([first, second]);
            expect(protectionModel.getAllInitData()).toEqual([firstInitData, secondInitData]);
        });
    });

    describe('keymessage event', () => {
        let videoElement;

        beforeEach(async () => {
            videoElement = await attachWithKeySystem();
        });

        it('assigns the session id to the oldest pending session and dispatches KEY_SESSION_CREATED', () => {
            const onCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);
            const first = protectionModel.createKeySession({ initData: new ArrayBuffer(1) });
            const second = protectionModel.createKeySession({ initData: new ArrayBuffer(2) });

            fire(videoElement, API.keymessage, { sessionId: 'session-1', message: new ArrayBuffer(1) });

            expect(first.getSessionId()).toBe('session-1');
            expect(second.getSessionId()).toBeNull();
            expect(onCreated).toHaveBeenCalledOnce();
            expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ data: first }));
        });

        [
            { name: 'a typed array', toMessage: (bytes) => bytes },
            { name: 'a typed array that is a view on a part of its buffer', toMessage: partOfLargerBuffer },
            { name: 'an ArrayBuffer', toMessage: (bytes) => bytes.buffer }
        ].forEach(({ name, toMessage }) => {
            it(`dispatches INTERNAL_KEY_MESSAGE and keeps the message on the token when the message is ${name}`, () => {
                const onMessage = listen(ProtectionEvents.INTERNAL_KEY_MESSAGE);
                const token = protectionModel.createKeySession({ initData: new ArrayBuffer(1) });
                const bytes = new Uint8Array([4, 5, 6]);

                fire(videoElement, API.keymessage, {
                    sessionId: 'session-1',
                    message: toMessage(bytes),
                    defaultURL: 'https://license.example.com/'
                });

                expect(onMessage).toHaveBeenCalledOnce();
                const keyMessage = onMessage.mock.calls[0][0].data;
                expect(keyMessage).toBeInstanceOf(KeyMessage);
                expect(keyMessage.sessionToken).toBe(token);
                expect(keyMessage.message).toBeInstanceOf(ArrayBuffer);
                expect(new Uint8Array(keyMessage.message)).toEqual(bytes);
                expect(keyMessage.defaultURL).toBe('https://license.example.com/');
                expect(token.keyMessage).toBe(keyMessage.message);
            });
        });

        it('forwards a later message of an initialized session without creating it again', () => {
            const onCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);
            const onMessage = listen(ProtectionEvents.INTERNAL_KEY_MESSAGE);
            const first = createInitializedSession(videoElement, 'session-1');
            const pending = protectionModel.createKeySession({ initData: new ArrayBuffer(2) });

            fire(videoElement, API.keymessage, { sessionId: 'session-1', message: new ArrayBuffer(3) });

            expect(onCreated).toHaveBeenCalledOnce();
            expect(onMessage).toHaveBeenCalledTimes(2);
            expect(onMessage.mock.calls[1][0].data.sessionToken).toBe(first);
            expect(pending.getSessionId()).toBeNull();
        });

        it('takes the pending session without a session id when the CDM does not support session ids', () => {
            const onCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);
            const onMessage = listen(ProtectionEvents.INTERNAL_KEY_MESSAGE);
            const token = protectionModel.createKeySession({ initData: new ArrayBuffer(1) });

            fire(videoElement, API.keymessage, { sessionId: null, message: new ArrayBuffer(1) });

            expect(onCreated).not.toHaveBeenCalled();
            expect(onMessage).toHaveBeenCalledOnce();
            expect(onMessage.mock.calls[0][0].data.sessionToken).toBe(token);
            expect(errHandler.error).not.toHaveBeenCalled();
        });

        it('reports an error when more sessions are pending and the CDM does not support session ids', () => {
            protectionModel.createKeySession({ initData: new ArrayBuffer(1) });
            protectionModel.createKeySession({ initData: new ArrayBuffer(2) });

            fire(videoElement, API.keymessage, { message: new ArrayBuffer(1) });

            expect(errHandler.error).toHaveBeenCalledOnce();
            const error = errHandler.error.mock.calls[0][0];
            expect(error).toBeInstanceOf(DashJSError);
            expect(error.code).toBe(ProtectionErrors.MEDIA_KEY_MESSAGE_ERROR_CODE);
            expect(error.message).toBe(ProtectionErrors.MEDIA_KEY_MESSAGE_ERROR_MESSAGE);
        });

        [
            { name: 'with an unknown session id', sessionId: 'unknown' },
            { name: 'without a session id', sessionId: undefined }
        ].forEach(({ name, sessionId }) => {
            it(`drops a message ${name} when no session is pending`, () => {
                const onMessage = listen(ProtectionEvents.INTERNAL_KEY_MESSAGE);

                fire(videoElement, API.keymessage, { sessionId, message: new ArrayBuffer(1) });

                expect(onMessage).not.toHaveBeenCalled();
                expect(logger.warn).toHaveBeenCalledWith('No session token found for key message');
            });
        });
    });

    describe('keyerror event', () => {
        let videoElement;
        let token;

        beforeEach(async () => {
            videoElement = await attachWithKeySystem();
            token = createInitializedSession(videoElement, 'session-1');
        });

        [
            { code: 1, errorCode: ProtectionErrors.MEDIA_KEYERR_UNKNOWN_CODE, prefix: 'MEDIA_KEYERR_UNKNOWN - ' + ProtectionErrors.MEDIA_KEYERR_UNKNOWN_MESSAGE },
            { code: 2, errorCode: ProtectionErrors.MEDIA_KEYERR_CLIENT_CODE, prefix: 'MEDIA_KEYERR_CLIENT - ' + ProtectionErrors.MEDIA_KEYERR_CLIENT_MESSAGE },
            { code: 3, errorCode: ProtectionErrors.MEDIA_KEYERR_SERVICE_CODE, prefix: 'MEDIA_KEYERR_SERVICE - ' + ProtectionErrors.MEDIA_KEYERR_SERVICE_MESSAGE },
            { code: 4, errorCode: ProtectionErrors.MEDIA_KEYERR_OUTPUT_CODE, prefix: 'MEDIA_KEYERR_OUTPUT - ' + ProtectionErrors.MEDIA_KEYERR_OUTPUT_MESSAGE },
            {
                code: 5,
                errorCode: ProtectionErrors.MEDIA_KEYERR_HARDWARECHANGE_CODE,
                prefix: 'MEDIA_KEYERR_HARDWARECHANGE - ' + ProtectionErrors.MEDIA_KEYERR_HARDWARECHANGE_MESSAGE
            },
            { code: 6, errorCode: ProtectionErrors.MEDIA_KEYERR_DOMAIN_CODE, prefix: 'MEDIA_KEYERR_DOMAIN - ' + ProtectionErrors.MEDIA_KEYERR_DOMAIN_MESSAGE },
            // Codes outside the MediaKeyError list keep the generic code and get no description
            { code: 7, errorCode: ProtectionErrors.MEDIA_KEYERR_CODE, prefix: '' }
        ].forEach(({ code, errorCode, prefix }) => {
            it(`dispatches KEY_ERROR with code ${errorCode} when the CDM reports MediaKeyError ${code}`, () => {
                const onError = listen(ProtectionEvents.KEY_ERROR);

                fire(videoElement, API.keyerror, { sessionId: 'session-1', errorCode: { code }, systemCode: 42 });

                expect(onError).toHaveBeenCalledOnce();
                const error = onError.mock.calls[0][0].error;
                expect(error).toBeInstanceOf(DashJSError);
                expect(error.code).toBe(errorCode);
                expect(error.message).toBe(prefix + '  System Code = 42');
                expect(error.data).toBe(token);
            });
        });

        it('does not dispatch KEY_ERROR when the session id is unknown', () => {
            const onError = listen(ProtectionEvents.KEY_ERROR);

            fire(videoElement, API.keyerror, { sessionId: 'unknown', errorCode: { code: 1 } });

            expect(onError).not.toHaveBeenCalled();
            expect(logger.error).toHaveBeenCalledWith('No session token found for key error');
        });

        it('does not dispatch KEY_ERROR for a pending session that has no session id yet', () => {
            const onError = listen(ProtectionEvents.KEY_ERROR);
            protectionModel.createKeySession({ initData: new ArrayBuffer(4) });

            fire(videoElement, API.keyerror, { sessionId: null, errorCode: { code: 1 } });

            // Current behaviour, not the intended one (#5255): findSessionByID returns null for a null id,
            // so the fallback lookup in pendingSessions can never match
            expect(onError).not.toHaveBeenCalled();
        });
    });

    describe('keyadded event', () => {
        it('dispatches KEY_ADDED with the session token of the session id', async () => {
            const onKeyAdded = listen(ProtectionEvents.KEY_ADDED);
            const videoElement = await attachWithKeySystem();
            const token = createInitializedSession(videoElement, 'session-1');

            fire(videoElement, API.keyadded, { sessionId: 'session-1' });

            expect(onKeyAdded).toHaveBeenCalledOnce();
            expect(onKeyAdded).toHaveBeenCalledWith(expect.objectContaining({ data: token }));
        });

        it('does not dispatch KEY_ADDED when the session id is unknown', async () => {
            const onKeyAdded = listen(ProtectionEvents.KEY_ADDED);
            const videoElement = await attachWithKeySystem();
            createInitializedSession(videoElement, 'session-1');

            fire(videoElement, API.keyadded, { sessionId: 'unknown' });

            expect(onKeyAdded).not.toHaveBeenCalled();
            expect(logger.debug).toHaveBeenCalledWith('No session token found for key added');
        });

        it('does not dispatch KEY_ADDED when the CDM does not support session ids', async () => {
            const onKeyAdded = listen(ProtectionEvents.KEY_ADDED);
            const videoElement = await attachWithKeySystem();
            createInitializedSession(videoElement, null);

            fire(videoElement, API.keyadded, { sessionId: null });

            // Current behaviour, not the intended one (#5255): findSessionByID returns null for a null id,
            // so the single session of a CDM without session ids never gets KEY_ADDED
            expect(onKeyAdded).not.toHaveBeenCalled();
        });
    });

    describe('updateKeySession', () => {
        it('adds the license with the init data and session id when the key system is not ClearKey', async () => {
            const onUpdated = listen(ProtectionEvents.KEY_SESSION_UPDATED);
            const videoElement = await attachWithKeySystem();
            const token = createInitializedSession(videoElement, 'session-1', new Uint8Array([1, 2]).buffer);

            protectionModel.updateKeySession(token, new Uint8Array([7, 8]).buffer);

            expect(videoElement[API.addKey]).toHaveBeenCalledOnce();
            expect(videoElement[API.addKey]).toHaveBeenCalledWith(WIDEVINE, new Uint8Array([7, 8]), new Uint8Array([1, 2]), 'session-1');
            expect(onUpdated).toHaveBeenCalledOnce();
        });

        it('adds every key pair of the key set when the key system is ClearKey', async () => {
            const onUpdated = listen(ProtectionEvents.KEY_SESSION_UPDATED);
            const videoElement = await attachWithKeySystem(CLEARKEY);
            const token = createInitializedSession(videoElement, 'session-1');
            const keyPairs = [{ key: 'key-1', keyID: 'kid-1' }, { key: 'key-2', keyID: 'kid-2' }];

            protectionModel.updateKeySession(token, { keyPairs });

            expect(videoElement[API.addKey].mock.calls).toEqual([
                [CLEARKEY, 'key-1', 'kid-1', 'session-1'],
                [CLEARKEY, 'key-2', 'kid-2', 'session-1']
            ]);
            expect(onUpdated).toHaveBeenCalledOnce();
        });
    });

    describe('closeKeySession', () => {
        it('cancels the key request of the session', async () => {
            const onClosed = listen(ProtectionEvents.KEY_SESSION_CLOSED);
            const videoElement = await attachWithKeySystem();
            const token = createInitializedSession(videoElement, 'session-1');

            protectionModel.closeKeySession(token);

            expect(videoElement[API.cancelKeyRequest]).toHaveBeenCalledWith(WIDEVINE, 'session-1');
            expect(onClosed).not.toHaveBeenCalled();
        });

        it('dispatches KEY_SESSION_CLOSED with an error when cancelling fails', async () => {
            const onClosed = listen(ProtectionEvents.KEY_SESSION_CLOSED);
            const videoElement = await attachWithKeySystem();
            const token = createInitializedSession(videoElement, 'session-1');
            videoElement[API.cancelKeyRequest].mockImplementation(() => {
                throw new Error('CDM gone');
            });

            protectionModel.closeKeySession(token);

            expect(onClosed).toHaveBeenCalledOnce();
            expect(onClosed).toHaveBeenCalledWith(expect.objectContaining({
                data: null,
                error: 'Error closing session (session-1) CDM gone'
            }));
        });
    });

    describe('reset', () => {
        it('stops forwarding key events, cancels every session and dispatches TEARDOWN_COMPLETE', async () => {
            const onTeardown = listen(ProtectionEvents.TEARDOWN_COMPLETE);
            const videoElement = await attachWithKeySystem();
            createInitializedSession(videoElement, 'session-1');
            createInitializedSession(videoElement, 'session-2');
            const handlers = [
                ProtectionEvents.NEED_KEY,
                ProtectionEvents.INTERNAL_KEY_MESSAGE,
                ProtectionEvents.KEY_ERROR,
                ProtectionEvents.KEY_ADDED
            ].map((event) => listen(event));

            protectionModel.reset();
            fire(videoElement, API.needkey, { initData: new ArrayBuffer(4) });
            fire(videoElement, API.keymessage, { sessionId: 'session-1', message: new ArrayBuffer(1) });
            fire(videoElement, API.keyerror, { sessionId: 'session-1', errorCode: { code: 1 } });
            fire(videoElement, API.keyadded, { sessionId: 'session-1' });

            expect(videoElement[API.cancelKeyRequest].mock.calls).toEqual([[WIDEVINE, 'session-1'], [WIDEVINE, 'session-2']]);
            handlers.forEach((handler) => expect(handler).not.toHaveBeenCalled());
            expect(onTeardown).toHaveBeenCalledOnce();
        });

        it('dispatches TEARDOWN_COMPLETE when no element is attached', () => {
            const onTeardown = listen(ProtectionEvents.TEARDOWN_COMPLETE);

            protectionModel.reset();

            expect(onTeardown).toHaveBeenCalledOnce();
        });
    });

    describe('unsupported operations', () => {
        it('resolves setServerCertificate without passing the certificate on', async () => {
            const videoElement = await attachWithKeySystem();

            await expect(protectionModel.setServerCertificate(new ArrayBuffer(8))).resolves.toBeUndefined();

            expect(videoElement[API.addKey]).not.toHaveBeenCalled();
        });

        it('ignores loadKeySession and removeKeySession', async () => {
            const videoElement = await attachWithKeySystem();
            const token = createInitializedSession(videoElement, 'session-1');

            const loaded = protectionModel.loadKeySession({ initData: new ArrayBuffer(4) });
            const removed = protectionModel.removeKeySession(token);

            expect(loaded).toBeUndefined();
            expect(removed).toBeUndefined();
            expect(videoElement[API.generateKeyRequest]).toHaveBeenCalledOnce();
            expect(videoElement[API.cancelKeyRequest]).not.toHaveBeenCalled();
        });
    });
});
