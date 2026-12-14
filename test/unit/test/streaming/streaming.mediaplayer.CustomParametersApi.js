import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import CustomParametersApi from '../../../../src/streaming/mediaplayer/CustomParametersApi.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import ExternalSubtitle from '../../../../src/streaming/vo/ExternalSubtitle.js';

describe('CustomParametersApi', () => {
    let context;
    let state;

    function createUnderTest(stateOverrides = {}) {
        state = { ...state, ...stateOverrides };
        const customParametersApi = CustomParametersApi(context).create();
        customParametersApi.setConfig({ state });
        return customParametersApi;
    }

    function createModelStub() {
        const model = {};
        MODEL_METHODS.forEach((name) => {
            model[name] = vi.fn(() => `${name}-result`);
        });
        return model;
    }

    const filter = () => {};
    const interceptor = () => {};
    const rule = function CustomRule() {};

    // API methods that only forward their arguments to the model and return nothing
    const FORWARDING_METHODS = [
        { method: 'addABRCustomRule', args: ['qualitySwitchRules', 'CustomRule', rule], modelMethod: 'addAbrCustomRule' },
        { method: 'removeABRCustomRule', args: ['CustomRule'], modelMethod: 'removeAbrCustomRule' },
        { method: 'removeAllABRCustomRule', args: [], modelMethod: 'removeAllAbrCustomRule' },
        {
            method: 'addUTCTimingSource',
            args: ['urn:mpeg:dash:utc:http-xsdate:2014', 'https://time.example.com'],
            modelMethod: 'addUTCTimingSource'
        },
        {
            method: 'removeUTCTimingSource',
            args: ['urn:mpeg:dash:utc:http-xsdate:2014', 'https://time.example.com'],
            modelMethod: 'removeUTCTimingSource'
        },
        { method: 'clearDefaultUTCTimingSources', args: [], modelMethod: 'clearDefaultUTCTimingSources' },
        { method: 'restoreDefaultUTCTimingSources', args: [], modelMethod: 'restoreDefaultUTCTimingSources' },
        { method: 'setXHRWithCredentialsForType', args: ['MPD', true], modelMethod: 'setXHRWithCredentialsForType' },
        { method: 'registerCustomCapabilitiesFilter', args: [filter], modelMethod: 'registerCustomCapabilitiesFilter' },
        {
            method: 'unregisterCustomCapabilitiesFilter',
            args: [filter],
            modelMethod: 'unregisterCustomCapabilitiesFilter'
        },
        {
            method: 'setCustomInitialTrackSelectionFunction',
            args: [filter],
            modelMethod: 'setCustomInitialTrackSelectionFunction'
        },
        {
            method: 'resetCustomInitialTrackSelectionFunction',
            args: [],
            modelMethod: 'resetCustomInitialTrackSelectionFunction',
            modelArgs: [null]
        },
        { method: 'removeExternalSubtitleById', args: ['sub-1'], modelMethod: 'removeExternalSubtitleById' },
        {
            method: 'removeExternalSubtitleByUrl',
            args: ['https://example.com/sub.vtt'],
            modelMethod: 'removeExternalSubtitleByUrl'
        },
        { method: 'addRequestInterceptor', args: [interceptor], modelMethod: 'addRequestInterceptor' },
        { method: 'removeRequestInterceptor', args: [interceptor], modelMethod: 'removeRequestInterceptor' },
        { method: 'addResponseInterceptor', args: [interceptor], modelMethod: 'addResponseInterceptor' },
        { method: 'removeResponseInterceptor', args: [interceptor], modelMethod: 'removeResponseInterceptor' },
        { method: 'registerCertificateRequestFilter', args: [filter], modelMethod: 'registerCertificateRequestFilter' },
        { method: 'registerCertificateResponseFilter', args: [filter], modelMethod: 'registerCertificateResponseFilter' },
        {
            method: 'unregisterCertificateRequestFilter',
            args: [filter],
            modelMethod: 'unregisterCertificateRequestFilter'
        },
        {
            method: 'unregisterCertificateResponseFilter',
            args: [filter],
            modelMethod: 'unregisterCertificateResponseFilter'
        },
        { method: 'registerLicenseRequestFilter', args: [filter], modelMethod: 'registerLicenseRequestFilter' },
        { method: 'registerLicenseResponseFilter', args: [filter], modelMethod: 'registerLicenseResponseFilter' },
        { method: 'unregisterLicenseRequestFilter', args: [filter], modelMethod: 'unregisterLicenseRequestFilter' },
        { method: 'unregisterLicenseResponseFilter', args: [filter], modelMethod: 'unregisterLicenseResponseFilter' }
    ];

    // API methods that return the value of the model
    const GETTER_METHODS = [
        { method: 'getABRCustomRules', args: [], modelMethod: 'getAbrCustomRules' },
        { method: 'getXHRWithCredentialsForType', args: ['MPD'], modelMethod: 'getXHRWithCredentialsForType' },
        { method: 'getExternalSubtitles', args: [], modelMethod: 'getExternalSubtitles' }
    ];

    const MODEL_METHODS = [...FORWARDING_METHODS, ...GETTER_METHODS]
        .map(({ modelMethod }) => modelMethod)
        .concat('addExternalSubtitle');

    beforeEach(() => {
        context = {};
        state = {
            customParametersModel: createModelStub(),
            logger: { error: vi.fn() }
        };
    });

    describe('setConfig', () => {
        [
            { title: 'no config', config: undefined },
            { title: 'a config without state', config: {} }
        ].forEach(({ title, config }) => {
            it(`keeps the previous state when called with ${title}`, () => {
                const customParametersApi = createUnderTest();

                customParametersApi.setConfig(config);

                expect(customParametersApi.getExternalSubtitles()).toBe('getExternalSubtitles-result');
            });
        });

        it('uses the state of the latest config', () => {
            const customParametersApi = createUnderTest();
            const otherModel = createModelStub();

            customParametersApi.setConfig({ state: { customParametersModel: otherModel } });
            customParametersApi.removeAllABRCustomRule();

            expect(otherModel.removeAllAbrCustomRule).toHaveBeenCalledOnce();
            expect(state.customParametersModel.removeAllAbrCustomRule).not.toHaveBeenCalled();
        });
    });

    describe('forwarding to the custom parameters model', () => {
        FORWARDING_METHODS.forEach(({ method, args, modelMethod, modelArgs = args }) => {
            it(`${method} calls ${modelMethod} of the model and returns nothing`, () => {
                const customParametersApi = createUnderTest();

                const result = customParametersApi[method](...args);

                expect(result).toBe(undefined);
                expect(state.customParametersModel[modelMethod]).toHaveBeenCalledOnce();
                expect(state.customParametersModel[modelMethod]).toHaveBeenCalledWith(...modelArgs);
            });
        });

        GETTER_METHODS.forEach(({ method, args, modelMethod }) => {
            it(`${method} returns the value of ${modelMethod} of the model`, () => {
                const customParametersApi = createUnderTest();

                const result = customParametersApi[method](...args);

                expect(result).toBe(`${modelMethod}-result`);
                expect(state.customParametersModel[modelMethod]).toHaveBeenCalledWith(...args);
            });
        });
    });

    describe('addExternalSubtitle', () => {
        const SUBTITLE_DATA = {
            id: 'sub-1',
            url: 'https://example.com/sub.vtt',
            language: 'en',
            mimeType: 'text/vtt',
            bandwidth: 256
        };

        it('adds an ExternalSubtitle instance without logging an error', () => {
            const customParametersApi = createUnderTest();
            const externalSubtitle = new ExternalSubtitle(SUBTITLE_DATA);

            customParametersApi.addExternalSubtitle(externalSubtitle);

            expect(state.customParametersModel.addExternalSubtitle).toHaveBeenCalledWith(externalSubtitle);
            expect(state.logger.error).not.toHaveBeenCalled();
        });

        it('logs an error for an object that is not an ExternalSubtitle and still passes it to the model', () => {
            const customParametersApi = createUnderTest();

            customParametersApi.addExternalSubtitle(SUBTITLE_DATA);

            expect(state.logger.error).toHaveBeenCalledWith(
                'Invalid external subtitle object. Must be an instance of dashjs.ExternalSubtitle'
            );
            expect(state.customParametersModel.addExternalSubtitle).toHaveBeenCalledWith(SUBTITLE_DATA);
        });

        it('stores a valid plain object in the real model despite the logged error', () => {
            const customParametersModel = CustomParametersModel(context).getInstance();
            const customParametersApi = createUnderTest({ customParametersModel });

            customParametersApi.addExternalSubtitle(SUBTITLE_DATA);

            expect(state.logger.error).toHaveBeenCalledOnce();
            expect([...customParametersApi.getExternalSubtitles()]).toEqual([new ExternalSubtitle(SUBTITLE_DATA)]);
        });
    });
});
