import StreamController from '../../../../src/streaming/controllers/StreamController.js';
import Events from '../../../../src/core/events/Events.js';
import ProtectionEvents from '../../../../src/streaming/protection/ProtectionEvents.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import ObjectsHelper from '../../helpers/ObjectsHelper.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import BaseURLControllerMock from '../../mocks/BaseURLControllerMock.js';
import ManifestLoaderMock from '../../mocks/ManifestLoaderMock.js';
import ManifestModelMock from '../../mocks/ManifestModelMock.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import ProtectionControllerMock from '../../mocks/ProtectionControllerMock.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import URIFragmentModelMock from '../../mocks/URIFragmentModelMock.js';
import CapabilitiesFilterMock from '../../mocks/CapabilitiesFilterMock.js';
import CapabilitiesMock from '../../mocks/CapabilitiesMock.js';
import ContentSteeringControllerMock from '../../mocks/ContentSteeringControllerMock.js';
import TextControllerMock from '../../mocks/TextControllerMock.js';
import ManifestUpdaterMock from '../../mocks/ManifestUpdaterMock.js';
import ServiceDescriptionController from '../../../../src/dash/controllers/ServiceDescriptionController.js';

import chai from 'chai';
import spies from 'chai-spies';
import sinon from 'sinon';

chai.use(spies);
const expect = chai.expect;

const context = {};
let streamController = StreamController(context).getInstance();
const eventBus = EventBus(context).getInstance();
let settings = Settings(context).getInstance();

const adapterMock = new AdapterMock();
const manifestLoaderMock = new ManifestLoaderMock();
const objectsHelper = new ObjectsHelper();
const timelineConverterMock = objectsHelper.getDummyTimelineConverter();
const manifestModelMock = new ManifestModelMock();
const errHandlerMock = new ErrorHandlerMock();
const dashMetricsMock = new DashMetricsMock();
const protectionControllerMock = new ProtectionControllerMock();
const videoModelMock = new VideoModelMock();
const playbackControllerMock = new PlaybackControllerMock();
const baseUrlControllerMock = new BaseURLControllerMock();
const uriFragmentModelMock = new URIFragmentModelMock();
const capabilitiesFilterMock = new CapabilitiesFilterMock();
const capabilitiesMock = new CapabilitiesMock();
const textControllerMock = new TextControllerMock();
const contentSteeringControllerMock = new ContentSteeringControllerMock();
const manifestUpdaterMock = new ManifestUpdaterMock();

Events.extend(ProtectionEvents);

describe('StreamController', function () {

    describe('streams array is empty', () => {

        it('should return null if getTimeRelativeToStreamId is called without parameters', () => {
            const time = streamController.getTimeRelativeToStreamId();

            expect(time).to.be.null; // jshint ignore:line
        });

        it('should return undefined if getStreamById is called without parameters', () => {
            const stream = streamController.getStreamById();

            expect(stream).to.be.null; // jshint ignore:line
        });

        it('should return null if getStreamById is called but no stream has been composed', () => {
            const stream = streamController.getStreamById('idx');

            expect(stream).to.be.null; // jshint ignore:line
        });

        it('should return null if getActiveStreamInfo is called without parameters, activeStream is undefined', () => {
            const activeStream = streamController.getActiveStreamInfo();

            expect(activeStream).to.be.null; // jshint ignore:line
        });

        it('should throw an exception when attempting to call initialize while setConfig has not been called', function () {
            expect(streamController.initialize.bind(streamController)).to.throw(Constants.MISSING_CONFIG_ERROR);
        });

        it('should throw an exception when attempting to call load while setConfig has not been called', function () {
            expect(streamController.load.bind(streamController)).to.throw(Constants.MISSING_CONFIG_ERROR);
        });

        it('should throw an exception when attempting to call load while setConfig has not been called properly - empty manifestLoader object', function () {
            streamController.setConfig({ manifestLoader: {} });
            expect(streamController.load.bind(streamController)).to.throw(Constants.MISSING_CONFIG_ERROR);
        });

        it('should throw an exception when attempting to call loadWithManifest while initialize has not been called', function () {
            expect(streamController.loadWithManifest.bind(streamController)).to.throw('initialize function has to be called previously');
        });

        it('should throw an exception when attempting to call reset while setConfig has not been called', function () {
            expect(streamController.reset.bind(streamController)).to.throw(Constants.MISSING_CONFIG_ERROR);
        });

        it('should return an empty array when attempting to call getActiveStreamProcessors while no activeStream has been defined', function () {
            const activeStreamProcessorsArray = streamController.getActiveStreamProcessors();

            expect(activeStreamProcessorsArray).to.be.instanceOf(Array); // jshint ignore:line
            expect(activeStreamProcessorsArray).to.be.empty; // jshint ignore:line
        });

        it('should return false when attempting to call hasAudioTrack, while no activeStream has been defined', function () {
            expect(streamController.hasAudioTrack()).to.be.false; // jshint ignore:line
        });

        it('should return false when attempting to call hasVideoTrack, while no activeStream has been defined', function () {
            expect(streamController.hasVideoTrack()).to.be.false; // jshint ignore:line
        });

        it('should return null when attempting to call getStreamForTime, and no stream has been composed', function () {
            const stream = streamController.getStreamForTime(10);

            expect(stream).to.be.null; // jshint ignore:line
        });
    });

    describe('Well initialized', () => {

        beforeEach(function () {
            settings.reset();
            streamController.setConfig({
                adapter: adapterMock,
                manifestLoader: manifestLoaderMock,
                timelineConverter: timelineConverterMock,
                manifestModel: manifestModelMock,
                errHandler: errHandlerMock,
                dashMetrics: dashMetricsMock,
                protectionController: protectionControllerMock,
                videoModel: videoModelMock,
                playbackController: playbackControllerMock,
                baseURLController: baseUrlControllerMock,
                capabilitiesFilter: capabilitiesFilterMock,
                textController: textControllerMock,
                contentSteeringController: contentSteeringControllerMock,
                settings: settings
            });

            streamController.initialize(false);
        });

        describe('event management', () => {
            it('should trigger MANIFEST_UPDATED event when loadWithManifest is called', function () {
                let spy = chai.spy();
                eventBus.on(Events.MANIFEST_UPDATED, spy);
                streamController.loadWithManifest({ loadedTime: new Date() });
                expect(spy).to.have.been.called.exactly(1);
                eventBus.off(Events.MANIFEST_UPDATED, spy);
            });

            it('should correctly call load function of ManifestLoader when load is called', function () {
                streamController.load('http://localhost:8080');
                expect(manifestLoaderMock.loadManifest).to.equal(true);
            });
        });

        describe('error management', () => {

            it('should throw an exception when attempting to composeStreams while no manifest has been parsed', function () {
                eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                expect(errHandlerMock.errorValue).to.include('There are no periods in the MPD');
            });

            it('should return the correct error when a playback error occurs : MEDIA_ERR_ABORTED', function () {
                eventBus.trigger(Events.PLAYBACK_ERROR, { error: { code: 1 } });

                expect(errHandlerMock.errorValue).to.include('MEDIA_ERR_ABORTED');
            });

            it('should return the correct error when a playback error occurs : MEDIA_ERR_NETWORK', function () {
                eventBus.trigger(Events.PLAYBACK_ERROR, { error: { code: 2 } });

                expect(errHandlerMock.errorValue).to.include('MEDIA_ERR_NETWORK');
            });

            it('should return the correct error when a playback error occurs : MEDIA_ERR_DECODE', function () {
                settings.update({ errors: { recoverAttempts: { mediaErrorDecode: 0 } } })
                eventBus.trigger(Events.PLAYBACK_ERROR, { error: { code: 3 } });

                expect(errHandlerMock.errorValue).to.include('MEDIA_ERR_DECODE');
            });

            it('should return the correct error when a playback error occurs : MEDIA_ERR_SRC_NOT_SUPPORTED', function () {
                eventBus.trigger(Events.PLAYBACK_ERROR, { error: { code: 4 } });

                expect(errHandlerMock.errorValue).to.include('MEDIA_ERR_SRC_NOT_SUPPORTED');
            });

            it('should return the correct error when a playback error occurs : MEDIA_ERR_ENCRYPTED', function () {
                eventBus.trigger(Events.PLAYBACK_ERROR, { error: { code: 5 } });

                expect(errHandlerMock.errorValue).to.include('MEDIA_ERR_ENCRYPTED');
            });

            it('should return the correct error when a playback error occurs : UNKNOWN', function () {
                eventBus.trigger(Events.PLAYBACK_ERROR, { error: { code: 6 } });

                expect(errHandlerMock.errorValue).to.include('UNKNOWN');
            });

            it('should call reset if MANIFEST_UPDATED event is triggered with an error parameter', function () {
                let spy = chai.spy();
                eventBus.on(Events.STREAM_TEARDOWN_COMPLETE, spy);

                eventBus.trigger(Events.MANIFEST_UPDATED, { error: {} });
                expect(spy).to.have.been.called.exactly(1);
            });
        });

        // Dodge: a shorter member of an anonymity set reaches its own content end while its trailing padding still
        // goes out, and a browser can let its playhead pass the period's end there (Firefox does). Ended then, the
        // player would stop with padding left, and the traffic would show the member's own length.
        describe('Dodge: the end of playback while a defended stream trails', function () {
            afterEach(function () {
                delete context._dodgeHandler;
            });

            it('the end is reached once the playhead is at the period end', function () {
                expect(streamController._isPlaybackEndReached()).to.be.true; // jshint ignore:line
            });

            it('not while a defended stream is in its trailing phase, or its end waits for the end of the plan', function () {
                context._dodgeHandler = { holdsPlaybackEnd: () => true };
                expect(streamController._isPlaybackEndReached()).to.be.false; // jshint ignore:line
                context._dodgeHandler = { holdsPlaybackEnd: () => false };
                expect(streamController._isPlaybackEndReached()).to.be.true; // jshint ignore:line
            });
        });

        describe('start time', function () {

            let expectedStartTime;
            let doneFn;
            let getStreamsInfoStub;
            let getIsDynamicStub;

            let staticStreamInfo = { manifestInfo: { isDynamic: false }, start: 10, duration: 600, id: '1' };
            let dynamicStreamInfo = {
                manifestInfo: { isDynamic: true, dvrWindowSize: 30, minBufferTime: 4 },
                start: 10,
                duration: Infinity,
                id: '1'
            };
            let dvrWindowRange = { start: 70, end: 100 };
            let liveStartTime = 85;

            let onInitialStreamSwitch = function (e) {
                try {
                    eventBus.off(Events.INITIAL_STREAM_SWITCH, onInitialStreamSwitch);
                    expect(e.startTime).to.equal(expectedStartTime);
                    doneFn();
                } catch (e) {
                    doneFn(e);
                }
            };

            beforeEach(function () {
                videoModelMock.time = -1;
                dashMetricsMock.addDVRInfo('video', Date.now(), null, dvrWindowRange);
                const serviceDescriptionController = ServiceDescriptionController(context).getInstance();

                streamController.setConfig({
                    adapter: adapterMock,
                    manifestLoader: manifestLoaderMock,
                    timelineConverter: timelineConverterMock,
                    manifestModel: manifestModelMock,
                    errHandler: errHandlerMock,
                    dashMetrics: dashMetricsMock,
                    protectionController: protectionControllerMock,
                    videoModel: videoModelMock,
                    playbackController: playbackControllerMock,
                    baseURLController: baseUrlControllerMock,
                    settings: settings,
                    uriFragmentModel: uriFragmentModelMock,
                    serviceDescriptionController
                });

                streamController.initialize(false);
                getStreamsInfoStub = sinon.stub(adapterMock, 'getStreamsInfo');
                getIsDynamicStub = sinon.stub(adapterMock, 'getIsDynamic');
                eventBus.on(Events.INITIAL_STREAM_SWITCH, onInitialStreamSwitch, this);
            });

            afterEach(function () {
                streamController.reset();
                getStreamsInfoStub.restore();
                getIsDynamicStub.restore();
                getStreamsInfoStub = null;
                getIsDynamicStub = null;
                eventBus.off(Events.INITIAL_STREAM_SWITCH, onInitialStreamSwitch);
                uriFragmentModelMock.reset();
            });

            describe('static streams', function () {

                beforeEach(function () {
                    getIsDynamicStub.returns(false);
                });


                it('should start static stream at period start', function (done) {
                    doneFn = done;

                    expectedStartTime = staticStreamInfo.start;
                    getStreamsInfoStub.returns([staticStreamInfo]);

                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                // Dodge's END-12 holds the end where _isPlaybackEndReached says so; the timer is what acts on it.
                it('fires PLAYBACK_ENDED from its end check only once the end is reached', async function () {
                    const clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
                    const isPlaybackEndReached = streamController._isPlaybackEndReached;
                    const ended = sinon.spy();
                    let isReached = false;
                    streamController._isPlaybackEndReached = () => isReached;
                    eventBus.on(Events.PLAYBACK_ENDED, ended, this);
                    try {
                        expectedStartTime = staticStreamInfo.start;
                        const switched = new Promise((resolve) => {
                            doneFn = resolve;
                        });
                        getStreamsInfoStub.returns([staticStreamInfo]);
                        eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                        await switched;

                        clock.tick(400);
                        expect(ended.called).to.be.false; // jshint ignore:line
                        isReached = true;
                        clock.tick(200);
                        expect(ended.calledOnce).to.be.true; // jshint ignore:line
                    } finally {
                        eventBus.off(Events.PLAYBACK_ENDED, ended, this);
                        streamController._isPlaybackEndReached = isPlaybackEndReached;
                        clock.restore();
                    }
                });

                it('should start static stream at #t', function (done) {
                    doneFn = done;

                    let uriStartTime = 10;
                    uriFragmentModelMock.setURIFragmentData({ t: uriStartTime.toString() });

                    expectedStartTime = staticStreamInfo.start + uriStartTime;

                    getStreamsInfoStub.returns([staticStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start static stream at #t with milliseconds', function (done) {
                    doneFn = done;

                    let uriStartTime = 10.555;
                    uriFragmentModelMock.setURIFragmentData({ t: uriStartTime.toString() });

                    expectedStartTime = staticStreamInfo.start + uriStartTime;

                    getStreamsInfoStub.returns([staticStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start static stream at period start if #t is before period start', function (done) {
                    doneFn = done;

                    let uriStartTime = -20;
                    uriFragmentModelMock.setURIFragmentData({ t: uriStartTime.toString() });

                    expectedStartTime = staticStreamInfo.start;

                    getStreamsInfoStub.returns([staticStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start static stream at period start if #t=posix: notation is used', function (done) {
                    doneFn = done;

                    let uriStartTime = 10;
                    uriFragmentModelMock.setURIFragmentData({ t: 'posix:' + uriStartTime.toString() });

                    expectedStartTime = staticStreamInfo.start;

                    getStreamsInfoStub.returns([staticStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start static stream at period start if #t= is not a valid', function (done) {
                    doneFn = done;

                    uriFragmentModelMock.setURIFragmentData({ t: 'abcd' });

                    expectedStartTime = staticStreamInfo.start;

                    getStreamsInfoStub.returns([staticStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });
            });

            describe('dynamic streams', function () {

                before(function () {
                    adapterMock.setRegularPeriods([
                        {
                            mpd: {
                                availabilityStartTime: new Date(0)
                            }
                        }
                    ])
                })

                after(function () {
                    adapterMock.setRegularPeriods([]);
                })

                beforeEach(function () {
                    getIsDynamicStub.returns(true);
                });

                it('should start dynamic stream at live start time', function (done) {
                    doneFn = done;

                    expectedStartTime = liveStartTime;

                    getStreamsInfoStub.returns([dynamicStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start dynamic stream at #t', function (done) {
                    doneFn = done;

                    let uriStartTime = 70;
                    uriFragmentModelMock.setURIFragmentData({ t: uriStartTime.toString() });

                    expectedStartTime = dynamicStreamInfo.start + uriStartTime;

                    getStreamsInfoStub.returns([dynamicStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start dynamic stream at live start time if #t is before DVR window range', function (done) {
                    doneFn = done;

                    let uriStartTime = -10;
                    uriFragmentModelMock.setURIFragmentData({ t: uriStartTime.toString() });

                    expectedStartTime = dvrWindowRange.start;

                    getStreamsInfoStub.returns([dynamicStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start dynamic stream at live start time if #t is not valid', function (done) {
                    doneFn = done;

                    uriFragmentModelMock.setURIFragmentData({ t: 'abcd' });

                    expectedStartTime = liveStartTime;

                    getStreamsInfoStub.returns([dynamicStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start dynamic stream at #t=posix', function (done) {
                    doneFn = done;

                    let uriStartTime = dvrWindowRange.start + 10;
                    uriFragmentModelMock.setURIFragmentData({ t: 'posix:' + uriStartTime.toString() });

                    expectedStartTime = uriStartTime;

                    getStreamsInfoStub.returns([dynamicStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start dynamic stream at #t=posix on millisecond level', function (done) {
                    doneFn = done;

                    let uriStartTime = dvrWindowRange.start + 10.555;
                    uriFragmentModelMock.setURIFragmentData({ t: 'posix:' + uriStartTime.toString() });

                    expectedStartTime = uriStartTime;

                    getStreamsInfoStub.returns([dynamicStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start dynamic stream at DVR window start if #t=posix is before DVR window range', function (done) {
                    doneFn = done;

                    let uriStartTime = 0;
                    uriFragmentModelMock.setURIFragmentData({ t: 'posix:' + uriStartTime.toString() });

                    expectedStartTime = dvrWindowRange.start;

                    getStreamsInfoStub.returns([dynamicStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start dynamic stream at live start time if #t=posix is beyond DVR window range', function (done) {
                    doneFn = done;

                    let uriStartTime = dvrWindowRange + 10;
                    uriFragmentModelMock.setURIFragmentData({ t: 'posix:' + uriStartTime.toString() });

                    expectedStartTime = liveStartTime;

                    getStreamsInfoStub.returns([dynamicStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });

                it('should start dynamic stream at live start time if #t=posix is not valid', function (done) {
                    doneFn = done;

                    uriFragmentModelMock.setURIFragmentData({ t: 'posix:abcd' });

                    expectedStartTime = liveStartTime;

                    getStreamsInfoStub.returns([dynamicStreamInfo]);
                    eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
                });
            });
        });

        // A period switch that does not keep the buffers detaches the MediaSource and attaches a new one. The earlier
        // period's SourceBuffers belong to the detached MediaSource, so the next period must create its own: appended
        // to the old ones, its segments never reach the element, which stays at readyState 0.
        describe('period switch', function () {
            const firstPeriod = { manifestInfo: { isDynamic: false }, start: 0, duration: 32, id: 'p0', index: 0 };
            const secondPeriod = { manifestInfo: { isDynamic: false }, start: 32, duration: 32, id: 'p1', index: 1 };
            const videoSink = { getType: () => 'video' };
            let getStreamsInfoStub;
            let getIsDynamicStub;
            let element;

            beforeEach(function () {
                element = videoModelMock.element;
                videoModelMock.element = null;
                dashMetricsMock.addDVRInfo('video', Date.now(), null, { start: 0, end: 64 });
                capabilitiesMock.isProtectionCompatible = () => true;
                capabilitiesMock.supportsChangeType = () => true;
                streamController.setConfig({
                    adapter: adapterMock,
                    manifestLoader: manifestLoaderMock,
                    timelineConverter: timelineConverterMock,
                    manifestModel: manifestModelMock,
                    errHandler: errHandlerMock,
                    dashMetrics: dashMetricsMock,
                    protectionController: protectionControllerMock,
                    videoModel: videoModelMock,
                    playbackController: playbackControllerMock,
                    baseURLController: baseUrlControllerMock,
                    settings: settings,
                    uriFragmentModel: uriFragmentModelMock,
                    serviceDescriptionController: ServiceDescriptionController(context).getInstance(),
                    capabilities: capabilitiesMock
                });
                streamController.initialize(false);
                getStreamsInfoStub = sinon.stub(adapterMock, 'getStreamsInfo').returns([firstPeriod, secondPeriod]);
                getIsDynamicStub = sinon.stub(adapterMock, 'getIsDynamic').returns(false);
            });

            afterEach(function () {
                streamController.reset();
                getStreamsInfoStub.restore();
                getIsDynamicStub.restore();
                videoModelMock.element = element;
                playbackControllerMock.seeking = false;
            });

            // Plays the first period, ends it, and hands the second period's activation to `check`.
            function switchPeriods(done, check) {
                let isChecked = false;
                const onInitialStreamSwitch = () => {
                    eventBus.off(Events.INITIAL_STREAM_SWITCH, onInitialStreamSwitch);
                    const [first, second] = streamController.getStreams();
                    sinon.stub(first, 'activate').resolves();
                    sinon.stub(first, 'startScheduleControllers');
                    sinon.stub(first, 'deactivate');
                    sinon.stub(first, 'getStreamProcessors').returns([{
                        getBuffer: () => videoSink,
                        getRepresentation: () => ({ mediaInfo: { type: 'video' } })
                    }]);
                    sinon.stub(second, 'activate').callsFake((mediaSource, previousSinks) => {
                        if (!isChecked) {
                            isChecked = true;
                            try {
                                check(previousSinks);
                                done();
                            } catch (e) {
                                done(e);
                            }
                        }
                        return Promise.resolve();
                    });
                    const onFirstPeriodStarted = () => {
                        eventBus.off(Events.PERIOD_SWITCH_COMPLETED, onFirstPeriodStarted);
                        eventBus.trigger(Events.PLAYBACK_ENDED, { isLast: false });
                    };
                    eventBus.on(Events.PERIOD_SWITCH_COMPLETED, onFirstPeriodStarted);
                };
                eventBus.on(Events.INITIAL_STREAM_SWITCH, onInitialStreamSwitch);
                eventBus.trigger(Events.TIME_SYNCHRONIZATION_COMPLETED);
            }

            it('a switch that does not keep the buffers gives the next period new SourceBuffers', function (done) {
                settings.update({ streaming: { buffer: { reuseExistingSourceBuffers: false } } });
                switchPeriods(done, (previousSinks) => {
                    expect(previousSinks.size).to.equal(0);
                });
            });

            it('a switch that keeps the buffers gives the next period the earlier ones', function (done) {
                settings.update({ streaming: { buffer: { reuseExistingSourceBuffers: true } } });
                switchPeriods(done, (previousSinks) => {
                    expect(previousSinks.get('video')).to.equal(videoSink);
                });
            });
        });
    });

    describe('refreshManifest', function () {
        beforeEach(function () {
            streamController.setConfig({
                manifestUpdater: manifestUpdaterMock
            });
            sinon.spy(manifestUpdaterMock, 'refreshManifest');
            sinon.stub(manifestUpdaterMock, 'getIsUpdating');
        });


        afterEach(function () {
            manifestUpdaterMock.refreshManifest.restore();
            manifestUpdaterMock.getIsUpdating.restore();
        });


        it('calls refreshManifest on ManifestUpdater', function () {
            streamController.refreshManifest();

            expect(manifestUpdaterMock.refreshManifest.calledOnce).to.be.true;
        });

        it('does not call refreshManifest on ManifrstUpdater if it is already updating', function () {
            manifestUpdaterMock.getIsUpdating.returns(true)

            streamController.refreshManifest();

            expect(manifestUpdaterMock.refreshManifest.notCalled).to.be.true;
        })
    });
});
