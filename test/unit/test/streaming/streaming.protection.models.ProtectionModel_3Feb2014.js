import ProtectionModel_3Feb2014 from '../../../../src/streaming/protection/models/ProtectionModel_3Feb2014.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import EventBus from '../../../../src/core/EventBus.js';
import DebugMock from '../../mocks/DebugMock.js';

import {expect} from 'chai';
import sinon from 'sinon';

describe('ProtectionModel_3Feb2014', function () {
    const context = {};
    const eventBus = EventBus(context).getInstance();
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
    let protectionModel, session;

    beforeEach(function () {
        session = Object.assign(new EventTarget(), { sessionId: 'session-1', close: sinon.spy() });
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

    afterEach(function () {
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

    it('should pass only the bytes of an initData view with the need key event', function () {
        const onNeedKey = sinon.spy();
        eventBus.on(ProtectionEvents.NEED_KEY, onNeedKey);
        const videoElement = new EventTarget();
        protectionModel.setMediaElement(videoElement);

        videoElement.dispatchEvent(Object.assign(new Event('needkey'), { initData: partialView() }));

        const key = onNeedKey.firstCall.args[0].key;
        expect(key.initData).to.be.instanceOf(ArrayBuffer);
        expect(bytesOf(key.initData)).to.deep.equal([3, 4, 5]);
    });

    it('should pass only the bytes of a key message view with the internal key message event', async function () {
        const onKeyMessage = sinon.spy();
        eventBus.on(ProtectionEvents.INTERNAL_KEY_MESSAGE, onKeyMessage);
        await protectionModel.selectKeySystem({
            keySystem: { systemString: 'com.widevine.alpha' },
            ksConfiguration: { videoCapabilities: [{ contentType: 'video/mp4' }] }
        });
        protectionModel.createKeySession({ initData: new ArrayBuffer(4) });

        session.dispatchEvent(Object.assign(new Event('keymessage'), { message: partialView() }));

        const keyMessage = onKeyMessage.firstCall.args[0].data;
        expect(keyMessage.message).to.be.instanceOf(ArrayBuffer);
        expect(bytesOf(keyMessage.message)).to.deep.equal([3, 4, 5]);
    });
});
