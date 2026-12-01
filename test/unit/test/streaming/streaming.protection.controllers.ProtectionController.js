import ProtectionController from '../../../../src/streaming/protection/controllers/ProtectionController.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import ProtectionErrors from '../../../../src/streaming/protection/errors/ProtectionErrors.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import EventBus from '../../../../src/core/EventBus.js';
import DebugMock from '../../mocks/DebugMock.js';
import ProtectionKeyControllerMock from '../../mocks/ProtectionKeyControllerMock.js';
import ProtectionModelMock from '../../mocks/ProtectionModelMock.js';
import CommonEncryption from '../../../../src/streaming/protection/CommonEncryption.js';
import NeedKey from '../../../../src/streaming/protection/vo/NeedKey.js';
import Settings from '../../../../src/core/Settings.js';
import CmcdController from '../../../../src/streaming/controllers/CmcdController.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import {HTTPRequest} from '../../../../src/streaming/vo/metrics/HTTPRequest.js';

import {expect} from 'chai';
import sinon from 'sinon';
import {fakeXhr} from 'nise';

const context = {};
const eventBus = EventBus(context).getInstance();
let protectionController;

describe('ProtectionController', function () {
    describe('Not well initialized', function () {
        beforeEach(function () {
            protectionController = ProtectionController(context).create({
                debug: new DebugMock(),
                events: ProtectionEvents,
                eventBus
            });
        });

        afterEach(function () {
            expect(protectionController.reset.bind(protectionController)).to.throw('Missing config parameter(s)');
        });
        it('should throw an exception when attempting to call initializeForMedia function without mediaInfo parameter', function () {
            expect(protectionController.initializeForMedia.bind(protectionController)).to.throw('mediaInfo can not be null or undefined');
        });

        it('should throw an error when initializeForMedia is called and config object has not been set properly', function () {
            expect(protectionController.initializeForMedia.bind(protectionController, {})).to.throw('Missing config parameter(s)');
        });

        it('should throw an error when getSupportedKeySystemMetadataFromContentProtection is called and config object has not been set properly', function () {
            expect(protectionController.getSupportedKeySystemMetadataFromContentProtection.bind(protectionController)).to.throw('Missing config parameter(s)');
        });

        it('should throw an error when loadKeySession is called and config object has not been set properly', function () {
            expect(protectionController.loadKeySession.bind(protectionController)).to.throw('Missing config parameter(s)');
        });

        it('should throw an error when removeKeySession is called and config object has not been set properly', function () {
            expect(protectionController.removeKeySession.bind(protectionController)).to.throw('Missing config parameter(s)');
        });

        it('should throw an error when closeKeySession is called and config object has not been set properly', function () {
            expect(protectionController.closeKeySession.bind(protectionController)).to.throw('Missing config parameter(s)');
        });

        it('should throw an error when setServerCertificate is called and config object has not been set properly', function () {
            expect(protectionController.setServerCertificate.bind(protectionController)).to.throw('Missing config parameter(s)');
        });

        it('should throw an error when setMediaElement is called and config object has not been set properly', function () {
            expect(protectionController.setMediaElement.bind(protectionController)).to.throw('Missing config parameter(s)');
        });

        it('should return empty array when getKeySystems is called and config object has not been set properly', function () {
            const keySystemsArray = protectionController.getKeySystems();

            expect(keySystemsArray).to.be.instanceOf(Array);
            expect(keySystemsArray).to.be.empty;
        });
    });

    describe('Well initialized', function () {
        let protectionModelMock, settingsMock;

        beforeEach(function () {
            const protectionKeyControllerMock = new ProtectionKeyControllerMock();
            settingsMock = { get: () => ({ streaming: { protection: {} } }) };
            protectionModelMock = new ProtectionModelMock({ events: ProtectionEvents, eventBus: eventBus });
            protectionController = ProtectionController(context).create({
                protectionKeyController: protectionKeyControllerMock,
                events: ProtectionEvents,
                debug: new DebugMock(),
                protectionModel: protectionModelMock,
                eventBus: eventBus,
                constants: Constants,
                settings: settingsMock
            });
        });

        afterEach(function () {
            protectionController.reset();
        });

        it('setServerCertificate behavior', function (done) {

            let onDRMError = function (data) {
                eventBus.off(ProtectionEvents.SERVER_CERTIFICATE_UPDATED, onDRMError);
                expect(data.error.code).to.be.equal(ProtectionErrors.SERVER_CERTIFICATE_UPDATED_ERROR_CODE);
                expect(data.error.message).to.be.equal(ProtectionErrors.SERVER_CERTIFICATE_UPDATED_ERROR_MESSAGE);
                done();
            };

            eventBus.on(ProtectionEvents.SERVER_CERTIFICATE_UPDATED, onDRMError, this);

            protectionController.setServerCertificate();
        });

        it('should normalize and dedupe string-form certUrls when setProtectionData is called', function () {
            protectionController.setProtectionData({
                'com.apple.fps': {
                    certUrls: [
                        'https://example.com/cert.cer',
                        'https://example.com/cert.cer',
                        { url: 'https://example.com/other.cer', certType: 'primary' }
                    ]
                }
            });

            const protData = protectionController.getProtectionData();
            expect(protData['com.apple.fps'].certUrls).to.deep.equal([
                { url: 'https://example.com/cert.cer', certType: null },
                { url: 'https://example.com/other.cer', certType: 'primary' }
            ]);
        });

        it('onKeyMessage behavior', function (done) {
            let onDRMError = function (data) {
                eventBus.off(ProtectionEvents.LICENSE_REQUEST_COMPLETE, onDRMError);
                expect(data.error.code).to.be.equal(ProtectionErrors.MEDIA_KEY_MESSAGE_NO_CHALLENGE_ERROR_CODE);
                expect(data.error.message).to.be.equal(ProtectionErrors.MEDIA_KEY_MESSAGE_NO_CHALLENGE_ERROR_MESSAGE);
                done();
            };

            eventBus.on(ProtectionEvents.LICENSE_REQUEST_COMPLETE, onDRMError, this);

            protectionController.initializeForMedia({ type: 'VIDEO' });

            eventBus.trigger(ProtectionEvents.INTERNAL_KEY_MESSAGE, { data: {} });
        });

        it('should trigger KEY_SESSION_CREATED event with an error when createKeySession is called without parameter', function (done) {
            let onSessionCreated = function (data) {
                eventBus.off(ProtectionEvents.KEY_SESSION_CREATED, onSessionCreated);
                expect(data.error.code).to.be.equal(ProtectionErrors.KEY_SESSION_CREATED_ERROR_CODE);
                done();
            };

            eventBus.on(ProtectionEvents.KEY_SESSION_CREATED, onSessionCreated, this);
            protectionController.createKeySession();
        });

        it('should return the mocked array of ProtectionKeyControllerMock when getSupportedKeySystemMetadataFromContentProtection is called', function () {
            const keySystems = protectionController.getSupportedKeySystemMetadataFromContentProtection();

            expect(keySystems).to.be.instanceOf(Array);
            expect(keySystems).not.to.be.empty;
        });

        // tests for keepProtectionMediaKeysMaximumOpenSessions feature
        it('should close the oldest session when the maximum is reached and keepProtectionMediaKeys is true', function () {
            settingsMock.get = () => ({
                streaming: {
                    protection: {
                        keepProtectionMediaKeys: true,
                        keepProtectionMediaKeysMaximumOpenSessions: 2
                    }
                }
            });
            CommonEncryption.getPSSHForKeySystem = (selectedKeySystem, initData) => initData;
            protectionController.selectedKeySystem = { systemString: 'mock-system' };

            protectionController.createKeySession({ initData: new ArrayBuffer(8), keyId: 'session-1', sessionType: 'temporary' });
            protectionController.createKeySession({ initData: new ArrayBuffer(16), keyId: 'session-2', sessionType: 'temporary' });
            // add third session, should close the first one
            protectionController.createKeySession({ initData: new ArrayBuffer(24), keyId: 'session-3', sessionType: 'temporary' });

            expect(protectionModelMock.getSessionTokens().length, 'Session count should still be 2').to.equal(2);
            expect(protectionModelMock.getSessionTokens().map(s => s.keyId)).to.deep.equal(['session-2', 'session-3']);
        });

        it('should add a session if keepProtectionMediaKeys is false', function () {
            settingsMock.get = () => ({
                streaming: {
                    protection: {
                        keepProtectionMediaKeys: false,
                        keepProtectionMediaKeysMaximumOpenSessions: 2
                    }
                }
            });
            CommonEncryption.getPSSHForKeySystem = (selectedKeySystem, initData) => initData;
            protectionController.selectedKeySystem = { systemString: 'mock-system' };

            expect(protectionModelMock.getSessionTokens().length).to.equal(0);
            protectionController.createKeySession({ initData: new ArrayBuffer(8), keyId: 'session-1', sessionType: 'temporary' });
            protectionController.createKeySession({ initData: new ArrayBuffer(16), keyId: 'session-2', sessionType: 'temporary' });
            protectionController.createKeySession({ initData: new ArrayBuffer(24), keyId: 'session-3', sessionType: 'temporary' });
            expect(protectionModelMock.getSessionTokens().length).to.equal(3);
            expect(protectionModelMock.getSessionTokens().map(s => s.keyId)).to.deep.equal(['session-1', 'session-2', 'session-3']);
        });

        it('should not close any session if keepProtectionMediaKeys is true, but keepProtectionMediaKeysMaximumOpenSessions is not set', function () {
            settingsMock.get = () => ({
                streaming: {
                    protection: {
                        keepProtectionMediaKeys: true
                        // keepProtectionMediaKeysMaximumOpenSessions is undefined
                    }
                }
            });
            CommonEncryption.getPSSHForKeySystem = (selectedKeySystem, initData) => initData;
            protectionController.selectedKeySystem = { systemString: 'mock-system' };

            expect(protectionModelMock.getSessionTokens().length).to.equal(0);
            protectionController.createKeySession({ initData: new ArrayBuffer(8), keyId: 'session-1', sessionType: 'temporary' });
            protectionController.createKeySession({ initData: new ArrayBuffer(16), keyId: 'session-2', sessionType: 'temporary' });
            protectionController.createKeySession({ initData: new ArrayBuffer(24), keyId: 'session-3', sessionType: 'temporary' });
            expect(protectionModelMock.getSessionTokens().length).to.equal(3);
            expect(protectionModelMock.getSessionTokens().map(s => s.keyId)).to.deep.equal(['session-1', 'session-2', 'session-3']);
        });

        it('should pass only the bytes of a Uint8Array initData view to the key system lookup on a need key event', function () {
            const keyController = { getSupportedKeySystemMetadataFromSegmentPssh: sinon.stub().returns([]) };
            protectionController = ProtectionController(context).create({
                protectionKeyController: Object.assign(new ProtectionKeyControllerMock(), keyController),
                events: ProtectionEvents,
                debug: new DebugMock(),
                protectionModel: protectionModelMock,
                eventBus: eventBus,
                constants: Constants,
                settings: settingsMock
            });
            protectionController.initializeForMedia({ type: 'video' });
            protectionController.setMediaElement({});
            const initData = new Uint8Array([1, 2, 3, 4, 5, 6]).subarray(2, 5);

            eventBus.trigger(ProtectionEvents.NEED_KEY, { key: new NeedKey(initData, 'cenc') });

            const passedInitData = keyController.getSupportedKeySystemMetadataFromSegmentPssh.firstCall.args[0];
            expect(Array.from(new Uint8Array(passedInitData))).to.deep.equal([3, 4, 5]);
            protectionController.setMediaElement(null);
        });

        describe('hasLicenseBeenApplied', function () {

            it('should return false if no license has been applied', function () {
                expect(protectionController.hasLicenseBeenApplied()).to.be.false;
            });

            it('should return true once a license has been applied to a key session', function () {
                eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);

                expect(protectionController.hasLicenseBeenApplied()).to.be.true;
            });

            it('should keep the state when playback is stopped', function () {
                eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);
                protectionController.stop();

                expect(protectionController.hasLicenseBeenApplied()).to.be.true;
            });

            describe('reset', function () {
                let controller;

                // reset() can only be called once per instance, the shared instance is reset after each test
                beforeEach(function () {
                    controller = ProtectionController(context).create({
                        protectionKeyController: new ProtectionKeyControllerMock(),
                        events: ProtectionEvents,
                        debug: new DebugMock(),
                        protectionModel: new ProtectionModelMock({ events: ProtectionEvents, eventBus: eventBus }),
                        eventBus: eventBus,
                        constants: Constants,
                        settings: settingsMock
                    });
                });

                it('should clear the state on reset', function () {
                    eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);
                    expect(controller.hasLicenseBeenApplied()).to.be.true;
                    controller.reset();

                    expect(controller.hasLicenseBeenApplied()).to.be.false;
                });

                it('should ignore a license that is applied after reset', function () {
                    controller.reset();
                    eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);

                    expect(controller.hasLicenseBeenApplied()).to.be.false;
                });
            });
        });

    });

    describe('CMCD integration', function () {
        let protectionModelMock, settingsMock, cmcdControllerMock, customParametersModelMock,
            protectionKeyControllerMock;
        let xhrMock, requests;

        beforeEach(function () {
            requests = [];
            xhrMock = fakeXhr.useFakeXMLHttpRequest();
            xhrMock.onCreate = function (xhr) {
                requests.push(xhr);
            };

            protectionKeyControllerMock = new ProtectionKeyControllerMock();
            settingsMock = Settings(context).getInstance();
            protectionModelMock = new ProtectionModelMock({ events: ProtectionEvents, eventBus: eventBus });
            cmcdControllerMock = CmcdController(context).getInstance();
            customParametersModelMock = CustomParametersModel(context).getInstance();

            protectionKeyControllerMock.getLicenseServerModelInstance = () => ({
                getHTTPMethod: () => 'POST',
                getResponseType: () => 'arraybuffer',
                getLicenseMessage: (data) => data,
                getServerURLFromMessage: (url) => url
            });

            protectionKeyControllerMock.isClearKey = () => false;
            protectionKeyControllerMock.setProtectionData = () => {};

            protectionController = ProtectionController(context).create({
                protectionKeyController: protectionKeyControllerMock,
                events: ProtectionEvents,
                debug: new DebugMock(),
                protectionModel: protectionModelMock,
                eventBus: eventBus,
                constants: Constants,
                settings: settingsMock,
                cmcdController: cmcdControllerMock,
                customParametersModel: customParametersModelMock
            });
        });

        afterEach(function () {
            xhrMock.restore();
            protectionController.reset();
            settingsMock.reset();
            sinon.restore();
        });

        it('should have applyCmcdToRequest available for license request integration', function () {
            // ProtectionController calls cmcdController.applyCmcdToRequest in _doLicenseRequest
            // to apply CMCD data to license requests. Verify the integration contract:
            // applyCmcdToRequest exists and can be called with a license-type request.
            expect(cmcdControllerMock.applyCmcdToRequest).to.be.a('function');

            const request = {
                url: 'http://license-server.com',
                type: HTTPRequest.LICENSE,
                method: 'POST',
                headers: {}
            };

            // Should not throw when called with a license request
            expect(() => cmcdControllerMock.applyCmcdToRequest(request)).to.not.throw();
        });

    });
});
