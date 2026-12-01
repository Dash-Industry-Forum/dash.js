import ProtectionModel_01b from '../../../../src/streaming/protection/models/ProtectionModel_01b.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import EventBus from '../../../../src/core/EventBus.js';
import DebugMock from '../../mocks/DebugMock.js';

import {expect} from 'chai';
import sinon from 'sinon';

describe('ProtectionModel_01b', function () {
    const context = {};
    const eventBus = EventBus(context).getInstance();
    const api = {
        needkey: 'needkey',
        keyerror: 'keyerror',
        keymessage: 'keymessage',
        keyadded: 'keyadded',
        generateKeyRequest: 'generateKeyRequest',
        cancelKeyRequest: 'cancelKeyRequest'
    };
    let protectionModel, videoElement;

    beforeEach(function () {
        protectionModel = ProtectionModel_01b(context).create({
            eventBus,
            events: ProtectionEvents,
            debug: new DebugMock(),
            api,
            errHandler: { error: sinon.spy() }
        });
        videoElement = Object.assign(new EventTarget(), {
            generateKeyRequest: sinon.spy(),
            cancelKeyRequest: sinon.spy()
        });
        protectionModel.setMediaElement(videoElement);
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

        videoElement.dispatchEvent(Object.assign(new Event('needkey'), { initData: partialView() }));

        const key = onNeedKey.firstCall.args[0].key;
        expect(key.initData).to.be.instanceOf(ArrayBuffer);
        expect(bytesOf(key.initData)).to.deep.equal([3, 4, 5]);
    });

    it('should pass only the bytes of a key message view with the internal key message event', async function () {
        const onKeyMessage = sinon.spy();
        eventBus.on(ProtectionEvents.INTERNAL_KEY_MESSAGE, onKeyMessage);
        await protectionModel.selectKeySystem({ keySystem: { systemString: 'com.widevine.alpha' } });
        protectionModel.createKeySession({ initData: new ArrayBuffer(4) });

        videoElement.dispatchEvent(Object.assign(new Event('keymessage'), { message: partialView(), sessionId: 'session-1' }));

        const keyMessage = onKeyMessage.firstCall.args[0].data;
        expect(keyMessage.message).to.be.instanceOf(ArrayBuffer);
        expect(bytesOf(keyMessage.message)).to.deep.equal([3, 4, 5]);
    });
});
