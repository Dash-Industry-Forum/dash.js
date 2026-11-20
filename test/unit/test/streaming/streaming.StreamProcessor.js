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

});
