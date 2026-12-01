import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ProtectionController from '../../../../src/streaming/protection/controllers/ProtectionController.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import ProtectionErrors from '../../../../src/streaming/protection/errors/ProtectionErrors.js';
import CommonEncryption from '../../../../src/streaming/protection/CommonEncryption.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import EventBus from '../../../../src/core/EventBus.js';
import CmcdController from '../../../../src/streaming/controllers/CmcdController.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import ProtectionModelMock from '../../mocks/ProtectionModelMock.js';

describe('ProtectionController', () => {
    let context;
    let eventBus;

    function createDebug() {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() };
        return { getLogger: () => logger };
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
    });

    describe('without protectionKeyController in the config', () => {
        let protectionController;

        function createUnderTest() {
            return ProtectionController(context).create({
                debug: createDebug(),
                events: ProtectionEvents,
                eventBus
            });
        }

        beforeEach(() => {
            protectionController = createUnderTest();
        });

        it('throws from initializeForMedia when no mediaInfo is given', () => {
            expect(() => protectionController.initializeForMedia()).toThrow('mediaInfo can not be null or undefined');
        });

        [
            { method: 'initializeForMedia', args: [{}] },
            { method: 'getSupportedKeySystemMetadataFromContentProtection', args: [] },
            { method: 'loadKeySession', args: [] },
            { method: 'removeKeySession', args: [] },
            { method: 'closeKeySession', args: [] },
            { method: 'setServerCertificate', args: [] },
            { method: 'setMediaElement', args: [] },
            { method: 'reset', args: [] }
        ].forEach(({ method, args }) => {
            it(`throws from ${method} because the config is incomplete`, () => {
                expect(() => protectionController[method](...args)).toThrow('Missing config parameter(s)');
            });
        });

        it('returns an empty array from getKeySystems', () => {
            expect(protectionController.getKeySystems()).toEqual([]);
        });
    });

    describe('with config', () => {
        let protectionSettings;
        let protectionKeyController;
        let protectionModel;
        let protectionController;

        function createUnderTest() {
            return ProtectionController(context).create({
                protectionKeyController,
                events: ProtectionEvents,
                debug: createDebug(),
                protectionModel,
                eventBus,
                constants: Constants,
                settings: { get: () => ({ streaming: { protection: protectionSettings } }) }
            });
        }

        beforeEach(() => {
            protectionSettings = {};
            protectionKeyController = {
                getSupportedKeySystemMetadataFromContentProtection: vi.fn(() => [{}]),
                getLicenseServerModelInstance: vi.fn(() => ({})),
                setProtectionData: vi.fn()
            };
            protectionModel = new ProtectionModelMock({ events: ProtectionEvents, eventBus });
            protectionController = createUnderTest();
        });

        describe('setServerCertificate', () => {
            it('passes the certificate to the protection model, which reports the result', () => {
                const certificate = new ArrayBuffer(8);
                const onCertificateUpdated = vi.fn();
                eventBus.on(ProtectionEvents.SERVER_CERTIFICATE_UPDATED, onCertificateUpdated);
                vi.spyOn(protectionModel, 'setServerCertificate');

                protectionController.setServerCertificate(certificate);

                expect(protectionModel.setServerCertificate).toHaveBeenCalledWith(certificate);
                expect(onCertificateUpdated).toHaveBeenCalledWith(expect.objectContaining({
                    error: expect.objectContaining({
                        code: ProtectionErrors.SERVER_CERTIFICATE_UPDATED_ERROR_CODE,
                        message: ProtectionErrors.SERVER_CERTIFICATE_UPDATED_ERROR_MESSAGE
                    })
                }));
            });
        });

        describe('setProtectionData', () => {
            it('normalizes and dedupes string-form certUrls', () => {
                const protectionData = {
                    'com.apple.fps': {
                        certUrls: [
                            'https://example.com/cert.cer',
                            'https://example.com/cert.cer',
                            { url: 'https://example.com/other.cer', certType: 'primary' }
                        ]
                    }
                };

                protectionController.setProtectionData(protectionData);

                const protData = protectionController.getProtectionData();
                expect(protData['com.apple.fps'].certUrls).toEqual([
                    { url: 'https://example.com/cert.cer', certType: null },
                    { url: 'https://example.com/other.cer', certType: 'primary' }
                ]);
                expect(protectionKeyController.setProtectionData).toHaveBeenCalledWith(protData);
            });
        });

        describe('on a key message', () => {
            it('dispatches LICENSE_REQUEST_COMPLETE with a no-challenge error when the message is empty', () => {
                const onLicenseRequestComplete = vi.fn();
                eventBus.on(ProtectionEvents.LICENSE_REQUEST_COMPLETE, onLicenseRequestComplete);
                protectionController.initializeForMedia({ type: 'VIDEO' });

                eventBus.trigger(ProtectionEvents.INTERNAL_KEY_MESSAGE, { data: {} });

                expect(onLicenseRequestComplete).toHaveBeenCalledOnce();
                expect(onLicenseRequestComplete).toHaveBeenCalledWith(expect.objectContaining({
                    error: expect.objectContaining({
                        code: ProtectionErrors.MEDIA_KEY_MESSAGE_NO_CHALLENGE_ERROR_CODE,
                        message: ProtectionErrors.MEDIA_KEY_MESSAGE_NO_CHALLENGE_ERROR_MESSAGE
                    })
                }));
            });
        });

        describe('getSupportedKeySystemMetadataFromContentProtection', () => {
            it('returns the key system metadata of the ProtectionKeyController', () => {
                const contentProtection = [{ schemeIdUri: 'urn:mpeg:dash:mp4protection:2011' }];

                const keySystemsMetadata = protectionController
                    .getSupportedKeySystemMetadataFromContentProtection(contentProtection);

                expect(keySystemsMetadata).toEqual([{}]);
                expect(protectionKeyController.getSupportedKeySystemMetadataFromContentProtection)
                    .toHaveBeenCalledWith(contentProtection, undefined, 'temporary');
            });
        });

        describe('createKeySession', () => {
            it('dispatches KEY_SESSION_CREATED with an error when no key system metadata is given', () => {
                const onKeySessionCreated = vi.fn();
                eventBus.on(ProtectionEvents.KEY_SESSION_CREATED, onKeySessionCreated);

                protectionController.createKeySession();

                expect(onKeySessionCreated).toHaveBeenCalledWith(expect.objectContaining({
                    data: null,
                    error: expect.objectContaining({ code: ProtectionErrors.KEY_SESSION_CREATED_ERROR_CODE })
                }));
            });

            describe('with a limit of open sessions', () => {
                function createKeySessions(count) {
                    for (let i = 1; i <= count; i++) {
                        protectionController.createKeySession({
                            initData: new ArrayBuffer(8 * i),
                            keyId: `session-${i}`,
                            sessionType: 'temporary'
                        });
                    }
                }

                beforeEach(() => {
                    // Use the initData as PSSH of the selected key system
                    vi.spyOn(CommonEncryption, 'getPSSHForKeySystem')
                        .mockImplementation((keySystem, initData) => initData);
                });

                [
                    {
                        title: 'closes the oldest session when the maximum number of open sessions is reached ' +
                            'and keepProtectionMediaKeys is enabled',
                        settings: { keepProtectionMediaKeys: true, keepProtectionMediaKeysMaximumOpenSessions: 2 },
                        expectedKeyIds: ['session-2', 'session-3']
                    },
                    {
                        title: 'keeps all sessions open when keepProtectionMediaKeys is disabled',
                        settings: { keepProtectionMediaKeys: false, keepProtectionMediaKeysMaximumOpenSessions: 2 },
                        expectedKeyIds: ['session-1', 'session-2', 'session-3']
                    },
                    {
                        title: 'keeps all sessions open when keepProtectionMediaKeys is enabled without a maximum',
                        settings: { keepProtectionMediaKeys: true },
                        expectedKeyIds: ['session-1', 'session-2', 'session-3']
                    }
                ].forEach(({ title, settings, expectedKeyIds }) => {
                    it(title, () => {
                        protectionSettings = settings;

                        createKeySessions(3);

                        expect(protectionModel.getSessionTokens().map(session => session.keyId))
                            .toEqual(expectedKeyIds);
                    });
                });
            });
        });

        describe('hasLicenseBeenApplied', () => {
            it('returns false when no license has been applied', () => {
                expect(protectionController.hasLicenseBeenApplied()).toBe(false);
            });

            it('returns true once a license has been applied to a key session', () => {
                eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);

                expect(protectionController.hasLicenseBeenApplied()).toBe(true);
            });

            it('keeps the state when playback is stopped', () => {
                eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);

                protectionController.stop();

                expect(protectionController.hasLicenseBeenApplied()).toBe(true);
            });

            it('clears the state on reset', () => {
                eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);
                expect(protectionController.hasLicenseBeenApplied()).toBe(true);

                protectionController.reset();

                expect(protectionController.hasLicenseBeenApplied()).toBe(false);
            });

            it('ignores a license that is applied after reset', () => {
                protectionController.reset();

                eventBus.trigger(ProtectionEvents.KEY_SESSION_UPDATED);

                expect(protectionController.hasLicenseBeenApplied()).toBe(false);
            });
        });
    });

    describe('CMCD integration', () => {
        // ProtectionController passes each license request to CmcdController.applyCmcdToRequest in
        // _doLicenseRequest. This checks the contract of that call for a license request.
        it('leaves a license request unchanged in CmcdController.applyCmcdToRequest before CMCD is initialized', () => {
            const cmcdController = CmcdController(context).getInstance();
            const request = {
                url: 'http://license-server.com',
                type: HTTPRequest.LICENSE,
                method: 'POST',
                headers: {}
            };

            const applied = cmcdController.applyCmcdToRequest(request);

            expect(applied).toBe(false);
            expect(request).toEqual({
                url: 'http://license-server.com',
                type: HTTPRequest.LICENSE,
                method: 'POST',
                headers: {}
            });
        });
    });
});
