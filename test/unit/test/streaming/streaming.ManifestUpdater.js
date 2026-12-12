import ManifestUpdater from './../../../../src/streaming/ManifestUpdater.js';
import Events from '../../../../src/core/events/Events.js';
import EventBus from '../../../../src/core/EventBus.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import Errors from '../../../../src/core/errors/Errors.js';
import Settings from '../../../../src/core/Settings.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import ManifestModelMock from '../../mocks/ManifestModelMock.js';
import ManifestLoaderMock from '../../mocks/ManifestLoaderMock.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import ContentSteeringControllerMock from '../../mocks/ContentSteeringControllerMock.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';

import { expect, vi } from 'vite-plus/test';
import sinon from 'sinon';

describe('ManifestUpdater', function () {
    const context = {};
    const eventBus = EventBus(context).getInstance();
    let manifestUpdater = ManifestUpdater(context).create();

    // init mock
    const adapterMock = new AdapterMock();
    const manifestModelMock = new ManifestModelMock();
    const manifestLoaderMock = new ManifestLoaderMock();
    const errHandlerMock = new ErrorHandlerMock();
    const contentSteeringControllerMock = new ContentSteeringControllerMock();

    const settings = Settings(context).getInstance();

    const manifestErrorMockText = `Mock Failed detecting manifest type or manifest type unsupported`;

    manifestUpdater.setConfig({
        adapter: adapterMock,
        manifestModel: manifestModelMock,
        manifestLoader: manifestLoaderMock,
        errHandler: errHandlerMock,
        contentSteeringController: contentSteeringControllerMock,
        settings: settings
    });

    manifestUpdater.initialize();

    it('should not call MANIFEST_UPDATED if a loading error occurs, no error should be sent', function () {
        const spy = vi.fn();
        eventBus.on(Events.MANIFEST_UPDATED, spy);

        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
            error: { code: Errors.MANIFEST_LOADER_LOADING_FAILURE_ERROR_CODE, message: manifestErrorMockText }
        });

        expect(spy).not.toHaveBeenCalled();

        eventBus.off(Events.MANIFEST_UPDATED, spy);

        expect(errHandlerMock.errorCode).to.equal(undefined);
    });

    it('should not call MANIFEST_UPDATED if a parsing error occurs, errorHandler should send an error', function () {
        const spy = vi.fn();
        eventBus.on(Events.MANIFEST_UPDATED, spy);

        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
            error: { code: Errors.MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE, message: manifestErrorMockText }
        });

        expect(spy).not.toHaveBeenCalled();

        eventBus.off(Events.MANIFEST_UPDATED, spy);

        expect(errHandlerMock.errorCode).to.equal(Errors.MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE);
    });

    it('should call MANIFEST_UPDATED with existing manifest if update provided 204', function () {
        let originalTime = new Date(Date.now() - 1000 * 60 * 10); // originally 10 minutes ago
        let inMemoryManifest = {
            loadedTime: originalTime
        };
        manifestModelMock.setValue(inMemoryManifest);

        const spy = sinon.spy(); // using sinon to access call params later
        eventBus.on(Events.MANIFEST_UPDATED, spy);

        // call empty for 204 simulation
        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {});

        expect(manifestModelMock.getValue()).to.equal(inMemoryManifest);
        expect(inMemoryManifest.loadedTime).to.not.equal(originalTime);
        expect(spy.calledOnce).to.be.true;
        expect(spy.firstCall.args[0].manifest).to.equal(inMemoryManifest);

        manifestModelMock.setValue(null);
        eventBus.off(Events.MANIFEST_UPDATED, spy);
    });

    it('should call MANIFEST_UPDATED with patched manifest if valid patch update provided', function () {
        let originalTime = new Date(Date.now() - 1000 * 60 * 10);
        let inMemoryManifest = {
            loadedTime: originalTime
        };
        manifestModelMock.setValue(inMemoryManifest);

        const patchCheckStub = sinon.stub(adapterMock, 'getIsPatch').returns(true);
        const isPatchValidStub = sinon.stub(adapterMock, 'isPatchValid').returns(true);
        const applyPatchStub = sinon.stub(adapterMock, 'applyPatchToManifest');
        const publishTimeStub = sinon.stub(adapterMock, 'getPublishTime');
        publishTimeStub.onCall(0).returns(originalTime);
        publishTimeStub.onCall(1).returns(new Date());

        const spy = sinon.spy();
        eventBus.on(Events.MANIFEST_UPDATED, spy);

        const patch = {};
        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { manifest: patch });

        expect(manifestModelMock.getValue()).to.equal(inMemoryManifest);
        expect(inMemoryManifest.loadedTime).to.not.equal(originalTime);
        expect(patchCheckStub.called).to.be.true;
        expect(isPatchValidStub.called).to.be.true;
        expect(applyPatchStub.calledWith(inMemoryManifest, patch)).to.be.true;
        expect(spy.calledOnce).to.be.true;
        expect(spy.firstCall.args[0].manifest).to.equal(inMemoryManifest);

        manifestModelMock.setValue(null);
        patchCheckStub.restore();
        isPatchValidStub.restore();
        applyPatchStub.restore();
        publishTimeStub.restore();
        eventBus.off(Events.MANIFEST_UPDATED, spy);
    });

    it('should force full manifest refresh if invalid patch update provided', function () {
        let originalTime = new Date(Date.now() - 1000 * 60 * 10);
        let inMemoryManifest = {
            loadedTime: originalTime
        };
        manifestModelMock.setValue(inMemoryManifest);

        const patchCheckStub = sinon.stub(adapterMock, 'getIsPatch').returns(true);
        const isPatchValidStub = sinon.stub(adapterMock, 'isPatchValid').returns(false);
        const applyPatchStub = sinon.stub(adapterMock, 'applyPatchToManifest');
        const loaderStub = sinon.stub(manifestLoaderMock, 'load');
        const publishTimeStub = sinon.stub(adapterMock, 'getPublishTime');
        publishTimeStub.onCall(0).returns(originalTime);
        publishTimeStub.onCall(1).returns(new Date());

        const patch = {};
        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { manifest: patch });

        expect(manifestModelMock.getValue()).to.equal(inMemoryManifest);
        expect(patchCheckStub.called).to.be.true;
        expect(isPatchValidStub.called).to.be.true;
        expect(applyPatchStub.called).to.be.false;
        expect(loaderStub.called).to.be.true;

        manifestModelMock.setValue(null);
        patchCheckStub.restore();
        isPatchValidStub.restore();
        applyPatchStub.restore();
        publishTimeStub.restore();
        loaderStub.restore();
    });

    it('should force full manifest refresh if patch update does not update publish time', function () {
        let originalTime = new Date(Date.now() - 1000 * 60 * 10);
        let inMemoryManifest = {
            loadedTime: originalTime
        };
        manifestModelMock.setValue(inMemoryManifest);

        const patchCheckStub = sinon.stub(adapterMock, 'getIsPatch').returns(true);
        const isPatchValidStub = sinon.stub(adapterMock, 'isPatchValid').returns(true);
        const applyPatchStub = sinon.stub(adapterMock, 'applyPatchToManifest');
        const loaderStub = sinon.stub(manifestLoaderMock, 'load');
        const publishTimeStub = sinon.stub(adapterMock, 'getPublishTime').returns(originalTime);

        const patch = {};
        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { manifest: patch });

        expect(manifestModelMock.getValue()).to.equal(inMemoryManifest);
        expect(patchCheckStub.called).to.be.true;
        expect(isPatchValidStub.called).to.be.true;
        expect(applyPatchStub.called).to.be.true;
        expect(loaderStub.called).to.be.true;

        manifestModelMock.setValue(null);
        patchCheckStub.restore();
        isPatchValidStub.restore();
        applyPatchStub.restore();
        publishTimeStub.restore();
        loaderStub.restore();
    });

    describe('dynamic to static transition', function () {

        afterEach(function () {
            manifestModelMock.setValue(null);
            settings.reset();
        });

        it('should trigger DYNAMIC_TO_STATIC and apply the static manifest when a static manifest follows a dynamic one', function () {
            manifestModelMock.setValue({ type: DashConstants.DYNAMIC, loadedTime: new Date() });

            const dynamicToStaticSpy = sinon.spy();
            const manifestUpdatedSpy = sinon.spy();
            eventBus.on(Events.DYNAMIC_TO_STATIC, dynamicToStaticSpy);
            eventBus.on(Events.MANIFEST_UPDATED, manifestUpdatedSpy);

            const staticManifest = { type: DashConstants.STATIC, loadedTime: new Date() };
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { manifest: staticManifest });

            expect(dynamicToStaticSpy.calledOnce).to.be.true;
            expect(manifestModelMock.getValue()).to.equal(staticManifest);
            expect(manifestUpdatedSpy.calledOnce).to.be.true;
            expect(manifestUpdatedSpy.firstCall.args[0].manifest).to.equal(staticManifest);

            eventBus.off(Events.DYNAMIC_TO_STATIC, dynamicToStaticSpy);
            eventBus.off(Events.MANIFEST_UPDATED, manifestUpdatedSpy);
        });

        it('should not trigger DYNAMIC_TO_STATIC again on subsequent static updates', function () {
            manifestModelMock.setValue({ type: DashConstants.DYNAMIC, loadedTime: new Date() });

            const dynamicToStaticSpy = sinon.spy();
            const manifestUpdatedSpy = sinon.spy();
            eventBus.on(Events.DYNAMIC_TO_STATIC, dynamicToStaticSpy);
            eventBus.on(Events.MANIFEST_UPDATED, manifestUpdatedSpy);

            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                manifest: { type: DashConstants.STATIC, loadedTime: new Date() }
            });
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                manifest: { type: DashConstants.STATIC, loadedTime: new Date() }
            });

            expect(dynamicToStaticSpy.calledOnce).to.be.true;
            expect(manifestUpdatedSpy.calledTwice).to.be.true;

            eventBus.off(Events.DYNAMIC_TO_STATIC, dynamicToStaticSpy);
            eventBus.off(Events.MANIFEST_UPDATED, manifestUpdatedSpy);
        });

        it('should ignore the static manifest when ignoreFinalStaticManifestOnDynamicToStaticTransition is enabled', function () {
            settings.update({ streaming: { ignoreFinalStaticManifestOnDynamicToStaticTransition: true } });

            const dynamicManifest = { type: DashConstants.DYNAMIC, loadedTime: new Date() };
            manifestModelMock.setValue(dynamicManifest);

            const dynamicToStaticSpy = sinon.spy();
            const manifestUpdatedSpy = sinon.spy();
            eventBus.on(Events.DYNAMIC_TO_STATIC, dynamicToStaticSpy);
            eventBus.on(Events.MANIFEST_UPDATED, manifestUpdatedSpy);

            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                manifest: { type: DashConstants.STATIC, loadedTime: new Date() }
            });

            expect(dynamicToStaticSpy.calledOnce).to.be.true;
            expect(manifestModelMock.getValue()).to.equal(dynamicManifest);
            expect(manifestUpdatedSpy.called).to.be.false;

            eventBus.off(Events.DYNAMIC_TO_STATIC, dynamicToStaticSpy);
            eventBus.off(Events.MANIFEST_UPDATED, manifestUpdatedSpy);
        });
    });

    describe('refresh manifest location', function () {
        const patchLocation = [{ url: 'http://example.com/bar' }];
        const location = [{ url: 'http://example.com/baz' }];
        const manifest = {
            url: 'http://example.com'
        };

        let patchLocationStub, locationStub, loadStub;

        beforeEach(function () {
            patchLocationStub = sinon.stub(adapterMock, 'getPatchLocation');
            locationStub = sinon.stub(adapterMock, 'getLocation');
            loadStub = sinon.stub(manifestLoaderMock, 'load');
            manifestModelMock.setValue(manifest);
        });

        afterEach(function () {
            patchLocationStub.restore();
            locationStub.restore();
            loadStub.restore();
            manifestModelMock.setValue(null);

            patchLocationStub = null;
            locationStub = null;
            loadStub = null;
        });

        it('should utilize patch location for update if provided one', function () {
            patchLocationStub.returns(patchLocation);
            locationStub.returns(location);

            manifestUpdater.refreshManifest();

            expect(loadStub.calledWith(patchLocation[0].url)).to.be.true;
        });

        it('should utilize location for update if provided one and no patch location', function () {
            patchLocationStub.returns(null);
            locationStub.returns(location);

            manifestUpdater.refreshManifest();

            expect(loadStub.calledWith(location[0].url)).to.be.true;
        });

        it('should utilize original mpd location if no other signal provided', function () {
            patchLocationStub.returns([]);
            locationStub.returns([]);

            manifestUpdater.refreshManifest();

            expect(loadStub.calledWith(manifest.url)).to.be.true;
        });

        it('should make relative locations absolute relative to the manifest', function () {
            patchLocationStub.returns(null);
            locationStub.returns([{ url: 'baz' }]); // should convert to 'http://example.com/baz'

            manifestUpdater.refreshManifest();

            expect(loadStub.calledWith(location[0].url)).to.be.true;
        });
    });

    describe('content pending before playback started', () => {
        const REFRESH_DELAY_S = 2;
        const MPD_URL = 'http://example.com/manifest.mpd';
        let load;

        function loadDynamicManifest() {
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                manifest: { type: DashConstants.DYNAMIC, url: MPD_URL, loadedTime: new Date() }
            });
        }

        function failRefresh(code, sender = manifestLoaderMock) {
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender, error: { code } });
        }

        beforeEach(() => {
            vi.useFakeTimers();
            manifestUpdater.reset();
            manifestUpdater.initialize();
            load = vi.spyOn(manifestLoaderMock, 'load').mockImplementation(() => {});
            vi.spyOn(adapterMock, 'getLocation').mockReturnValue([]);
            vi.spyOn(adapterMock, 'getManifestUpdatePeriod').mockReturnValue(REFRESH_DELAY_S);
            loadDynamicManifest();
        });

        afterEach(() => {
            manifestUpdater.reset();
            manifestUpdater.initialize();
            manifestModelMock.setValue(null);
            errHandlerMock.reset();
            settings.reset();
            vi.useRealTimers();
        });

        it('does not refresh the MPD before playback started when the content is not pending', () => {
            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000 * 3);

            expect(load).not.toHaveBeenCalled();
        });

        it('refreshes the MPD after its update period while the content is pending', () => {
            eventBus.trigger(Events.MANIFEST_CONTENT_PENDING);

            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000 - 1);
            expect(load).not.toHaveBeenCalled();

            vi.advanceTimersByTime(1);
            expect(load).toHaveBeenCalledOnce();
            expect(load.mock.calls[0][0]).toBe(MPD_URL);
        });

        it('is no longer updating once the content is reported as pending', () => {
            manifestUpdater.refreshManifest();
            expect(manifestUpdater.getIsUpdating()).toBe(true);

            eventBus.trigger(Events.MANIFEST_CONTENT_PENDING);

            expect(manifestUpdater.getIsUpdating()).toBe(false);
        });

        it('keeps refreshing while the content stays pending', () => {
            eventBus.trigger(Events.MANIFEST_CONTENT_PENDING);
            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);
            loadDynamicManifest();
            eventBus.trigger(Events.MANIFEST_CONTENT_PENDING);

            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);

            expect(load).toHaveBeenCalledTimes(2);
        });

        it('keeps refreshing while the content is pending when an MPD refresh failed', () => {
            eventBus.trigger(Events.MANIFEST_CONTENT_PENDING);
            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);
            expect(manifestUpdater.getIsUpdating()).toBe(true);

            failRefresh(Errors.MANIFEST_LOADER_LOADING_FAILURE_ERROR_CODE);
            expect(manifestUpdater.getIsUpdating()).toBe(false);

            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);
            expect(load).toHaveBeenCalledTimes(2);
        });

        it('reports a parsing failure and keeps refreshing while the content is pending', () => {
            eventBus.trigger(Events.MANIFEST_CONTENT_PENDING);
            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);

            failRefresh(Errors.MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE);
            expect(errHandlerMock.errorCode).toBe(Errors.MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE);
            expect(manifestUpdater.getIsUpdating()).toBe(false);

            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);
            expect(load).toHaveBeenCalledTimes(2);
        });

        it('does not restart the refreshes while the content is pending when an MPD request of another loader failed', () => {
            eventBus.trigger(Events.MANIFEST_CONTENT_PENDING);
            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);
            expect(manifestUpdater.getIsUpdating()).toBe(true);

            // e.g. player.retrieveManifest(), which uses its own ManifestLoader
            failRefresh(Errors.MANIFEST_LOADER_LOADING_FAILURE_ERROR_CODE, {});

            expect(manifestUpdater.getIsUpdating()).toBe(true);
            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);
            expect(load).toHaveBeenCalledOnce();
        });

        [
            { failure: 'a parsing failure', code: Errors.MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE },
            { failure: 'a failed MPD refresh', code: Errors.MANIFEST_LOADER_LOADING_FAILURE_ERROR_CODE }
        ].forEach(({ failure, code }) => {
            it(`does not refresh before playback started after ${failure} when the content is not pending`, () => {
                manifestUpdater.refreshManifest();
                failRefresh(code);

                vi.advanceTimersByTime(REFRESH_DELAY_S * 1000 * 3);

                expect(load).toHaveBeenCalledOnce();
            });
        });

        it('keeps refreshing before playback started once the streams have been composed', () => {
            eventBus.trigger(Events.MANIFEST_CONTENT_PENDING);
            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);
            loadDynamicManifest();
            eventBus.trigger(Events.STREAMS_COMPOSED);

            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);

            expect(load).toHaveBeenCalledTimes(2);
        });

        it('keeps refreshing on a pause before playback of a stream whose content was pending started', () => {
            settings.update({ streaming: { scheduling: { scheduleWhilePaused: false } } });
            eventBus.trigger(Events.MANIFEST_CONTENT_PENDING);
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_PAUSED);

            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);

            expect(load).toHaveBeenCalledOnce();
        });

        it('keeps the current MPD on a response without content when external subtitles are added', () => {
            const onManifestUpdated = vi.fn();
            eventBus.on(Events.MANIFEST_UPDATED, onManifestUpdated);
            manifestUpdater.setConfig({
                customParametersModel: { getExternalSubtitles: () => [{ id: 'sub', periodId: null }] }
            });
            eventBus.trigger(Events.MANIFEST_CONTENT_PENDING);
            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000);

            try {
                eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { manifest: null });

                expect(onManifestUpdated).toHaveBeenCalledOnce();
            } finally {
                eventBus.off(Events.MANIFEST_UPDATED, onManifestUpdated);
                manifestUpdater.setConfig({ customParametersModel: CustomParametersModel(context).getInstance() });
            }
        });

        it('stops refreshing on a pause once playback of a stream whose content was pending started', () => {
            settings.update({ streaming: { scheduling: { scheduleWhilePaused: false } } });
            eventBus.trigger(Events.MANIFEST_CONTENT_PENDING);
            eventBus.trigger(Events.STREAMS_COMPOSED);
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_STARTED);
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_PAUSED);

            vi.advanceTimersByTime(REFRESH_DELAY_S * 1000 * 3);

            expect(load).not.toHaveBeenCalled();
        });
    });
});
