import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import Protection from '../../../../src/streaming/protection/Protection.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import ProtectionErrors from '../../../../src/streaming/protection/errors/ProtectionErrors.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';

const MODEL_NAMES = ['DefaultProtectionModel', 'ProtectionModel_3Feb2014', 'ProtectionModel_01b'];

describe('Protection', () => {
    let context;
    let logger;
    let config;
    let protectionKeyController;
    let protectionController;
    let createdModels;
    let createProtectionController;

    function createUnderTest() {
        return Protection(context).create();
    }

    function createConfig(videoElement) {
        return {
            BASE64: { decodeArray: vi.fn() },
            capabilities: { setEncryptedMediaSupported: vi.fn() },
            cmcdController: { name: 'cmcdController' },
            constants: { name: 'constants' },
            customParametersModel: { name: 'customParametersModel' },
            debug: { getLogger: vi.fn(() => logger) },
            errHandler: { name: 'errHandler' },
            eventBus: { name: 'eventBus' },
            events: { name: 'events' },
            settings: { name: 'settings' },
            videoModel: { getElement: () => videoElement }
        };
    }

    // Replaces the protection models with stubs that record their name and config
    function stubProtectionModels() {
        MODEL_NAMES.forEach((name) => {
            FactoryMaker.extend(name, (modelConfig) => {
                const model = { name, config: modelConfig };
                createdModels.push(model);
                return model;
            }, false, context);
        });
    }

    beforeEach(() => {
        context = {};
        logger = { info: vi.fn(), warn: vi.fn() };
        createdModels = [];
        protectionKeyController = { setConfig: vi.fn(), initialize: vi.fn() };
        protectionController = { name: 'protectionController' };
        createProtectionController = vi.fn(() => protectionController);
        FactoryMaker.extend('ProtectionKeyController', () => protectionKeyController, false, context);
        FactoryMaker.extend('ProtectionController', createProtectionController, false, context);
        stubProtectionModels();
        config = createConfig({ onencrypted: null, mediaKeys: null });
    });

    it('exposes the protection events and errors on the factory', () => {
        expect(Protection.events).toBe(ProtectionEvents);
        expect(Protection.errors).toBe(ProtectionErrors);
    });

    describe('createProtectionSystem', () => {
        it('configures and initializes the protection key controller', () => {
            const protection = createUnderTest();

            protection.createProtectionSystem(config);

            expect(protectionKeyController.setConfig).toHaveBeenCalledWith({
                debug: config.debug,
                BASE64: config.BASE64,
                settings: config.settings
            });
            expect(protectionKeyController.initialize).toHaveBeenCalledOnce();
        });

        it('creates the protection controller with the protection model and the given config', () => {
            const protection = createUnderTest();

            const controller = protection.createProtectionSystem(config);

            expect(controller).toBe(protectionController);
            expect(createProtectionController).toHaveBeenCalledWith({
                BASE64: config.BASE64,
                cmcdController: config.cmcdController,
                constants: config.constants,
                customParametersModel: config.customParametersModel,
                debug: config.debug,
                eventBus: config.eventBus,
                events: config.events,
                protectionKeyController,
                protectionModel: createdModels[0],
                settings: config.settings
            });
        });

        it('marks encrypted media as supported when it creates a protection controller', () => {
            const protection = createUnderTest();

            protection.createProtectionSystem(config);

            expect(config.capabilities.setEncryptedMediaSupported).toHaveBeenCalledWith(true);
        });

        [
            { title: 'a video element with onencrypted and mediaKeys', videoElement: { onencrypted: null, mediaKeys: null } },
            { title: 'no video element', videoElement: null }
        ].forEach(({ title, videoElement }) => {
            it(`creates the DefaultProtectionModel for ${title}`, () => {
                config = createConfig(videoElement);
                const protection = createUnderTest();

                protection.createProtectionSystem(config);

                expect(createdModels).toEqual([{
                    name: 'DefaultProtectionModel',
                    config: { debug: config.debug, eventBus: config.eventBus, events: config.events }
                }]);
                expect(logger.info).toHaveBeenCalledWith('EME detected on this user agent! (DefaultProtectionModel)');
            });
        });

        it('creates the DefaultProtectionModel when there is no video model', () => {
            delete config.videoModel;
            const protection = createUnderTest();

            protection.createProtectionSystem(config);

            expect(createdModels.map(({ name }) => name)).toEqual(['DefaultProtectionModel']);
        });

        it.skipIf(!('onencrypted' in HTMLMediaElement.prototype))(
            'creates the DefaultProtectionModel for a video element of this browser', () => {
                config = createConfig(document.createElement('video'));
                const protection = createUnderTest();

                protection.createProtectionSystem(config);

                expect(createdModels.map(({ name }) => name)).toEqual(['DefaultProtectionModel']);
            });

        [
            {
                title: 'setMediaKeys',
                videoElement: { onencrypted: null, setMediaKeys: () => {} },
                api: { setMediaKeys: 'setMediaKeys', MediaKeys: 'MediaKeys', needkey: 'needkey' }
            },
            {
                title: 'msSetMediaKeys',
                videoElement: { msSetMediaKeys: () => {} },
                api: { setMediaKeys: 'msSetMediaKeys', MediaKeys: 'MSMediaKeys', needkey: 'msneedkey' }
            },
            {
                title: 'setMediaKeys and generateKeyRequest',
                videoElement: { setMediaKeys: () => {}, generateKeyRequest: () => {} },
                api: { setMediaKeys: 'setMediaKeys', MediaKeys: 'MediaKeys', needkey: 'needkey' }
            }
        ].forEach(({ title, videoElement, api }) => {
            it(`creates the ProtectionModel_3Feb2014 for a video element with ${title}`, () => {
                config = createConfig(videoElement);
                const protection = createUnderTest();

                protection.createProtectionSystem(config);

                expect(createdModels).toHaveLength(1);
                expect(createdModels[0].name).toBe('ProtectionModel_3Feb2014');
                expect(createdModels[0].config).toEqual({
                    debug: config.debug,
                    eventBus: config.eventBus,
                    events: config.events,
                    api: expect.objectContaining(api)
                });
                expect(logger.info).toHaveBeenCalledWith('EME detected on this user agent! (ProtectionModel_3Feb2014)');
            });
        });

        [
            {
                title: 'generateKeyRequest',
                videoElement: { generateKeyRequest: () => {} },
                api: { generateKeyRequest: 'generateKeyRequest', addKey: 'addKey', needkey: 'needkey' }
            },
            {
                title: 'webkitGenerateKeyRequest',
                videoElement: { webkitGenerateKeyRequest: () => {} },
                api: { generateKeyRequest: 'webkitGenerateKeyRequest', addKey: 'webkitAddKey', needkey: 'webkitneedkey' }
            }
        ].forEach(({ title, videoElement, api }) => {
            it(`creates the ProtectionModel_01b for a video element with ${title}`, () => {
                config = createConfig(videoElement);
                const protection = createUnderTest();

                protection.createProtectionSystem(config);

                expect(createdModels).toHaveLength(1);
                expect(createdModels[0].name).toBe('ProtectionModel_01b');
                expect(createdModels[0].config).toEqual({
                    debug: config.debug,
                    eventBus: config.eventBus,
                    errHandler: config.errHandler,
                    events: config.events,
                    api: expect.objectContaining(api)
                });
                expect(logger.info).toHaveBeenCalledWith('EME detected on this user agent! (ProtectionModel_01b)');
            });
        });

        [
            { title: 'no EME API', videoElement: {} },
            { title: 'onencrypted but no mediaKeys', videoElement: { onencrypted: null } },
            { title: 'a setMediaKeys property that is not a function', videoElement: { setMediaKeys: 'yes' } }
        ].forEach(({ title, videoElement }) => {
            it(`returns null and warns for a video element with ${title}`, () => {
                config = createConfig(videoElement);
                const protection = createUnderTest();

                const controller = protection.createProtectionSystem(config);

                expect(controller).toBeNull();
                expect(createdModels).toEqual([]);
                expect(createProtectionController).not.toHaveBeenCalled();
                expect(config.capabilities.setEncryptedMediaSupported).not.toHaveBeenCalled();
                expect(logger.warn).toHaveBeenCalledWith('No supported version of EME detected on this user agent! - ' +
                    'Attempts to play encrypted content will fail!');
            });
        });
    });
});
