import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import DefaultProtectionModel from '../../../../src/streaming/protection/models/DefaultProtectionModel.js';
import ProtectionKeyController from '../../../../src/streaming/protection/controllers/ProtectionKeyController.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import ProtectionErrors from '../../../../src/streaming/protection/errors/ProtectionErrors.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import KeySystemAccess from '../../../../src/streaming/protection/vo/KeySystemAccess.js';
import KeyMessage from '../../../../src/streaming/protection/vo/KeyMessage.js';
import NeedKey from '../../../../src/streaming/protection/vo/NeedKey.js';
import DashJSError from '../../../../src/streaming/vo/DashJSError.js';
import EventBus from '../../../../src/core/EventBus.js';
import BASE64 from '../../../../externals/base64.js';

// Fake EME objects. They extend the browser's EventTarget, so the model's listener objects (handleEvent) receive
// events exactly as from a real MediaKeySession or HTMLMediaElement, and removed listeners really stop firing.
class FakeMediaKeySession extends EventTarget {
    constructor(sessionType) {
        super();
        this.sessionType = sessionType;
        this.sessionId = '';
        this.expiration = NaN;
        this.keyStatuses = new Map();
        this.closed = new Promise((resolve) => {
            this.resolveClosed = resolve;
        });
        this.generateRequest = vi.fn(() => {
            this.sessionId = 'generated-session-id';
            return Promise.resolve();
        });
        this.load = vi.fn((sessionId) => {
            this.sessionId = sessionId;
            return Promise.resolve(true);
        });
        this.update = vi.fn(() => Promise.resolve());
        this.remove = vi.fn(() => Promise.resolve());
        this.close = vi.fn(() => Promise.resolve());
    }

    fireMessage(message, messageType) {
        const event = new Event('message');
        Object.assign(event, { message, messageType });
        this.dispatchEvent(event);
    }

    fireKeyStatusesChange() {
        this.dispatchEvent(new Event('keystatuseschange'));
    }
}

class FakeMediaKeys {
    constructor() {
        this.sessions = [];
        this.createSession = vi.fn((sessionType) => {
            const session = new FakeMediaKeySession(sessionType);
            this.sessions.push(session);
            return session;
        });
        this.setServerCertificate = vi.fn(() => Promise.resolve(true));
    }
}

class FakeVideoElement extends EventTarget {
    constructor() {
        super();
        this.setMediaKeys = vi.fn(() => Promise.resolve());
    }

    fireEncrypted(initData, initDataType) {
        const event = new Event('encrypted');
        Object.assign(event, { initData, initDataType });
        this.dispatchEvent(event);
    }
}

function createNativeAccess(mediaKeys, configuration = { label: 'supported-configuration' }) {
    return {
        getConfiguration: vi.fn(() => configuration),
        createMediaKeys: vi.fn(() => Promise.resolve(mediaKeys))
    };
}

// Lets all pending promise callbacks of the model run
function flushPromises() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('DefaultProtectionModel', () => {
    const KEY_ID = '1077EFEC-C0B2-4D02-ACE3-3C1E52E2FB4B';
    let context;
    let eventBus;
    let logger;
    let keySystems;
    let mediaKeys;
    let requestMediaKeySystemAccess;
    let model;

    function createUnderTest() {
        return DefaultProtectionModel(context).create({
            eventBus,
            events: ProtectionEvents,
            debug: { getLogger: () => logger }
        });
    }

    function listen(eventName) {
        const handler = vi.fn();
        eventBus.on(eventName, handler);
        return handler;
    }

    function stubRequestMediaKeySystemAccess(value) {
        // An own property shadows Navigator.prototype.requestMediaKeySystemAccess, so the browser's EME is never used
        Object.defineProperty(navigator, 'requestMediaKeySystemAccess', { value, configurable: true, writable: true });
    }

    async function selectKeySystem(keySystem = keySystems.widevine) {
        const keySystemAccess = new KeySystemAccess(keySystem, null);
        keySystemAccess.nativeMediaKeySystemAccessObject = createNativeAccess(mediaKeys);
        await model.selectKeySystem(keySystemAccess);
    }

    async function createSession(metadata = {}) {
        model.createKeySession({ sessionType: 'temporary', initData: new ArrayBuffer(8), ...metadata });
        await flushPromises();
        const tokens = model.getSessionTokens();
        return tokens[tokens.length - 1];
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

        const protectionKeyController = ProtectionKeyController(context).getInstance();
        protectionKeyController.setConfig({ debug: { getLogger: () => logger }, BASE64 });
        protectionKeyController.initialize();
        const bySystemString = (systemString) => protectionKeyController.getKeySystems()
            .find((keySystem) => keySystem.systemString === systemString);
        keySystems = {
            widevine: bySystemString(ProtectionConstants.WIDEVINE_KEYSTEM_STRING),
            playready: bySystemString(ProtectionConstants.PLAYREADY_KEYSTEM_STRING),
            fairplay: bySystemString(ProtectionConstants.FAIRPLAY_KEYSTEM_STRING),
            clearkey: bySystemString(ProtectionConstants.CLEARKEY_KEYSTEM_STRING)
        };

        mediaKeys = new FakeMediaKeys();
        requestMediaKeySystemAccess = vi.fn();
        stubRequestMediaKeySystemAccess(requestMediaKeySystemAccess);

        model = createUnderTest();
    });

    afterEach(() => {
        delete navigator.requestMediaKeySystemAccess;
    });

    describe('requestKeySystemAccess', () => {
        const configs = [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4' }] }];

        [
            { description: 'is missing', value: undefined },
            { description: 'is not a function', value: 'requestMediaKeySystemAccess' }
        ].forEach(({ description, value }) => {
            it(`rejects and dispatches an error when navigator.requestMediaKeySystemAccess ${description}`, async () => {
                stubRequestMediaKeySystemAccess(value);
                const onAccessComplete = listen(ProtectionEvents.KEY_SYSTEM_ACCESS_COMPLETE);

                const result = model.requestKeySystemAccess([{ ks: keySystems.widevine, configs }]);

                await expect(result).rejects.toEqual({ error: 'Insecure origins are not allowed' });
                expect(onAccessComplete).toHaveBeenCalledOnce();
                expect(onAccessComplete).toHaveBeenCalledWith(
                    expect.objectContaining({ error: 'Insecure origins are not allowed' }));
            });
        });

        it('resolves with the key system access and dispatches it when the system string is supported', async () => {
            const nativeAccess = createNativeAccess(mediaKeys, { label: 'cfg' });
            requestMediaKeySystemAccess.mockResolvedValue(nativeAccess);
            const onAccessComplete = listen(ProtectionEvents.KEY_SYSTEM_ACCESS_COMPLETE);

            const result = await model.requestKeySystemAccess([{ ks: keySystems.widevine, configs }]);

            expect(requestMediaKeySystemAccess).toHaveBeenCalledOnce();
            expect(requestMediaKeySystemAccess)
                .toHaveBeenCalledWith(ProtectionConstants.WIDEVINE_KEYSTEM_STRING, configs);
            expect(result.data).toBeInstanceOf(KeySystemAccess);
            expect(result.data).toEqual(expect.objectContaining({
                keySystem: keySystems.widevine,
                ksConfiguration: { label: 'cfg' },
                selectedSystemString: ProtectionConstants.WIDEVINE_KEYSTEM_STRING,
                nativeMediaKeySystemAccessObject: nativeAccess
            }));
            expect(onAccessComplete).toHaveBeenCalledWith(expect.objectContaining({ data: result.data }));
        });

        it('resolves without a configuration when the native access object has no getConfiguration()', async () => {
            const nativeAccess = { createMediaKeys: vi.fn() };
            requestMediaKeySystemAccess.mockResolvedValue(nativeAccess);

            const result = await model.requestKeySystemAccess([{ ks: keySystems.widevine, configs }]);

            expect(result.data.ksConfiguration).toBeNull();
            expect(result.data.nativeMediaKeySystemAccessObject).toBe(nativeAccess);
        });

        it('tries the next default system string of the key system when the first one is rejected', async () => {
            // PlayReady has two default system strings: com.microsoft.playready, then .recommendation
            const nativeAccess = createNativeAccess(mediaKeys);
            requestMediaKeySystemAccess
                .mockRejectedValueOnce(new Error('unsupported'))
                .mockResolvedValueOnce(nativeAccess);

            const result = await model.requestKeySystemAccess([{ ks: keySystems.playready, configs }]);

            expect(requestMediaKeySystemAccess.mock.calls.map((call) => call[0])).toEqual([
                ProtectionConstants.PLAYREADY_KEYSTEM_STRING,
                ProtectionConstants.PLAYREADY_RECOMMENDATION_KEYSTEM_STRING
            ]);
            expect(result.data.keySystem).toBe(keySystems.playready);
            expect(result.data.selectedSystemString).toBe(ProtectionConstants.PLAYREADY_RECOMMENDATION_KEYSTEM_STRING);
        });

        it('requests the system strings of protData.systemStringPriority when the application defines them', async () => {
            requestMediaKeySystemAccess.mockResolvedValue(createNativeAccess(mediaKeys));
            const protData = { systemStringPriority: ['com.example.custom'] };

            const result = await model.requestKeySystemAccess([{ ks: keySystems.playready, configs, protData }]);

            expect(requestMediaKeySystemAccess).toHaveBeenCalledOnce();
            expect(requestMediaKeySystemAccess).toHaveBeenCalledWith('com.example.custom', configs);
            expect(result.data.selectedSystemString).toBe('com.example.custom');
        });

        it('tries the next key system when every system string of the first one is rejected', async () => {
            const nativeAccess = createNativeAccess(mediaKeys);
            requestMediaKeySystemAccess.mockImplementation((systemString) =>
                systemString === ProtectionConstants.WIDEVINE_KEYSTEM_STRING ?
                    Promise.reject(new Error('unsupported')) : Promise.resolve(nativeAccess));
            const onAccessComplete = listen(ProtectionEvents.KEY_SYSTEM_ACCESS_COMPLETE);

            const result = await model.requestKeySystemAccess([
                { ks: keySystems.widevine, configs },
                { ks: keySystems.playready, configs }
            ]);

            expect(result.data.keySystem).toBe(keySystems.playready);
            expect(result.data.selectedSystemString).toBe(ProtectionConstants.PLAYREADY_KEYSTEM_STRING);
            // Only the final result is dispatched, not the rejected attempt for Widevine
            expect(onAccessComplete).toHaveBeenCalledOnce();
            expect(onAccessComplete).toHaveBeenCalledWith(expect.objectContaining({ data: result.data }));
        });

        it('rejects with the last error and dispatches it when every key system is rejected', async () => {
            requestMediaKeySystemAccess
                .mockRejectedValueOnce(new Error('widevine unsupported'))
                .mockRejectedValueOnce(new Error('playready unsupported'))
                .mockRejectedValueOnce(new Error('playready recommendation unsupported'));
            const onAccessComplete = listen(ProtectionEvents.KEY_SYSTEM_ACCESS_COMPLETE);

            const result = model.requestKeySystemAccess([
                { ks: keySystems.widevine, configs },
                { ks: keySystems.playready, configs }
            ]);

            const expectedError = 'Key system access denied! playready recommendation unsupported';
            await expect(result).rejects.toEqual({ error: expectedError });
            expect(requestMediaKeySystemAccess).toHaveBeenCalledTimes(3);
            expect(onAccessComplete).toHaveBeenCalledOnce();
            expect(onAccessComplete).toHaveBeenCalledWith(expect.objectContaining({ error: expectedError }));
        });
    });

    describe('selectKeySystem', () => {
        it('creates the MediaKeys and attaches them to the media element when one is set', async () => {
            const videoElement = new FakeVideoElement();
            model.setMediaElement(videoElement);
            const keySystemAccess = new KeySystemAccess(keySystems.widevine, null);
            keySystemAccess.nativeMediaKeySystemAccessObject = createNativeAccess(mediaKeys);

            const result = await model.selectKeySystem(keySystemAccess);

            expect(result).toBe(keySystems.widevine);
            expect(keySystemAccess.nativeMediaKeySystemAccessObject.createMediaKeys).toHaveBeenCalledOnce();
            expect(videoElement.setMediaKeys).toHaveBeenCalledOnce();
            expect(videoElement.setMediaKeys).toHaveBeenCalledWith(mediaKeys);
        });

        it('resolves with the key system and creates sessions on the new MediaKeys when no element is set', async () => {
            const keySystemAccess = new KeySystemAccess(keySystems.widevine, null);
            keySystemAccess.nativeMediaKeySystemAccessObject = createNativeAccess(mediaKeys);

            const result = await model.selectKeySystem(keySystemAccess);
            model.createKeySession({ sessionType: 'temporary' });

            expect(result).toBe(keySystems.widevine);
            expect(mediaKeys.createSession).toHaveBeenCalledWith('temporary');
        });

        [
            {
                description: 'createMediaKeys() rejects',
                arrange: (nativeAccess) => nativeAccess.createMediaKeys.mockRejectedValue(new Error('no CDM')),
                videoElement: null
            },
            {
                description: 'setMediaKeys() rejects',
                arrange: () => {},
                videoElement: (() => {
                    const element = new FakeVideoElement();
                    element.setMediaKeys.mockRejectedValue(new Error('in use'));
                    return element;
                })
            }
        ].forEach(({ description, arrange, videoElement }) => {
            it(`rejects with an error naming the system string when ${description}`, async () => {
                if (videoElement) {
                    model.setMediaElement(videoElement());
                }
                const keySystemAccess = new KeySystemAccess(keySystems.widevine, null);
                keySystemAccess.nativeMediaKeySystemAccessObject = createNativeAccess(mediaKeys);
                arrange(keySystemAccess.nativeMediaKeySystemAccessObject);

                const result = model.selectKeySystem(keySystemAccess);

                await expect(result).rejects.toEqual({
                    error: 'Error selecting keys system (com.widevine.alpha)! Could not create MediaKeys -- TODO'
                });
            });
        });
    });

    describe('setMediaElement', () => {
        [
            { description: 'an ArrayBuffer', initData: new Uint8Array([1, 2, 3]).buffer },
            // Typed arrays are passed on as an ArrayBuffer with only the bytes of the view
            { description: 'a typed array', initData: new Uint8Array([1, 2, 3]) },
            { description: 'a typed array that is a view on a part of its buffer', initData: new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4) }
        ].forEach(({ description, initData }) => {
            it(`dispatches NEED_KEY with the init data when the element fires encrypted with ${description}`, () => {
                const videoElement = new FakeVideoElement();
                const onNeedKey = listen(ProtectionEvents.NEED_KEY);
                model.setMediaElement(videoElement);

                videoElement.fireEncrypted(initData, 'cenc');

                expect(onNeedKey).toHaveBeenCalledOnce();
                const needKey = onNeedKey.mock.calls[0][0].key;
                expect(needKey).toBeInstanceOf(NeedKey);
                expect(needKey.initData).toBeInstanceOf(ArrayBuffer);
                expect(new Uint8Array(needKey.initData)).toEqual(new Uint8Array([1, 2, 3]));
                expect(needKey.initDataType).toBe('cenc');
            });
        });

        it('does not dispatch NEED_KEY when the encrypted event has no init data', () => {
            const videoElement = new FakeVideoElement();
            const onNeedKey = listen(ProtectionEvents.NEED_KEY);
            model.setMediaElement(videoElement);

            videoElement.fireEncrypted(null, 'cenc');

            expect(onNeedKey).not.toHaveBeenCalled();
        });

        it('attaches the already created MediaKeys when the element is set after the key system', async () => {
            await selectKeySystem();
            const videoElement = new FakeVideoElement();

            model.setMediaElement(videoElement);

            expect(videoElement.setMediaKeys).toHaveBeenCalledOnce();
            expect(videoElement.setMediaKeys).toHaveBeenCalledWith(mediaKeys);
        });

        it('does not call setMediaKeys when no key system has been selected', () => {
            const videoElement = new FakeVideoElement();

            model.setMediaElement(videoElement);

            expect(videoElement.setMediaKeys).not.toHaveBeenCalled();
        });

        it('does nothing when the same element is set again', async () => {
            await selectKeySystem();
            const videoElement = new FakeVideoElement();
            model.setMediaElement(videoElement);

            model.setMediaElement(videoElement);

            expect(videoElement.setMediaKeys).toHaveBeenCalledOnce();
            expect(videoElement.setMediaKeys).toHaveBeenCalledWith(mediaKeys);
        });

        it('detaches the previous element when a new one is set', async () => {
            await selectKeySystem();
            const previousElement = new FakeVideoElement();
            const nextElement = new FakeVideoElement();
            const onNeedKey = listen(ProtectionEvents.NEED_KEY);
            model.setMediaElement(previousElement);

            model.setMediaElement(nextElement);
            previousElement.fireEncrypted(new ArrayBuffer(4), 'cenc');

            expect(previousElement.setMediaKeys).toHaveBeenLastCalledWith(null);
            expect(onNeedKey).not.toHaveBeenCalled();
            expect(nextElement.setMediaKeys).toHaveBeenCalledWith(mediaKeys);
        });

        it('stops listening to the element when the element is removed', () => {
            const videoElement = new FakeVideoElement();
            const onNeedKey = listen(ProtectionEvents.NEED_KEY);
            model.setMediaElement(videoElement);

            model.setMediaElement(null);
            videoElement.fireEncrypted(new ArrayBuffer(4), 'cenc');

            expect(videoElement.setMediaKeys).toHaveBeenCalledWith(null);
            expect(onNeedKey).not.toHaveBeenCalled();
        });

        it('listens for encrypted events of an element that has no setMediaKeys()', async () => {
            await selectKeySystem();
            const videoElement = new FakeVideoElement();
            delete videoElement.setMediaKeys;
            const onNeedKey = listen(ProtectionEvents.NEED_KEY);

            model.setMediaElement(videoElement);
            videoElement.fireEncrypted(new ArrayBuffer(4), 'cenc');
            model.setMediaElement(null);

            expect(onNeedKey).toHaveBeenCalledOnce();
        });
    });

    describe('setServerCertificate', () => {
        it('passes the certificate to the MediaKeys and dispatches SERVER_CERTIFICATE_UPDATED on success', async () => {
            await selectKeySystem();
            const certificate = new Uint8Array([1, 2, 3]).buffer;
            const onCertificateUpdated = listen(ProtectionEvents.SERVER_CERTIFICATE_UPDATED);

            await model.setServerCertificate(certificate);

            expect(mediaKeys.setServerCertificate).toHaveBeenCalledWith(certificate);
            expect(onCertificateUpdated).toHaveBeenCalledOnce();
            expect(onCertificateUpdated.mock.calls[0][0].error).toBeUndefined();
        });

        it('rejects and dispatches SERVER_CERTIFICATE_UPDATED with an error when the MediaKeys reject it', async () => {
            await selectKeySystem();
            const error = new DOMException('bad certificate', 'NotSupportedError');
            mediaKeys.setServerCertificate.mockRejectedValue(error);
            const onCertificateUpdated = listen(ProtectionEvents.SERVER_CERTIFICATE_UPDATED);

            await expect(model.setServerCertificate(new ArrayBuffer(4))).rejects.toBe(error);

            expect(onCertificateUpdated).toHaveBeenCalledOnce();
            expect(onCertificateUpdated.mock.calls[0][0].error).toEqual(new DashJSError(
                ProtectionErrors.SERVER_CERTIFICATE_UPDATED_ERROR_CODE,
                ProtectionErrors.SERVER_CERTIFICATE_UPDATED_ERROR_MESSAGE + 'NotSupportedError'
            ));
        });
    });

    describe('createKeySession', () => {
        it('throws when no key system has been selected', () => {
            expect(() => model.createKeySession({ sessionType: 'temporary' }))
                .toThrow('Can not create sessions until you have selected a key system');
        });

        [
            { keySystem: 'widevine', metadata: { initData: new ArrayBuffer(8) }, dataType: 'cenc' },
            { keySystem: 'clearkey', metadata: { initData: new ArrayBuffer(8) }, dataType: 'keyids' },
            { keySystem: 'clearkey', metadata: { protData: { clearkeys: { kid: 'key' } } }, dataType: 'keyids' },
            // ClearKey without init data and without clearkeys in protData falls back to cenc
            { keySystem: 'clearkey', metadata: { protData: {} }, dataType: 'cenc' },
            { keySystem: 'clearkey', metadata: {}, dataType: 'cenc' },
            { keySystem: 'fairplay', metadata: { initData: new ArrayBuffer(8) }, dataType: 'sinf' }
        ].forEach(({ keySystem, metadata, dataType }) => {
            it(`generates the request with init data type ${dataType} for ${keySystem} with ${JSON.stringify(Object.keys(metadata))}`, async () => {
                await selectKeySystem(keySystems[keySystem]);

                model.createKeySession({ sessionType: 'temporary', ...metadata });

                const session = mediaKeys.sessions[0];
                expect(session.generateRequest).toHaveBeenCalledOnce();
                expect(session.generateRequest).toHaveBeenCalledWith(dataType, metadata.initData);
            });
        });

        it('creates a session token and dispatches KEY_SESSION_CREATED when generateRequest() succeeds', async () => {
            await selectKeySystem();
            const initData = new ArrayBuffer(8);
            const onSessionCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);

            model.createKeySession({ sessionType: 'persistent-license', keyId: KEY_ID, initData });
            await flushPromises();

            expect(mediaKeys.createSession).toHaveBeenCalledWith('persistent-license');
            const tokens = model.getSessionTokens();
            expect(tokens).toHaveLength(1);
            const token = tokens[0];
            expect(token.session).toBe(mediaKeys.sessions[0]);
            expect(token.initData).toBe(initData);
            expect(token.getKeyId()).toBe(KEY_ID);
            expect(token.normalizedKeyId).toBe('1077efecc0b24d02ace33c1e52e2fb4b');
            expect(token.getSessionType()).toBe('persistent-license');
            expect(token.getSessionId()).toBe('generated-session-id');
            expect(token.hasTriggeredKeyStatusMapUpdate).toBe(false);
            expect(onSessionCreated).toHaveBeenCalledOnce();
            expect(onSessionCreated).toHaveBeenCalledWith(expect.objectContaining({ data: token }));
            expect(onSessionCreated.mock.calls[0][0].error).toBeUndefined();
        });

        [
            { description: 'missing', keyId: undefined },
            { description: 'not a string', keyId: 12345 }
        ].forEach(({ description, keyId }) => {
            it(`sets an empty normalized key ID when the key ID is ${description}`, async () => {
                await selectKeySystem();

                const token = await createSession({ keyId });

                expect(token.normalizedKeyId).toBe('');
            });
        });

        it('removes the session token and dispatches KEY_SESSION_CREATED with an error when generateRequest() fails', async () => {
            await selectKeySystem();
            const generateRequest = vi.fn().mockRejectedValue(new DOMException('rejected', 'InvalidStateError'));
            mediaKeys.createSession.mockImplementationOnce((sessionType) => {
                const session = new FakeMediaKeySession(sessionType);
                session.generateRequest = generateRequest;
                return session;
            });
            const onSessionCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);

            model.createKeySession({ sessionType: 'temporary', initData: new ArrayBuffer(8) });
            await flushPromises();

            expect(generateRequest).toHaveBeenCalledOnce();
            expect(model.getSessionTokens()).toEqual([]);
            expect(onSessionCreated).toHaveBeenCalledOnce();
            expect(onSessionCreated).toHaveBeenCalledWith(expect.objectContaining({
                data: null,
                error: new DashJSError(
                    ProtectionErrors.KEY_SESSION_CREATED_ERROR_CODE,
                    ProtectionErrors.KEY_SESSION_CREATED_ERROR_MESSAGE +
                    'Error generating key request -- InvalidStateError'
                )
            }));
        });
    });

    describe('session events', () => {
        let token;
        let session;

        beforeEach(async () => {
            await selectKeySystem();
            token = await createSession({ keyId: KEY_ID });
            session = token.session;
        });

        [
            { description: 'an ArrayBuffer', message: new Uint8Array([7, 8]).buffer },
            // Typed arrays are passed on as an ArrayBuffer with only the bytes of the view
            { description: 'a typed array', message: new Uint8Array([7, 8]) },
            { description: 'a typed array that is a view on a part of its buffer', message: new Uint8Array([9, 7, 8, 9]).subarray(1, 3) }
        ].forEach(({ description, message }) => {
            it(`dispatches INTERNAL_KEY_MESSAGE when the session fires a message with ${description}`, () => {
                const onKeyMessage = listen(ProtectionEvents.INTERNAL_KEY_MESSAGE);

                session.fireMessage(message, 'license-renewal');

                expect(onKeyMessage).toHaveBeenCalledOnce();
                const keyMessage = onKeyMessage.mock.calls[0][0].data;
                expect(keyMessage).toEqual(new KeyMessage(token, keyMessage.message, undefined, 'license-renewal'));
                expect(keyMessage.message).toBeInstanceOf(ArrayBuffer);
                expect(new Uint8Array(keyMessage.message)).toEqual(new Uint8Array([7, 8]));
            });
        });

        it('dispatches a license-request key message when the message has no messageType', () => {
            const onKeyMessage = listen(ProtectionEvents.INTERNAL_KEY_MESSAGE);

            session.fireMessage(new ArrayBuffer(2), undefined);

            expect(onKeyMessage.mock.calls[0][0].data.messageType).toBe('license-request');
        });

        // MediaKeyStatusMap.forEach passes (status, keyId) in current browsers, older Edge passed (keyId, status)
        [
            {
                description: 'status before key ID',
                keyStatuses: () => new Map([[new Uint8Array([1]).buffer, 'usable']]),
                expected: (keyId) => [{ status: 'usable', keyId }]
            },
            {
                description: 'key ID before status',
                keyStatuses: () => new Map([['expired', new Uint8Array([2]).buffer]]),
                expected: (keyId) => [{ status: 'expired', keyId }]
            },
            {
                description: 'no arguments',
                keyStatuses: () => ({ forEach: (callback) => callback() }),
                expected: () => [{ status: undefined, keyId: undefined }]
            },
            {
                description: 'empty entries',
                keyStatuses: () => ({ forEach: (callback) => callback(null, '') }),
                expected: () => [{ status: undefined, keyId: undefined }]
            }
        ].forEach(({ description, keyStatuses, expected }) => {
            it(`dispatches the parsed key statuses when keystatuseschange passes ${description}`, () => {
                session.keyStatuses = keyStatuses();
                const keyId = session.keyStatuses instanceof Map ?
                    [...session.keyStatuses.entries()][0].find((entry) => entry instanceof ArrayBuffer) : undefined;
                const onStatusesChanged = listen(ProtectionEvents.KEY_STATUSES_CHANGED);
                const onInternalStatusesChanged = listen(ProtectionEvents.INTERNAL_KEY_STATUSES_CHANGED);

                session.fireKeyStatusesChange();

                expect(onStatusesChanged).toHaveBeenCalledOnce();
                expect(onStatusesChanged).toHaveBeenCalledWith(expect.objectContaining({ data: token }));
                expect(onInternalStatusesChanged).toHaveBeenCalledOnce();
                expect(onInternalStatusesChanged).toHaveBeenCalledWith(expect.objectContaining({
                    parsedKeyStatuses: expected(keyId),
                    sessionToken: token
                }));
            });
        });

        it('removes the token and dispatches KEY_SESSION_CLOSED when the session is closed by the CDM', async () => {
            const onSessionClosed = listen(ProtectionEvents.KEY_SESSION_CLOSED);

            session.resolveClosed();
            await flushPromises();

            expect(model.getSessionTokens()).toEqual([]);
            expect(onSessionClosed).toHaveBeenCalledOnce();
            expect(onSessionClosed).toHaveBeenCalledWith(expect.objectContaining({ data: 'generated-session-id' }));
        });

        it('exposes the expiration time and the key statuses of the session', () => {
            session.expiration = 1700000000000;
            const keyStatuses = new Map([[new ArrayBuffer(1), 'usable']]);
            session.keyStatuses = keyStatuses;

            expect(token.getExpirationTime()).toBe(1700000000000);
            expect(token.getKeyStatuses()).toBe(keyStatuses);
        });

        [
            { statuses: [], usable: false },
            { statuses: ['expired', 'output-restricted'], usable: false },
            { statuses: ['expired', 'usable'], usable: true }
        ].forEach(({ statuses, usable }) => {
            it(`reports usable=${usable} when the key statuses are [${statuses}]`, () => {
                session.keyStatuses = new Map(statuses.map((status, i) => [new Uint8Array([i]).buffer, status]));

                expect(token.getUsable()).toBe(usable);
            });
        });
    });

    describe('updateKeySession', () => {
        it('passes the license to the session and dispatches KEY_SESSION_UPDATED', async () => {
            await selectKeySystem();
            const token = await createSession();
            const license = new Uint8Array([9, 9]).buffer;
            const onSessionUpdated = listen(ProtectionEvents.KEY_SESSION_UPDATED);

            model.updateKeySession(token, license);
            await flushPromises();

            expect(token.session.update).toHaveBeenCalledWith(license);
            expect(onSessionUpdated).toHaveBeenCalledOnce();
        });

        it('passes the JWK of the key set to the session when the key system is ClearKey', async () => {
            await selectKeySystem(keySystems.clearkey);
            const token = await createSession();
            const jwk = new Uint8Array([1]).buffer;
            const keySet = { toJWK: vi.fn(() => jwk) };

            model.updateKeySession(token, keySet);

            expect(keySet.toJWK).toHaveBeenCalledOnce();
            expect(token.session.update).toHaveBeenCalledWith(jwk);
        });

        it('dispatches KEY_ERROR with the session token when update() fails', async () => {
            await selectKeySystem();
            const token = await createSession();
            token.session.update.mockRejectedValue(new DOMException('bad license', 'TypeError'));
            const onKeyError = listen(ProtectionEvents.KEY_ERROR);
            const onSessionUpdated = listen(ProtectionEvents.KEY_SESSION_UPDATED);

            model.updateKeySession(token, new ArrayBuffer(2));
            await flushPromises();

            expect(onSessionUpdated).not.toHaveBeenCalled();
            expect(onKeyError).toHaveBeenCalledOnce();
            expect(onKeyError).toHaveBeenCalledWith(expect.objectContaining({
                error: new DashJSError(ProtectionErrors.MEDIA_KEYERR_CODE, 'Error sending update() message! TypeError', token)
            }));
        });
    });

    describe('loadKeySession', () => {
        it('throws when no key system has been selected', () => {
            expect(() => model.loadKeySession({ sessionId: 'stored-session' }))
                .toThrow('Can not load sessions until you have selected a key system');
        });

        it('loads the persisted session and dispatches KEY_SESSION_CREATED with its token', async () => {
            await selectKeySystem();
            const onSessionCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);

            model.loadKeySession({ sessionId: 'stored-session', sessionType: 'persistent-license', keyId: KEY_ID });
            await flushPromises();

            const session = mediaKeys.sessions[0];
            expect(mediaKeys.createSession).toHaveBeenCalledWith('persistent-license');
            expect(session.load).toHaveBeenCalledWith('stored-session');
            const token = model.getSessionTokens()[0];
            expect(token.sessionId).toBe('stored-session');
            expect(token.getSessionId()).toBe('stored-session');
            // Loaded sessions already have their keys, the key status map must not wait for a license
            expect(token.hasTriggeredKeyStatusMapUpdate).toBe(true);
            expect(onSessionCreated).toHaveBeenCalledOnce();
            expect(onSessionCreated).toHaveBeenCalledWith(expect.objectContaining({ data: token }));
        });

        it('ignores a session ID that is already loaded', async () => {
            await selectKeySystem();
            model.loadKeySession({ sessionId: 'stored-session', sessionType: 'persistent-license' });

            model.loadKeySession({ sessionId: 'stored-session', sessionType: 'persistent-license' });

            expect(mediaKeys.createSession).toHaveBeenCalledOnce();
            expect(model.getSessionTokens()).toHaveLength(1);
            expect(logger.warn).toHaveBeenCalledWith('DRM: Ignoring session ID because we have already seen it!');
        });

        it('loads a second session when its session ID differs from the loaded one', async () => {
            await selectKeySystem();
            model.loadKeySession({ sessionId: 'stored-session-a', sessionType: 'persistent-license' });

            model.loadKeySession({ sessionId: 'stored-session-b', sessionType: 'persistent-license' });

            expect(mediaKeys.createSession).toHaveBeenCalledTimes(2);
            expect(mediaKeys.sessions[1].load).toHaveBeenCalledWith('stored-session-b');
            expect(model.getSessionTokens().map((token) => token.sessionId))
                .toEqual(['stored-session-a', 'stored-session-b']);
        });

        [
            {
                description: 'load() resolves with false',
                load: () => Promise.resolve(false),
                message: 'Could not load session! Invalid Session ID (stored-session)'
            },
            {
                description: 'load() rejects',
                load: () => Promise.reject(new DOMException('no such session', 'NotFoundError')),
                message: 'Could not load session (stored-session)! NotFoundError'
            }
        ].forEach(({ description, load, message }) => {
            it(`removes the token and dispatches KEY_SESSION_CREATED with an error when ${description}`, async () => {
                await selectKeySystem();
                mediaKeys.createSession.mockImplementationOnce((sessionType) => {
                    const session = new FakeMediaKeySession(sessionType);
                    session.load = vi.fn(load);
                    return session;
                });
                const onSessionCreated = listen(ProtectionEvents.KEY_SESSION_CREATED);

                model.loadKeySession({ sessionId: 'stored-session', sessionType: 'persistent-license' });
                await flushPromises();

                expect(model.getSessionTokens()).toEqual([]);
                expect(onSessionCreated).toHaveBeenCalledOnce();
                expect(onSessionCreated).toHaveBeenCalledWith(expect.objectContaining({
                    data: null,
                    error: new DashJSError(ProtectionErrors.KEY_SESSION_CREATED_ERROR_CODE,
                        ProtectionErrors.KEY_SESSION_CREATED_ERROR_MESSAGE + message)
                }));
            });
        });
    });

    describe('removeKeySession', () => {
        it('removes the session and dispatches KEY_SESSION_REMOVED with the session ID', async () => {
            await selectKeySystem();
            const token = await createSession();
            const onSessionRemoved = listen(ProtectionEvents.KEY_SESSION_REMOVED);

            model.removeKeySession(token);
            await flushPromises();

            expect(token.session.remove).toHaveBeenCalledOnce();
            expect(onSessionRemoved).toHaveBeenCalledOnce();
            expect(onSessionRemoved).toHaveBeenCalledWith(expect.objectContaining({ data: 'generated-session-id' }));
        });

        it('dispatches KEY_SESSION_REMOVED with an error when remove() fails', async () => {
            await selectKeySystem();
            const token = await createSession();
            token.session.remove.mockRejectedValue(new DOMException('not persistent', 'InvalidAccessError'));
            const onSessionRemoved = listen(ProtectionEvents.KEY_SESSION_REMOVED);

            model.removeKeySession(token);
            await flushPromises();

            expect(onSessionRemoved).toHaveBeenCalledOnce();
            expect(onSessionRemoved).toHaveBeenCalledWith(expect.objectContaining({
                data: null,
                error: 'Error removing session (generated-session-id). InvalidAccessError'
            }));
        });
    });

    describe('closeKeySession', () => {
        it('closes the session and stops forwarding its events', async () => {
            await selectKeySystem();
            const token = await createSession();
            const onKeyMessage = listen(ProtectionEvents.INTERNAL_KEY_MESSAGE);
            const onStatusesChanged = listen(ProtectionEvents.KEY_STATUSES_CHANGED);

            model.closeKeySession(token);
            token.session.fireMessage(new ArrayBuffer(2), 'license-request');
            token.session.fireKeyStatusesChange();

            expect(token.session.close).toHaveBeenCalledOnce();
            expect(onKeyMessage).not.toHaveBeenCalled();
            expect(onStatusesChanged).not.toHaveBeenCalled();
        });

        it('removes the token and dispatches KEY_SESSION_CLOSED with an error when close() fails', async () => {
            await selectKeySystem();
            const token = await createSession();
            token.session.close.mockRejectedValue(new DOMException('closing failed', 'InvalidStateError'));
            const onSessionClosed = listen(ProtectionEvents.KEY_SESSION_CLOSED);

            model.closeKeySession(token);
            await flushPromises();

            expect(model.getSessionTokens()).toEqual([]);
            expect(onSessionClosed).toHaveBeenCalledOnce();
            expect(onSessionClosed).toHaveBeenCalledWith(expect.objectContaining({
                data: null,
                error: 'Error closing session (generated-session-id) InvalidStateError'
            }));
        });

        [
            { description: 'no token', token: undefined },
            { description: 'a token without a session', token: {} }
        ].forEach(({ description, token }) => {
            it(`throws a TypeError when called with ${description}`, () => {
                // Current behaviour, not the intended one (#5252): _closeKeySessionInternal returns the function
                // Promise.resolve instead of a promise, so closeKeySession() fails on .catch()
                expect(() => model.closeKeySession(token)).toThrow(TypeError);
            });
        });
    });

    describe('getAllInitData', () => {
        it('returns the init data of all sessions that have init data', async () => {
            await selectKeySystem();
            const initDataA = new ArrayBuffer(4);
            const initDataB = new ArrayBuffer(6);
            await createSession({ initData: initDataA });
            await createSession({ initData: undefined });
            await createSession({ initData: initDataB });

            const result = model.getAllInitData();

            expect(result).toHaveLength(2);
            expect(result[0]).toBe(initDataA);
            expect(result[1]).toBe(initDataB);
        });
    });

    describe('stop', () => {
        function setStatus(token, status) {
            token.session.keyStatuses = new Map([[new ArrayBuffer(1), status]]);
        }

        it('closes and removes the sessions without usable keys and keeps the others', async () => {
            await selectKeySystem();
            const usable = await createSession();
            const expired = await createSession();
            setStatus(usable, 'usable');
            setStatus(expired, 'expired');

            model.stop();

            expect(expired.session.close).toHaveBeenCalledOnce();
            expect(usable.session.close).not.toHaveBeenCalled();
            expect(model.getSessionTokens()).toEqual([usable]);
        });

        it('skips the session that follows a removed session', async () => {
            await selectKeySystem();
            const first = await createSession();
            const second = await createSession();
            setStatus(first, 'expired');
            setStatus(second, 'expired');

            model.stop();

            expect(first.session.close).toHaveBeenCalledOnce();
            // Current behaviour, not the intended one (#5251): stop() splices sessionTokens while iterating it with
            // an index, so the session after a removed one is never checked
            expect(second.session.close).not.toHaveBeenCalled();
            expect(model.getSessionTokens()).toEqual([second]);
        });
    });

    describe('reset', () => {
        it('dispatches TEARDOWN_COMPLETE when there are no sessions', () => {
            const onTeardownComplete = listen(ProtectionEvents.TEARDOWN_COMPLETE);

            model.reset();

            expect(onTeardownComplete).toHaveBeenCalledOnce();
        });

        it('closes the session and dispatches TEARDOWN_COMPLETE when no element is set', async () => {
            await selectKeySystem();
            const token = await createSession();
            // close() stays pending
            token.session.close.mockReturnValue(new Promise(() => {}));
            const onTeardownComplete = listen(ProtectionEvents.TEARDOWN_COMPLETE);

            model.reset();

            expect(token.session.close).toHaveBeenCalledOnce();
            expect(model.getSessionTokens()).toEqual([]);
            // Current behaviour, not the intended one (#5251): reset() ignores the promise of close() and reports
            // the teardown as complete while the session is still closing
            expect(onTeardownComplete).toHaveBeenCalledOnce();
        });

        it('detaches the MediaKeys from the element before it dispatches TEARDOWN_COMPLETE', async () => {
            await selectKeySystem();
            const videoElement = new FakeVideoElement();
            model.setMediaElement(videoElement);
            const token = await createSession();
            let resolveSetMediaKeys;
            videoElement.setMediaKeys.mockReturnValueOnce(new Promise((resolve) => {
                resolveSetMediaKeys = resolve;
            }));
            const onTeardownComplete = listen(ProtectionEvents.TEARDOWN_COMPLETE);
            const onNeedKey = listen(ProtectionEvents.NEED_KEY);

            model.reset();
            videoElement.fireEncrypted(new ArrayBuffer(4), 'cenc');
            await flushPromises();
            const teardownBeforeDetach = onTeardownComplete.mock.calls.length;
            resolveSetMediaKeys();
            await flushPromises();

            expect(token.session.close).toHaveBeenCalledOnce();
            expect(videoElement.setMediaKeys).toHaveBeenLastCalledWith(null);
            expect(onNeedKey).not.toHaveBeenCalled();
            expect(teardownBeforeDetach).toBe(0);
            expect(onTeardownComplete).toHaveBeenCalledOnce();
        });

        it('closes only every second session and does not dispatch TEARDOWN_COMPLETE when there are two', async () => {
            await selectKeySystem();
            const first = await createSession();
            const second = await createSession();
            const onTeardownComplete = listen(ProtectionEvents.TEARDOWN_COMPLETE);

            model.reset();
            await flushPromises();

            expect(first.session.close).toHaveBeenCalledOnce();
            // Current behaviour, not the intended one (#5251): reset() removes each token from sessionTokens while it
            // iterates the list by index, so the second session is never closed and the list never becomes empty
            expect(second.session.close).not.toHaveBeenCalled();
            expect(model.getSessionTokens()).toEqual([second]);
            expect(onTeardownComplete).not.toHaveBeenCalled();
        });
    });
});
