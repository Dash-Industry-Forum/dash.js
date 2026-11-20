import StreamProcessor from '../../../../src/streaming/StreamProcessor.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Settings from '../../../../src/core/Settings.js';
import Debug from '../../../../src/core/Debug.js';
import {expect} from 'chai';
import sinon from 'sinon';

const context = {};

const streamInfo = {
    id: 'streamId',
    manifestInfo: {
        isDynamic: true
    }
};

describe('StreamProcessor', function () {
    describe('StreamProcessor not initialized', function () {
        let streamProcessor = null;

        beforeEach(function () {
            streamProcessor = StreamProcessor(context).create({streamInfo: streamInfo});
        });

        afterEach(function () {
            streamProcessor.reset();
        });

        it('setExplicitBufferingTime should not throw an error', function () {
            expect(streamProcessor.setExplicitBufferingTime.bind(streamProcessor)).to.not.throw();
        });

        it('setEnhancementStreamProcessor should exist', function () {
            expect(streamProcessor.setEnhancementStreamProcessor).to.be.a('function');
        });

        it('setEnhancementStreamProcessor should not throw an error', function () {
            expect(streamProcessor.setEnhancementStreamProcessor.bind(streamProcessor, {})).to.not.throw();
        });

    });

    // When no request comes back for the time it is buffering at, dash.js takes it
    // for a gap and moves that time. A defended stream whose plan has gone out to
    // the end has nothing left to request and is finished, not in a gap, and
    // moving the time would only loop with the gap controller (SW-6).
    describe('Dodge: seeks and a defended stream whose plan has gone out', function () {
        const REPRESENTATION = {
            id: 'video_1000k',
            segmentDuration: 2,
            adaptation: { period: { mpd: { mediaPresentationDuration: 100 } } }
        };
        let spContext, streamProcessor, dashHandler, playbackController;

        function replace(name, instance) {
            FactoryMaker.extend(name, function () {
                return instance;
            }, false, spContext);
        }

        beforeEach(function () {
            spContext = {};
            Debug(spContext).getInstance();
            dashHandler = {
                initialize: () => {},
                reset: () => {},
                updateDefendedStreamInfo: () => {},
                getNextSegmentRequest: () => null,
                isDefendedPlanFinished: sinon.stub().returns(false),
                getValidTimeAheadOfTargetTime: sinon.stub().returns(10),
                isLastSegmentRequested: () => true,
                getCurrentIndex: () => 49
            };
            replace('DashHandler', dashHandler);
            replace('SegmentsController', {});
            replace('RepresentationController', {
                getCurrentRepresentation: () => REPRESENTATION,
                reset: () => {}
            });
            replace('BufferController', {
                initialize: () => {},
                getIsPruningInProgress: () => false,
                getIsBufferingCompleted: () => false,
                segmentRequestingCompleted: () => {},
                reset: () => {}
            });
            replace('ScheduleController', {
                initialize: () => {},
                startScheduleTimer: () => {},
                clearScheduleTimer: () => {},
                reset: () => {}
            });
            playbackController = {
                getIsManifestUpdateInProgress: () => false,
                getTime: () => 0,
                isSeeking: () => false,
                seek: sinon.spy()
            };
            streamProcessor = StreamProcessor(spContext).create({
                streamInfo: { id: 'streamId', manifestInfo: { isDynamic: false } },
                type: 'video',
                abrController: { registerStreamType: () => {}, unRegisterStreamType: () => {} },
                mediaPlayerModel: { getScheduleTimeout: () => 500 },
                playbackController,
                settings: Settings(spContext).getInstance()
            });
            streamProcessor.initialize({}, true, true);
        });

        afterEach(function () {
            streamProcessor.reset();
        });

        function askForTheNextSegment() {
            EventBus(spContext).getInstance().trigger(Events.MEDIA_FRAGMENT_NEEDED, {},
                { streamId: 'streamId', mediaType: 'video' });
        }

        it('a plan that has not gone out: the time is moved past what dash.js takes for a gap', function () {
            askForTheNextSegment();

            expect(dashHandler.isDefendedPlanFinished.calledWith(REPRESENTATION, 0)).to.be.true; // jshint ignore:line
            expect(playbackController.seek.calledOnceWith(10, false, false)).to.be.true; // jshint ignore:line
        });

        it('a plan that has gone out: nothing is moved, the stream finishes', function () {
            dashHandler.isDefendedPlanFinished.returns(true);
            const completed = sinon.spy();
            const listener = {};
            const bus = EventBus(spContext).getInstance();
            bus.on(Events.STREAM_REQUESTING_COMPLETED, completed, listener);
            try {
                askForTheNextSegment();
            } finally {
                bus.off(Events.STREAM_REQUESTING_COMPLETED, completed, listener);
            }

            expect(dashHandler.getValidTimeAheadOfTargetTime.called).to.be.false; // jshint ignore:line
            expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            expect(completed.calledOnce).to.be.true; // jshint ignore:line
        });
    });

    // The wait before a defended stream's next request runs from the response (PACE-13): DodgeHandler re-arms
    // the schedule timer there. An append ends when the member's own segment has gone in, which differs between
    // members of a set, so its end does not re-arm the timer of a defended stream.
    describe('Dodge: the end of an append', function () {
        let spContext, streamProcessor, dashHandler, scheduleController;

        function replace(name, instance) {
            FactoryMaker.extend(name, function () {
                return instance;
            }, false, spContext);
        }

        beforeEach(function () {
            spContext = {};
            Debug(spContext).getInstance();
            dashHandler = {
                initialize: () => {},
                reset: () => {},
                getIsDefended: sinon.stub().returns(true)
            };
            replace('DashHandler', dashHandler);
            replace('SegmentsController', {});
            replace('RepresentationController', { reset: () => {} });
            replace('BufferController', { initialize: () => {}, reset: () => {} });
            scheduleController = {
                initialize: () => {},
                startScheduleTimer: sinon.spy(),
                setLastInitializedRepresentationId: sinon.spy(),
                clearScheduleTimer: () => {},
                reset: () => {}
            };
            replace('ScheduleController', scheduleController);
            streamProcessor = StreamProcessor(spContext).create({
                streamInfo: { id: 'streamId', manifestInfo: { isDynamic: false } },
                type: 'video',
                abrController: { registerStreamType: () => {}, unRegisterStreamType: () => {} },
                mediaPlayerModel: { getScheduleTimeout: () => 500 },
                playbackController: { getIsManifestUpdateInProgress: () => false },
                settings: Settings(spContext).getInstance()
            });
            streamProcessor.initialize({}, true, true);
        });

        afterEach(function () {
            streamProcessor.reset();
        });

        function appended(segmentType) {
            EventBus(spContext).getInstance().trigger(Events.BYTES_APPENDED_END_FRAGMENT,
                { segmentType, representationId: 'video_1000k', mediaType: 'video' },
                { streamId: 'streamId', mediaType: 'video' });
        }

        it('a defended stream: the schedule timer is not restarted', function () {
            appended('MediaSegment');

            expect(scheduleController.startScheduleTimer.called).to.be.false; // jshint ignore:line
        });

        it('a defended stream: an init segment is still recorded as the one the SourceBuffer is initialized for',
            function () {
                appended('InitializationSegment');

                expect(scheduleController.setLastInitializedRepresentationId.calledOnceWith('video_1000k'))
                    .to.be.true; // jshint ignore:line
                expect(scheduleController.startScheduleTimer.called).to.be.false; // jshint ignore:line
            });

        it('a stream no defense covers: the schedule timer restarts at once', function () {
            dashHandler.getIsDefended.returns(false);
            appended('MediaSegment');

            expect(scheduleController.startScheduleTimer.calledOnceWith(0)).to.be.true; // jshint ignore:line
        });
    });

    // BOLA asks the schedule controller to hold the next request back (setTimeToLoadDelay) when it would overfill
    // the buffer at a lower quality, and HTTPLoader then sends it that much later. A defended stream's requests go
    // out at the wait after the response (PACE-13), and BOLA's state follows each member's own releases.
    describe('Dodge: BOLA\'s delay before a request', function () {
        const REPRESENTATION = { id: 'video_1000k', range: null };
        let spContext, streamProcessor, dashHandler, scheduleController, fragmentModel;

        function replace(name, instance) {
            FactoryMaker.extend(name, function () {
                return instance;
            }, false, spContext);
        }

        beforeEach(async function () {
            spContext = {};
            Debug(spContext).getInstance();
            dashHandler = {
                initialize: () => {},
                reset: () => {},
                updateDefendedStreamInfo: () => {},
                getIsDefended: sinon.stub().returns(true),
                getSegmentRequestForTime: () => ({ url: 's.m4s', range: '0-99', startTime: 0, duration: 2 })
            };
            replace('DashHandler', dashHandler);
            replace('SegmentsController', {});
            replace('RepresentationController', {
                getCurrentRepresentation: () => REPRESENTATION,
                getCurrentCompositeRepresentation: () => REPRESENTATION,
                updateData: () => Promise.resolve(),
                reset: () => {}
            });
            replace('BufferController', {
                initialize: () => {},
                getIsBufferingCompleted: () => true,
                getIsPruningInProgress: () => false,
                reset: () => {}
            });
            scheduleController = {
                initialize: () => {},
                startScheduleTimer: () => {},
                clearScheduleTimer: () => {},
                getTimeToLoadDelay: () => 2000,
                setTimeToLoadDelay: sinon.spy(),
                reset: () => {}
            };
            replace('ScheduleController', scheduleController);
            fragmentModel = { executeRequest: sinon.spy(), abortRequests: () => {}, reset: () => {} };
            streamProcessor = StreamProcessor(spContext).create({
                streamInfo: { id: 'streamId', manifestInfo: { isDynamic: false } },
                type: 'video',
                adapter: { areMediaInfosEqual: () => false },
                abrController: {
                    registerStreamType: () => {},
                    unRegisterStreamType: () => {},
                    handleNewMediaInfo: () => {},
                    getInitialBitrateFor: () => 1000,
                    getOptimalRepresentationForBitrate: () => REPRESENTATION,
                    getPossibleVoRepresentations: () => [REPRESENTATION]
                },
                fragmentModel,
                segmentBlacklistController: { contains: () => false },
                mediaPlayerModel: { getScheduleTimeout: () => 500 },
                playbackController: { getIsManifestUpdateInProgress: () => false },
                settings: Settings(spContext).getInstance()
            });
            streamProcessor.initialize({}, true, true);
            await streamProcessor.selectMediaInfo({ newMediaInfo: { type: 'video', isText: false, isFragmented: true } });
            streamProcessor.setExplicitBufferingTime(0);
        });

        afterEach(function () {
            streamProcessor.reset();
        });

        function mediaNeeded() {
            EventBus(spContext).getInstance().trigger(Events.MEDIA_FRAGMENT_NEEDED, {},
                { streamId: 'streamId', mediaType: 'video' });
            return fragmentModel.executeRequest.lastCall.args[0];
        }

        it('a defended stream\'s request is not held back', function () {
            const request = mediaNeeded();
            expect(request.delayLoadingTime).to.be.NaN; // jshint ignore:line
            expect(scheduleController.setTimeToLoadDelay.calledWith(0)).to.be.true; // jshint ignore:line
        });

        it('a stream no defense covers is held back as BOLA asks', function () {
            dashHandler.getIsDefended.returns(false);
            const before = Date.now();
            const request = mediaNeeded();
            expect(request.delayLoadingTime).to.be.at.least(before + 2000);
        });
    });

    // With streaming.cacheInitSegments on, dash.js appends an init segment it has cached instead of requesting it.
    // A defended stream's init segments reach the wire as its init cycles, which a switch or a seek replays (SW-3,
    // SW-6), so while any are left they are requested whatever dash.js has cached (POL-7).
    describe('Dodge: an init segment dash.js holds in its cache', function () {
        const REPRESENTATION = { id: 'video_1000k', range: null };
        const MEDIA_INFO = { type: 'video', isText: false, isFragmented: true };
        let spContext, streamProcessor, dashHandler, bufferController, scheduleController, fragmentModel;

        function replace(name, instance) {
            FactoryMaker.extend(name, function () {
                return instance;
            }, false, spContext);
        }

        beforeEach(async function () {
            spContext = {};
            Debug(spContext).getInstance();
            dashHandler = {
                initialize: () => {},
                reset: () => {},
                updateDefendedStreamInfo: () => {},
                getIsDefended: sinon.stub().returns(true),
                getRemainingInitCycles: sinon.stub().returns(2),
                getInitRequest: sinon.stub().returns({ url: 'init.mp4', range: '0-99' })
            };
            replace('DashHandler', dashHandler);
            replace('SegmentsController', {});
            replace('RepresentationController', {
                getCurrentRepresentation: () => REPRESENTATION,
                getCurrentCompositeRepresentation: () => REPRESENTATION,
                updateData: () => Promise.resolve(),
                reset: () => {}
            });
            bufferController = {
                initialize: () => {},
                getIsBufferingCompleted: () => true,
                appendInitSegmentFromCache: sinon.stub().returns(true),
                reset: () => {}
            };
            replace('BufferController', bufferController);
            scheduleController = {
                initialize: () => {},
                startScheduleTimer: sinon.spy(),
                setLastInitializedRepresentationId: sinon.spy(),
                setInitSegmentRequired: sinon.spy(),
                clearScheduleTimer: () => {},
                reset: () => {}
            };
            replace('ScheduleController', scheduleController);
            fragmentModel = { executeRequest: sinon.spy(), abortRequests: () => {}, reset: () => {} };
            streamProcessor = StreamProcessor(spContext).create({
                streamInfo: { id: 'streamId', manifestInfo: { isDynamic: false } },
                type: 'video',
                adapter: { areMediaInfosEqual: () => false },
                abrController: {
                    registerStreamType: () => {},
                    unRegisterStreamType: () => {},
                    handleNewMediaInfo: () => {},
                    getInitialBitrateFor: () => 1000,
                    getOptimalRepresentationForBitrate: () => REPRESENTATION,
                    getPossibleVoRepresentations: () => [REPRESENTATION]
                },
                fragmentModel,
                mediaPlayerModel: { getScheduleTimeout: () => 500 },
                playbackController: { getIsManifestUpdateInProgress: () => false },
                settings: Settings(spContext).getInstance()
            });
            streamProcessor.initialize({}, true, true);
            await streamProcessor.selectMediaInfo({ newMediaInfo: MEDIA_INFO });
        });

        afterEach(function () {
            streamProcessor.reset();
        });

        function initNeeded() {
            EventBus(spContext).getInstance().trigger(Events.INIT_FRAGMENT_NEEDED,
                { representationId: REPRESENTATION.id, sender: {} },
                { streamId: 'streamId', mediaType: 'video' });
        }

        it('a defended stream with init cycles left requests them, whatever dash.js has cached', function () {
            initNeeded();

            expect(bufferController.appendInitSegmentFromCache.called).to.be.false; // jshint ignore:line
            expect(fragmentModel.executeRequest.calledOnceWith(dashHandler.getInitRequest.returnValues[0]))
                .to.be.true; // jshint ignore:line
        });

        // A defended stream's append does not re-arm the schedule timer (PACE-13), and a cached init segment
        // has no response to re-arm it, so it is armed here.
        it('a defended stream with none left appends the cached init segment and arms the schedule timer', function () {
            dashHandler.getRemainingInitCycles.returns(0);
            initNeeded();

            expect(bufferController.appendInitSegmentFromCache.calledOnceWith(REPRESENTATION.id)).to.be.true; // jshint ignore:line
            expect(fragmentModel.executeRequest.called).to.be.false; // jshint ignore:line
            expect(scheduleController.setLastInitializedRepresentationId.calledOnceWith(REPRESENTATION.id))
                .to.be.true; // jshint ignore:line
            expect(scheduleController.startScheduleTimer.calledOnceWith(0)).to.be.true; // jshint ignore:line
        });

        it('a stream no defense covers appends the cached init segment and leaves the timer to its append', function () {
            dashHandler.getIsDefended.returns(false);
            dashHandler.getRemainingInitCycles.returns(-1);
            initNeeded();

            expect(bufferController.appendInitSegmentFromCache.calledOnceWith(REPRESENTATION.id)).to.be.true; // jshint ignore:line
            expect(fragmentModel.executeRequest.called).to.be.false; // jshint ignore:line
            expect(scheduleController.startScheduleTimer.called).to.be.false; // jshint ignore:line
        });
    });

});
