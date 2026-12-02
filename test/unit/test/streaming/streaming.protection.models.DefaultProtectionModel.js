import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import DefaultProtectionModel from '../../../../src/streaming/protection/models/DefaultProtectionModel.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import EventBus from '../../../../src/core/EventBus.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('DefaultProtectionModel', () => {
    let context, eventBus, protectionModel;

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        protectionModel = DefaultProtectionModel(context).create({
            eventBus,
            events: ProtectionEvents,
            debug: new DebugMock()
        });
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
        const videoElement = new EventTarget();
        protectionModel.setMediaElement(videoElement);

        videoElement.dispatchEvent(Object.assign(new Event('encrypted'), { initData: partialView(), initDataType: 'cenc' }));

        const key = onNeedKey.mock.calls[0][0].key;
        expect(key.initData).toBeInstanceOf(ArrayBuffer);
        expect(bytesOf(key.initData)).toEqual([3, 4, 5]);
        expect(key.initDataType).toBe('cenc');
    });

    it('passes only the bytes of a key message view with the internal key message event', async () => {
        const onKeyMessage = vi.fn();
        eventBus.on(ProtectionEvents.INTERNAL_KEY_MESSAGE, onKeyMessage);
        const session = Object.assign(new EventTarget(), {
            closed: new Promise(() => {}),
            generateRequest: () => Promise.resolve(),
            close: () => Promise.resolve()
        });
        await protectionModel.selectKeySystem({
            keySystem: { systemString: 'com.widevine.alpha' },
            nativeMediaKeySystemAccessObject: {
                createMediaKeys: () => Promise.resolve({ createSession: () => session })
            }
        });
        protectionModel.createKeySession({ initData: new ArrayBuffer(4), sessionType: 'temporary' });

        session.dispatchEvent(Object.assign(new Event('message'), { message: partialView(), messageType: 'license-request' }));

        const keyMessage = onKeyMessage.mock.calls[0][0].data;
        expect(keyMessage.message).toBeInstanceOf(ArrayBuffer);
        expect(bytesOf(keyMessage.message)).toEqual([3, 4, 5]);
    });
});
