import DefaultProtectionModel from '../../../../src/streaming/protection/models/DefaultProtectionModel.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import EventBus from '../../../../src/core/EventBus.js';
import DebugMock from '../../mocks/DebugMock.js';

import {expect} from 'chai';
import sinon from 'sinon';

describe('DefaultProtectionModel', function () {
    const context = {};
    const eventBus = EventBus(context).getInstance();
    let protectionModel;

    beforeEach(function () {
        protectionModel = DefaultProtectionModel(context).create({
            eventBus,
            events: ProtectionEvents,
            debug: new DebugMock()
        });
    });

    afterEach(function () {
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

    it('should pass only the bytes of an initData view with the need key event', function () {
        const onNeedKey = sinon.spy();
        eventBus.on(ProtectionEvents.NEED_KEY, onNeedKey);
        const videoElement = new EventTarget();
        protectionModel.setMediaElement(videoElement);

        videoElement.dispatchEvent(Object.assign(new Event('encrypted'), { initData: partialView(), initDataType: 'cenc' }));

        const key = onNeedKey.firstCall.args[0].key;
        expect(key.initData).to.be.instanceOf(ArrayBuffer);
        expect(bytesOf(key.initData)).to.deep.equal([3, 4, 5]);
        expect(key.initDataType).to.equal('cenc');
    });

    it('should pass only the bytes of a key message view with the internal key message event', async function () {
        const onKeyMessage = sinon.spy();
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

        const keyMessage = onKeyMessage.firstCall.args[0].data;
        expect(keyMessage.message).to.be.instanceOf(ArrayBuffer);
        expect(bytesOf(keyMessage.message)).to.deep.equal([3, 4, 5]);
    });
});
