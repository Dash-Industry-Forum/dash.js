import ManifestUpdater from './../../../../src/streaming/ManifestUpdater.js';
import Events from '../../../../src/core/events/Events.js';
import EventBus from '../../../../src/core/EventBus.js';
import Errors from '../../../../src/core/errors/Errors.js';
import Settings from '../../../../src/core/Settings.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import ManifestModelMock from '../../mocks/ManifestModelMock.js';
import ManifestLoaderMock from '../../mocks/ManifestLoaderMock.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import ContentSteeringControllerMock from '../../mocks/ContentSteeringControllerMock.js';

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
            sender: manifestLoaderMock,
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
            sender: manifestLoaderMock,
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
        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: manifestLoaderMock });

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
        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: manifestLoaderMock, manifest: patch });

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
        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: manifestLoaderMock, manifest: patch });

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
        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: manifestLoaderMock, manifest: patch });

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

    describe('a manifest loaded by another loader', function () {
        // MediaPlayer.retrieveManifest() and the offline module load manifests with loaders of their own, on the
        // same event bus.
        const otherLoader = {};

        afterEach(function () {
            manifestUpdater.reset();
            manifestUpdater.initialize();
            manifestModelMock.setValue(null);
        });

        it('should not replace the playing stream\'s manifest with it', function () {
            const playing = { type: 'dynamic', loadedTime: new Date() };
            const retrieved = { type: 'static', loadedTime: new Date() };
            manifestModelMock.setValue(playing);
            const updated = sinon.spy();
            const toStatic = sinon.spy();
            eventBus.on(Events.MANIFEST_UPDATED, updated);
            eventBus.on(Events.DYNAMIC_TO_STATIC, toStatic);

            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: otherLoader, manifest: retrieved });

            eventBus.off(Events.MANIFEST_UPDATED, updated);
            eventBus.off(Events.DYNAMIC_TO_STATIC, toStatic);
            expect(manifestModelMock.getValue()).to.equal(playing);
            expect(updated.called).to.be.false;
            expect(toStatic.called).to.be.false;
        });

        it('should not report its parsing error', function () {
            const errorSpy = sinon.spy(errHandlerMock, 'error');

            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                sender: otherLoader,
                error: { code: Errors.MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE, message: manifestErrorMockText }
            });

            errorSpy.restore();
            expect(errorSpy.called).to.be.false;
        });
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
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { sender: manifestLoaderMock, manifest: staticManifest });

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
                sender: manifestLoaderMock,
                manifest: { type: DashConstants.STATIC, loadedTime: new Date() }
            });
            eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
                sender: manifestLoaderMock,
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
                sender: manifestLoaderMock,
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
});
