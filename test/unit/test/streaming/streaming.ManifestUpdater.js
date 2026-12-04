import ManifestUpdater from './../../../../src/streaming/ManifestUpdater.js';
import Events from '../../../../src/core/events/Events.js';
import EventBus from '../../../../src/core/EventBus.js';
import Errors from '../../../../src/core/errors/Errors.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import Settings from '../../../../src/core/Settings.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import ManifestModelMock from '../../mocks/ManifestModelMock.js';
import ManifestLoaderMock from '../../mocks/ManifestLoaderMock.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import ContentSteeringControllerMock from '../../mocks/ContentSteeringControllerMock.js';

import chai from 'chai';
import sinon from 'sinon';
const expect = chai.expect;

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

    // Manifest updates arm the refresh timer. Fake timers keep it from firing after a test has finished.
    let clock;

    beforeEach(function () {
        clock = sinon.useFakeTimers();
    });

    afterEach(function () {
        clock.restore();
    });

    it('should not call MANIFEST_UPDATED if a loading error occurs, no error should be sent', function () {
        const spy = chai.spy();
        eventBus.on(Events.MANIFEST_UPDATED, spy);

        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
            error: { code: Errors.MANIFEST_LOADER_LOADING_FAILURE_ERROR_CODE, message: manifestErrorMockText }
        });

        expect(spy).to.have.not.been.called();

        eventBus.off(Events.MANIFEST_UPDATED, spy);

        expect(errHandlerMock.errorCode).to.equal(undefined);
    });

    it('should not call MANIFEST_UPDATED if a parsing error occurs, errorHandler should send an error', function () {
        const spy = chai.spy();
        eventBus.on(Events.MANIFEST_UPDATED, spy);

        eventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, {
            error: { code: Errors.MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE, message: manifestErrorMockText }
        });

        expect(spy).to.have.not.been.called();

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

    describe('manifest refresh timer', function () {
        const refreshContext = {};
        const refreshEventBus = EventBus(refreshContext).getInstance();
        const refreshSettings = Settings(refreshContext).getInstance();
        const refreshManifestLoaderMock = new ManifestLoaderMock();
        const minimumUpdatePeriod = 2;
        let refreshManifestUpdater, updatePeriodStub, loadStub;

        // The initial pause state is derived from the settings, so they have to be applied before calling this function
        function createManifestUpdater(streamController) {
            refreshManifestUpdater = ManifestUpdater(refreshContext).create();
            refreshManifestUpdater.setConfig({
                adapter: adapterMock,
                manifestModel: manifestModelMock,
                manifestLoader: refreshManifestLoaderMock,
                errHandler: errHandlerMock,
                contentSteeringController: contentSteeringControllerMock,
                settings: refreshSettings,
                streamController
            });
            refreshManifestUpdater.initialize();
        }

        function createDynamicManifest() {
            return { type: DashConstants.DYNAMIC, url: 'http://example.com/live.mpd', loadedTime: new Date() };
        }

        // Simulates the StreamController, which composes the streams after every manifest update
        function loadDynamicManifest() {
            const manifest = createDynamicManifest();
            manifestModelMock.setValue(manifest);
            refreshEventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { manifest });
            refreshEventBus.trigger(Events.STREAMS_COMPOSED);
        }

        function disableScheduleWhilePaused() {
            refreshSettings.update({ streaming: { scheduling: { scheduleWhilePaused: false } } });
        }

        beforeEach(function () {
            updatePeriodStub = sinon.stub(adapterMock, 'getManifestUpdatePeriod').returns(minimumUpdatePeriod);
            loadStub = sinon.stub(refreshManifestLoaderMock, 'load');
        });

        afterEach(function () {
            refreshManifestUpdater.reset();
            updatePeriodStub.restore();
            loadStub.restore();
            manifestModelMock.setValue(null);
            refreshSettings.reset();
        });

        it('should refresh a dynamic manifest before playback has started if scheduleWhilePaused is enabled', function () {
            createManifestUpdater();
            loadDynamicManifest();

            clock.tick(minimumUpdatePeriod * 1000);

            expect(loadStub.calledOnceWith('http://example.com/live.mpd')).to.be.true;
        });

        it('should not refresh a dynamic manifest before playback has started if scheduleWhilePaused is disabled', function () {
            disableScheduleWhilePaused();
            createManifestUpdater();
            loadDynamicManifest();

            clock.tick(minimumUpdatePeriod * 1000);

            expect(loadStub.called).to.be.false;
        });

        it('should keep refreshing during playback if scheduleWhilePaused is disabled', function () {
            disableScheduleWhilePaused();
            createManifestUpdater();
            loadDynamicManifest();

            refreshEventBus.trigger(MediaPlayerEvents.PLAYBACK_STARTED);
            clock.tick(minimumUpdatePeriod * 1000);
            loadDynamicManifest();
            clock.tick(minimumUpdatePeriod * 1000);

            expect(loadStub.calledTwice).to.be.true;
        });

        it('should arm the refresh timer only after the streams of the initial manifest are composed', function () {
            createManifestUpdater();
            const manifest = createDynamicManifest();
            manifestModelMock.setValue(manifest);
            refreshEventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { manifest });

            clock.tick(minimumUpdatePeriod * 1000);
            expect(loadStub.called).to.be.false;
            expect(clock.countTimers()).to.equal(0);

            refreshEventBus.trigger(Events.STREAMS_COMPOSED);
            clock.tick(minimumUpdatePeriod * 1000 - 1);
            expect(loadStub.called).to.be.false;
            clock.tick(1);
            expect(loadStub.calledOnce).to.be.true;
        });

        it('should arm the refresh timer only after the streams of a manifest set via setManifest() are composed', function () {
            createManifestUpdater();
            const manifest = createDynamicManifest();
            manifestModelMock.setValue(manifest);
            refreshManifestUpdater.setManifest(manifest);

            clock.tick(minimumUpdatePeriod * 1000);
            expect(loadStub.called).to.be.false;
            expect(clock.countTimers()).to.equal(0);

            refreshEventBus.trigger(Events.STREAMS_COMPOSED);
            clock.tick(minimumUpdatePeriod * 1000 - 1);
            expect(loadStub.called).to.be.false;
            clock.tick(1);
            expect(loadStub.calledOnce).to.be.true;
        });

        it('should not keep a timer running while the initial composition is pending, e.g. because the AST is in the future', function () {
            createManifestUpdater();
            const manifest = createDynamicManifest();
            manifestModelMock.setValue(manifest);
            refreshEventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { manifest });

            clock.tick(100 * minimumUpdatePeriod * 1000);

            expect(clock.countTimers()).to.equal(0);
            expect(loadStub.called).to.be.false;
        });

        it('should not push back a scheduled refresh when playback starts', function () {
            createManifestUpdater();
            loadDynamicManifest();

            clock.tick(minimumUpdatePeriod * 1000 - 100);
            refreshEventBus.trigger(MediaPlayerEvents.PLAYBACK_STARTED);
            clock.tick(100);

            expect(loadStub.calledOnce).to.be.true;
        });

        it('should apply a change of scheduleWhilePaused to a scheduled refresh', function () {
            createManifestUpdater();
            loadDynamicManifest();

            disableScheduleWhilePaused();
            clock.tick(minimumUpdatePeriod * 1000);

            expect(loadStub.called).to.be.false;
        });

        it('should refresh before the initial autoplay attempt if scheduleWhilePaused is disabled', function () {
            disableScheduleWhilePaused();
            createManifestUpdater({ getInitialPlayback: () => true, getAutoPlay: () => true });
            loadDynamicManifest();

            clock.tick(minimumUpdatePeriod * 1000);

            expect(loadStub.calledOnce).to.be.true;
        });

        it('should not refresh after the initial autoplay attempt while paused if scheduleWhilePaused is disabled', function () {
            disableScheduleWhilePaused();
            createManifestUpdater({ getInitialPlayback: () => false, getAutoPlay: () => true });
            loadDynamicManifest();

            clock.tick(minimumUpdatePeriod * 1000);

            expect(loadStub.called).to.be.false;
        });

        it('should postpone a requested refresh until the streams of the initial manifest are composed', function () {
            disableScheduleWhilePaused();
            createManifestUpdater();
            const manifest = createDynamicManifest();
            manifestModelMock.setValue(manifest);
            refreshEventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { manifest });

            refreshManifestUpdater.requestRefresh();
            expect(loadStub.called).to.be.false;

            refreshEventBus.trigger(Events.STREAMS_COMPOSED);
            expect(loadStub.calledOnceWith('http://example.com/live.mpd')).to.be.true;
        });

        it('should refresh immediately on request if no update is in progress', function () {
            disableScheduleWhilePaused();
            createManifestUpdater();
            loadDynamicManifest();

            refreshManifestUpdater.requestRefresh();

            expect(loadStub.calledOnce).to.be.true;
        });

        it('should not repeat a postponed refresh after the next composition', function () {
            disableScheduleWhilePaused();
            createManifestUpdater();
            const manifest = createDynamicManifest();
            manifestModelMock.setValue(manifest);
            refreshEventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { manifest });

            refreshManifestUpdater.requestRefresh();
            refreshManifestUpdater.requestRefresh();
            refreshEventBus.trigger(Events.STREAMS_COMPOSED);
            loadDynamicManifest();

            expect(loadStub.calledOnce).to.be.true;
        });

        it('should drop a postponed refresh on reset', function () {
            disableScheduleWhilePaused();
            createManifestUpdater();
            const manifest = createDynamicManifest();
            manifestModelMock.setValue(manifest);
            refreshEventBus.trigger(Events.INTERNAL_MANIFEST_LOADED, { manifest });

            refreshManifestUpdater.requestRefresh();
            refreshManifestUpdater.reset();
            refreshManifestUpdater.initialize();
            refreshEventBus.trigger(Events.STREAMS_COMPOSED);

            expect(loadStub.called).to.be.false;
        });

        it('should keep refreshing while paused if scheduleWhilePaused is enabled', function () {
            createManifestUpdater();
            loadDynamicManifest();
            refreshEventBus.trigger(MediaPlayerEvents.PLAYBACK_STARTED);

            refreshEventBus.trigger(MediaPlayerEvents.PLAYBACK_PAUSED);
            clock.tick(minimumUpdatePeriod * 1000);

            expect(loadStub.calledOnce).to.be.true;
        });

        it('should stop refreshing while paused if scheduleWhilePaused is disabled', function () {
            disableScheduleWhilePaused();
            createManifestUpdater();
            loadDynamicManifest();
            refreshEventBus.trigger(MediaPlayerEvents.PLAYBACK_STARTED);

            refreshEventBus.trigger(MediaPlayerEvents.PLAYBACK_PAUSED);
            clock.tick(minimumUpdatePeriod * 1000);

            expect(loadStub.called).to.be.false;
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
