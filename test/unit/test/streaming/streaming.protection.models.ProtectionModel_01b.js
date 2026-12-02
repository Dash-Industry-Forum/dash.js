import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import ProtectionModel_01b from '../../../../src/streaming/protection/models/ProtectionModel_01b.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import EventBus from '../../../../src/core/EventBus.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('ProtectionModel_01b', () => {
    const api = {
        needkey: 'needkey',
        keyerror: 'keyerror',
        keymessage: 'keymessage',
        keyadded: 'keyadded',
        generateKeyRequest: 'generateKeyRequest',
        cancelKeyRequest: 'cancelKeyRequest'
    };
    let context, eventBus, protectionModel, videoElement;

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        protectionModel = ProtectionModel_01b(context).create({
            eventBus,
            events: ProtectionEvents,
            debug: new DebugMock(),
            api,
            errHandler: { error: vi.fn() }
        });
        videoElement = Object.assign(new EventTarget(), {
            generateKeyRequest: vi.fn(),
            cancelKeyRequest: vi.fn()
        });
        protectionModel.setMediaElement(videoElement);
    });

    afterEach(() => {
        protectionModel.reset();
        eventBus.reset();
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

        videoElement.dispatchEvent(Object.assign(new Event('needkey'), { initData: partialView() }));

        const key = onNeedKey.mock.calls[0][0].key;
        expect(key.initData).toBeInstanceOf(ArrayBuffer);
        expect(bytesOf(key.initData)).toEqual([3, 4, 5]);
    });

    it('passes only the bytes of a key message view with the internal key message event', async () => {
        const onKeyMessage = vi.fn();
        eventBus.on(ProtectionEvents.INTERNAL_KEY_MESSAGE, onKeyMessage);
        await protectionModel.selectKeySystem({ keySystem: { systemString: 'com.widevine.alpha' } });
        protectionModel.createKeySession({ initData: new ArrayBuffer(4) });

        videoElement.dispatchEvent(Object.assign(new Event('keymessage'), { message: partialView(), sessionId: 'session-1' }));

        const keyMessage = onKeyMessage.mock.calls[0][0].data;
        expect(keyMessage.message).toBeInstanceOf(ArrayBuffer);
        expect(bytesOf(keyMessage.message)).toEqual([3, 4, 5]);
    });
});
