import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import ProtectionModel_3Feb2014 from '../../../../src/streaming/protection/models/ProtectionModel_3Feb2014.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import EventBus from '../../../../src/core/EventBus.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('ProtectionModel_3Feb2014', () => {
    const api = {
        needkey: 'needkey',
        MediaKeys: 'DashjsTestMediaKeys_3Feb2014',
        setMediaKeys: 'setMediaKeys',
        error: 'keyerror',
        message: 'keymessage',
        ready: 'keyadded',
        close: 'keyclose',
        release: 'close'
    };
    let context, eventBus, protectionModel, session;

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        session = Object.assign(new EventTarget(), { sessionId: 'session-1', close: vi.fn() });
        window[api.MediaKeys] = function () {
            this.createSession = () => session;
        };
        protectionModel = ProtectionModel_3Feb2014(context).create({
            eventBus,
            events: ProtectionEvents,
            debug: new DebugMock(),
            api
        });
    });

    afterEach(() => {
        protectionModel.reset();
        eventBus.reset();
        delete window[api.MediaKeys];
    });

    // A Uint8Array that is a view on the bytes 3, 4 and 5 of a larger buffer
    function partialView() {
        return new Uint8Array([1, 2, 3, 4, 5, 6]).subarray(2, 5);
    }

    function bytesOf(arrayBuffer) {
        return Array.from(new Uint8Array(arrayBuffer));
    }

    it('passes only the bytes of an initData view with the need key event', () => {
        const onNeedKey = vi.fn();
        eventBus.on(ProtectionEvents.NEED_KEY, onNeedKey);
        const videoElement = new EventTarget();
        protectionModel.setMediaElement(videoElement);

        videoElement.dispatchEvent(Object.assign(new Event('needkey'), { initData: partialView() }));

        const key = onNeedKey.mock.calls[0][0].key;
        expect(key.initData).toBeInstanceOf(ArrayBuffer);
        expect(bytesOf(key.initData)).toEqual([3, 4, 5]);
    });

    it('passes only the bytes of a key message view with the internal key message event', async () => {
        const onKeyMessage = vi.fn();
        eventBus.on(ProtectionEvents.INTERNAL_KEY_MESSAGE, onKeyMessage);
        await protectionModel.selectKeySystem({
            keySystem: { systemString: 'com.widevine.alpha' },
            ksConfiguration: { videoCapabilities: [{ contentType: 'video/mp4' }] }
        });
        protectionModel.createKeySession({ initData: new ArrayBuffer(4) });

        session.dispatchEvent(Object.assign(new Event('keymessage'), { message: partialView() }));

        const keyMessage = onKeyMessage.mock.calls[0][0].data;
        expect(keyMessage.message).toBeInstanceOf(ArrayBuffer);
        expect(bytesOf(keyMessage.message)).toEqual([3, 4, 5]);
    });
});
