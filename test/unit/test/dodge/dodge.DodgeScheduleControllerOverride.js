import DodgeScheduleControllerOverride from '../../../../src/dodge/overrides/DodgeScheduleControllerOverride.js';
import ScheduleController from '../../../../src/streaming/controllers/ScheduleController.js';
import Debug from '../../../../src/core/Debug.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Settings from '../../../../src/core/Settings.js';
import { createDodgeContext, releaseDodgeContexts } from '../../helpers/DodgeContexts.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';
import TextControllerMock from '../../mocks/TextControllerMock.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';

import sinon from 'sinon';
import { expect } from 'chai';

// ****************************************************************************
// TESTS
// ****************************************************************************

describe('DodgeScheduleControllerOverride', function () {

    afterEach(function () {
        releaseDodgeContexts();
    });

    function makeOverride({ parentResult, isTrailing, hasDashHandler = true, isDefended = false, scheduleWaitBase = 100, scheduleWaitRandom = 50, isStalled = null, mediaSourceState = 'open', attached = true, responseTimeInMs = null, type = 'text', video = null }) {
        const parentShouldClearStub = sinon.stub().returns(parentResult);
        const parentStartScheduleTimerStub = sinon.stub();
        const getIsTrailingStub = sinon.stub().returns(isTrailing);
        const getIsDefendedStub = sinon.stub().returns(isDefended);

        const parent = {
            _shouldClearScheduleTimer: parentShouldClearStub,
            startScheduleTimer: parentStartScheduleTimerStub,
        };
        const dashHandler = hasDashHandler
            ? { getIsTrailing: getIsTrailingStub, getIsDefended: getIsDefendedStub }
            : undefined;
        const settings = {
            get: () => ({ dodge: { scheduleWaitBase, scheduleWaitRandom } })
        };

        // Fresh context per call so the Debug singleton (and therefore the
        // logger the factory creates) is isolated. Stub getLogger on that
        // singleton to return a spy we can assert against.
        const context = createDodgeContext();
        const loggerSpy = {
            fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
        };
        sinon.stub(Debug(context).getInstance(), 'getLogger').returns(loggerSpy);

        // The override reads the stall through the DodgeHandler the player
        // registered on the context, the same way the GapController override
        // reaches it. A null one stands for the module not being registered.
        const isStalledStub = sinon.stub().returns(!!isStalled);
        const clearResponseTimeStub = sinon.stub();
        if (isStalled !== null || responseTimeInMs !== null) {
            context._dodgeHandler = { isStalled: isStalledStub };
        }
        // When the last response of the stream's media type arrived, as DodgeHandler records it.
        if (responseTimeInMs !== null) {
            context._dodgeHandler.getResponseTimeInMs = sinon.stub().returns(responseTimeInMs);
            context._dodgeHandler.clearResponseTime = clearResponseTimeStub;
        }

        // The buffer controller's sink holds a SourceBuffer, which its MediaSource lists while the buffer is
        // attached; `attached: false` stands for one removed during a teardown, whose `buffered` would throw.
        const updateBufferLevelStub = sinon.stub();
        const sourceBuffer = {};
        const mediaSource = { readyState: mediaSourceState, sourceBuffers: attached ? [{}, sourceBuffer] : [{}] };
        const bufferController = {
            updateBufferLevel: updateBufferLevelStub,
            getMediaSource: () => mediaSource,
            getBuffer: () => ({ getBuffer: () => sourceBuffer })
        };

        // The video stream's buffer controller, which DodgeHandler finds among the active stream processors.
        const videoUpdateBufferLevelStub = sinon.stub();
        if (video) {
            const videoSourceBuffer = {};
            const videoMediaSource = {
                readyState: video.mediaSourceState || 'open', sourceBuffers: [videoSourceBuffer]
            };
            context._dodgeHandler = Object.assign(context._dodgeHandler || {}, {
                getBufferController: (mediaType) => mediaType !== 'video' ? null : {
                    updateBufferLevel: videoUpdateBufferLevelStub,
                    getMediaSource: () => videoMediaSource,
                    getBuffer: () => ({ getBuffer: () => videoSourceBuffer })
                }
            });
        }

        const override = DodgeScheduleControllerOverride.call(
            { context, parent, factory: {} },
            { dashHandler, settings, bufferController, streamInfo: { id: 'stream-1' }, type }
        );

        return {
            override, parentShouldClearStub, parentStartScheduleTimerStub, getIsTrailingStub, getIsDefendedStub,
            isStalledStub, updateBufferLevelStub, loggerSpy, clearResponseTimeStub, context, videoUpdateBufferLevelStub
        };
    }

    describe('_shouldClearScheduleTimer', function () {

        it('parent returns false (keep timer), not trailing: returns false', function () {
            const { override } = makeOverride({ parentResult: false, isTrailing: false });
            expect(override._shouldClearScheduleTimer()).to.be.false; // jshint ignore:line
        });

        it('parent returns false (keep timer), during trailing: still returns false', function () {
            const { override } = makeOverride({ parentResult: false, isTrailing: true });
            expect(override._shouldClearScheduleTimer()).to.be.false; // jshint ignore:line
        });

        it('parent returns true (clear timer), not trailing: returns true (clears normally)', function () {
            const { override } = makeOverride({ parentResult: true, isTrailing: false, isStalled: false });
            expect(override._shouldClearScheduleTimer()).to.be.true; // jshint ignore:line
        });

        it('parent returns true (clear timer), during trailing: returns false (keeps timer for padding downloads)', function () {
            // During trailing, the schedule timer must continue running so that padding
            // cycles are requested even though normal playback appears to have ended.
            const { override } = makeOverride({ parentResult: true, isTrailing: true });
            expect(override._shouldClearScheduleTimer()).to.be.false; // jshint ignore:line
        });

        it('dashHandler absent: falls back to parent result without crashing', function () {
            const { override } = makeOverride({ parentResult: true, isTrailing: false, hasDashHandler: false });
            expect(override._shouldClearScheduleTimer()).to.be.true; // jshint ignore:line
        });

        // A stream that gave up on a download must not be scheduled again. The
        // stall reaches here rather than being enforced where it is detected,
        // because StreamProcessor restarts the timer for text on every fragment
        // completion, before it reads anything DodgeHandler can null.
        it('a stalled stream clears the timer even when the parent would keep it', function () {
            const { override, isStalledStub } =
                makeOverride({ parentResult: false, isTrailing: false, isStalled: true });
            expect(override._shouldClearScheduleTimer()).to.be.true; // jshint ignore:line
            expect(isStalledStub.calledWith('stream-1', 'text')).to.be.true; // jshint ignore:line
        });

        it('a stalled stream clears the timer even during trailing', function () {
            const { override } = makeOverride({ parentResult: true, isTrailing: true, isStalled: true });
            expect(override._shouldClearScheduleTimer()).to.be.true; // jshint ignore:line
        });

        it('an unstalled stream is unaffected, trailing still keeps the timer', function () {
            const { override } = makeOverride({ parentResult: true, isTrailing: true, isStalled: false });
            expect(override._shouldClearScheduleTimer()).to.be.false; // jshint ignore:line
        });

        it('no DodgeHandler on the context: falls back to parent result without crashing', function () {
            const { override } = makeOverride({ parentResult: true, isTrailing: false });
            expect(override._shouldClearScheduleTimer()).to.be.true; // jshint ignore:line
        });
    });

    // The wait runs from the response, not from when its segments finish appending, which takes each member of a
    // set its own time.
    describe('the wait after a response', function () {
        let clock;

        beforeEach(function () {
            clock = sinon.useFakeTimers({ now: 100000, toFake: ['Date'] });
        });

        afterEach(function () {
            clock.restore();
        });

        function delayAfter(msSinceResponse, value = 0) {
            const made = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true, scheduleWaitBase: 100, scheduleWaitRandom: 0,
                responseTimeInMs: msSinceResponse === null ? NaN : Date.now() - msSinceResponse
            });
            made.override.startScheduleTimer(value);
            return made.parentStartScheduleTimerStub.firstCall.args[0];
        }

        it('a restart as the response arrives waits the whole draw', function () {
            expect(delayAfter(0)).to.equal(100);
        });

        it('a restart after an append waits what is left of the draw', function () {
            expect(delayAfter(30)).to.equal(70);
        });

        it('a restart as long after the response as the draw goes at once', function () {
            expect(delayAfter(150)).to.equal(0);
        });

        it('a restart with no response pending waits the whole draw', function () {
            expect(delayAfter(null)).to.equal(100);
        });

        it('a longer delay asked for still wins', function () {
            expect(delayAfter(30, 500)).to.equal(500);
        });

        // Every restart after one response aims at the same moment, the response's time plus one draw, so the
        // last restart to arrive, the one after an append included, does not move the tick.
        it('restarts after one response aim at one moment: the wait is drawn once', function () {
            const random = sinon.stub(Math, 'random');
            random.onFirstCall().returns(0);
            random.onSecondCall().returns(1);
            try {
                const { override, parentStartScheduleTimerStub } = makeOverride({
                    parentResult: false, isTrailing: false, isDefended: true, scheduleWaitBase: 100,
                    scheduleWaitRandom: 50, responseTimeInMs: Date.now()
                });
                override.startScheduleTimer(0);
                clock.tick(30);
                override.startScheduleTimer(0);

                expect(parentStartScheduleTimerStub.args.map((a) => a[0])).to.deep.equal([100, 70]);
            } finally {
                random.restore();
            }
        });

        it('a tick ends the draw: the next response draws its own', function () {
            const random = sinon.stub(Math, 'random');
            random.onFirstCall().returns(0);
            random.onSecondCall().returns(1);
            try {
                const { override, parentStartScheduleTimerStub, context } = makeOverride({
                    parentResult: false, isTrailing: false, isDefended: true, scheduleWaitBase: 100,
                    scheduleWaitRandom: 50, responseTimeInMs: Date.now()
                });
                override.startScheduleTimer(0);
                override._shouldClearScheduleTimer();
                clock.tick(10);
                context._dodgeHandler.getResponseTimeInMs.returns(Date.now());
                override.startScheduleTimer(0);

                expect(parentStartScheduleTimerStub.args.map((a) => a[0])).to.deep.equal([100, 150]);
            } finally {
                random.restore();
            }
        });

        it('a tick ends the wait after the response, for its own stream and type', function () {
            const { override, clearResponseTimeStub } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true, responseTimeInMs: Date.now()
            });
            override._shouldClearScheduleTimer();
            expect(clearResponseTimeStub.calledOnceWith('stream-1', 'text')).to.be.true; // jshint ignore:line
        });
    });

    describe('startScheduleTimer', function () {

        it('not defended: passes value through to parent unchanged', function () {
            const { override, parentStartScheduleTimerStub } =
                makeOverride({ parentResult: false, isTrailing: false, isDefended: false });
            override.startScheduleTimer(0);
            expect(parentStartScheduleTimerStub.calledOnce).to.be.true; // jshint ignore:line
            expect(parentStartScheduleTimerStub.firstCall.args[0]).to.equal(0);
        });

        it('defended with value = 0: enforces minimum random delay', function () {
            const { override, parentStartScheduleTimerStub } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true,
                scheduleWaitBase: 100, scheduleWaitRandom: 50
            });
            override.startScheduleTimer(0);
            expect(parentStartScheduleTimerStub.calledOnce).to.be.true; // jshint ignore:line
            const delay = parentStartScheduleTimerStub.firstCall.args[0];
            expect(delay).to.be.at.least(100);
            expect(delay).to.be.at.most(150);
        });

        it('defended with value larger than max delay: keeps the larger value', function () {
            const { override, parentStartScheduleTimerStub } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true,
                scheduleWaitBase: 100, scheduleWaitRandom: 50
            });
            override.startScheduleTimer(500);
            expect(parentStartScheduleTimerStub.calledOnce).to.be.true; // jshint ignore:line
            expect(parentStartScheduleTimerStub.firstCall.args[0]).to.equal(500);
        });

        // A value inside the range is a floor, not a replacement for the draw:
        // the timer waits for the larger of the two.
        it('defended with value between base and max: keeps the value when the draw is smaller', function () {
            const { override, parentStartScheduleTimerStub } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true,
                scheduleWaitBase: 100, scheduleWaitRandom: 50
            });
            const randomStub = sinon.stub(Math, 'random').returns(0);
            try {
                override.startScheduleTimer(120);
            } finally {
                randomStub.restore();
            }
            expect(parentStartScheduleTimerStub.calledOnce).to.be.true; // jshint ignore:line
            expect(parentStartScheduleTimerStub.firstCall.args[0]).to.equal(120);
        });

        it('defended with value between base and max: takes the draw when it is larger', function () {
            const { override, parentStartScheduleTimerStub } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true,
                scheduleWaitBase: 100, scheduleWaitRandom: 50
            });
            const randomStub = sinon.stub(Math, 'random').returns(1);
            try {
                override.startScheduleTimer(120);
            } finally {
                randomStub.restore();
            }
            expect(parentStartScheduleTimerStub.firstCall.args[0]).to.equal(150);
        });

        it('defended with scheduleWaitRandom = 0: delay is exactly scheduleWaitBase', function () {
            const { override, parentStartScheduleTimerStub } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true,
                scheduleWaitBase: 100, scheduleWaitRandom: 0
            });
            override.startScheduleTimer(0);
            expect(parentStartScheduleTimerStub.firstCall.args[0]).to.equal(100);
        });

        it('defended with scheduleWaitRandom < 0: clamps to scheduleWaitBase and warns exactly once', function () {
            const { override, parentStartScheduleTimerStub, loggerSpy } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true,
                scheduleWaitBase: 100, scheduleWaitRandom: -50
            });
            for (let i = 0; i < 20; i++) {
                override.startScheduleTimer(0);
            }
            // Every call must land exactly at the base (no downward jitter).
            for (const call of parentStartScheduleTimerStub.getCalls()) {
                expect(call.args[0]).to.equal(100);
            }
            // Warn once: flag is scoped to this factory instance, so exactly one
            // warning regardless of how many times _getScheduleWait is invoked.
            const negativeWarnings = loggerSpy.warn.getCalls().filter(
                c => c.args[0] && c.args[0].indexOf('scheduleWaitRandom is not a non-negative number') !== -1
            );
            expect(negativeWarnings.length).to.equal(1);
        });

        it('defended with scheduleWaitBase < 0: clamps to 0 and warns exactly once', function () {
            const { override, parentStartScheduleTimerStub, loggerSpy } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true,
                scheduleWaitBase: -100, scheduleWaitRandom: 0
            });
            for (let i = 0; i < 20; i++) {
                override.startScheduleTimer(0);
            }
            // With base clamped to 0 and random = 0, every delay is exactly 0.
            for (const call of parentStartScheduleTimerStub.getCalls()) {
                expect(call.args[0]).to.equal(0);
            }
            const negativeWarnings = loggerSpy.warn.getCalls().filter(
                c => c.args[0] && c.args[0].indexOf('scheduleWaitBase is not a non-negative number') !== -1
            );
            expect(negativeWarnings.length).to.equal(1);
        });

        it('defended with a non-numeric scheduleWaitBase: treats as 0 and warns exactly once', function () {
            const { override, parentStartScheduleTimerStub, loggerSpy } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true,
                scheduleWaitBase: 'abc', scheduleWaitRandom: 0
            });
            for (let i = 0; i < 20; i++) {
                override.startScheduleTimer(0);
            }
            // Without validation the delay is NaN, and setTimeout runs NaN
            // immediately, so the random walk collapses.
            for (const call of parentStartScheduleTimerStub.getCalls()) {
                expect(call.args[0]).to.equal(0);
            }
            const warnings = loggerSpy.warn.getCalls().filter(
                c => c.args[0] && c.args[0].indexOf('scheduleWaitBase is not a non-negative number') !== -1
            );
            expect(warnings.length).to.equal(1);
        });

        it('defended with a non-numeric scheduleWaitRandom: clamps to scheduleWaitBase', function () {
            const { override, parentStartScheduleTimerStub } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true,
                scheduleWaitBase: 100, scheduleWaitRandom: 'abc'
            });
            for (let i = 0; i < 20; i++) {
                override.startScheduleTimer(0);
            }
            for (const call of parentStartScheduleTimerStub.getCalls()) {
                expect(call.args[0]).to.equal(100);
            }
        });

        it('defended with undefined value: treats as 0 and enforces minimum delay', function () {
            const { override, parentStartScheduleTimerStub } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true,
                scheduleWaitBase: 100, scheduleWaitRandom: 0
            });
            override.startScheduleTimer(undefined);
            expect(parentStartScheduleTimerStub.firstCall.args[0]).to.equal(100);
        });

        it('dashHandler absent: passes value through to parent unchanged', function () {
            const { override, parentStartScheduleTimerStub } = makeOverride({
                parentResult: false, isTrailing: false, hasDashHandler: false
            });
            override.startScheduleTimer(0);
            expect(parentStartScheduleTimerStub.firstCall.args[0]).to.equal(0);
        });
    });

    describe('refreshing the buffer level on every tick of a defended stream', function () {

        // The mock buffer only reaches the scheduler through
        // BUFFER_LEVEL_UPDATED, which BufferController fires from
        // _updateBufferLevel(). Outside the trailing phase the element's
        // timeupdate refreshes it too, but up to a quarter second late, so a
        // tick refreshed only while trailing starts its burst sooner than one
        // during playback, and the end of a member's real content shows.
        it('refreshes the buffer level during the trailing phase', function () {
            const { override, updateBufferLevelStub } =
                makeOverride({ parentResult: true, isTrailing: true, isDefended: true });
            expect(override._shouldClearScheduleTimer()).to.be.false; // jshint ignore:line
            expect(updateBufferLevelStub.calledOnce).to.be.true; // jshint ignore:line
        });

        it('refreshes on every tick of the phase, not only the first', function () {
            const { override, updateBufferLevelStub } =
                makeOverride({ parentResult: true, isTrailing: true, isDefended: true });
            override._shouldClearScheduleTimer();
            override._shouldClearScheduleTimer();
            override._shouldClearScheduleTimer();
            expect(updateBufferLevelStub.callCount).to.equal(3);
        });

        it('refreshes the buffer level during ordinary defended playback', function () {
            const { override, updateBufferLevelStub } =
                makeOverride({ parentResult: false, isTrailing: false, isDefended: true });
            override._shouldClearScheduleTimer();
            expect(updateBufferLevelStub.calledOnce).to.be.true; // jshint ignore:line
        });

        it('refreshes the level before the parent decides', function () {
            const { override, updateBufferLevelStub, parentShouldClearStub } =
                makeOverride({ parentResult: false, isTrailing: false, isDefended: true });
            override._shouldClearScheduleTimer();
            expect(updateBufferLevelStub.calledBefore(parentShouldClearStub)).to.be.true; // jshint ignore:line
        });

        it('does not read a SourceBuffer its MediaSource no longer holds', function () {
            const { override, updateBufferLevelStub } =
                makeOverride({ parentResult: false, isTrailing: false, isDefended: true, attached: false });
            override._shouldClearScheduleTimer();
            expect(updateBufferLevelStub.called).to.be.false; // jshint ignore:line
        });

        it('does not read the buffer of a closed MediaSource', function () {
            const { override, updateBufferLevelStub } = makeOverride({ parentResult: true, isTrailing: true, isDefended: true, mediaSourceState: 'closed' });
            override._shouldClearScheduleTimer();
            expect(updateBufferLevelStub.called).to.be.false; // jshint ignore:line
        });

        it('reads the buffer of an ended MediaSource, whose SourceBuffers stay attached', function () {
            const { override, updateBufferLevelStub } = makeOverride({ parentResult: true, isTrailing: true, isDefended: true, mediaSourceState: 'ended' });
            override._shouldClearScheduleTimer();
            expect(updateBufferLevelStub.calledOnce).to.be.true; // jshint ignore:line
        });

        it('leaves the buffer level alone when no defense is active', function () {
            const { override, updateBufferLevelStub } =
                makeOverride({ parentResult: false, isTrailing: false, isDefended: false });
            override._shouldClearScheduleTimer();
            expect(updateBufferLevelStub.called).to.be.false; // jshint ignore:line
        });

        // The audio scheduler's target is the video level plus a second, read from the level the video stream last
        // reported, at moments of its own: its appends, the element's timeupdate.
        it('an audio tick refreshes the video level its target is read from, before the parent decides', function () {
            const { override, parentShouldClearStub, videoUpdateBufferLevelStub } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true, type: 'audio', video: {}
            });
            override._shouldClearScheduleTimer();
            expect(videoUpdateBufferLevelStub.calledOnce).to.be.true; // jshint ignore:line
            expect(videoUpdateBufferLevelStub.calledBefore(parentShouldClearStub)).to.be.true; // jshint ignore:line
        });

        it('a video tick refreshes its own level alone', function () {
            const { override, updateBufferLevelStub, videoUpdateBufferLevelStub } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true, type: 'video', video: {}
            });
            override._shouldClearScheduleTimer();
            expect(updateBufferLevelStub.calledOnce).to.be.true; // jshint ignore:line
            expect(videoUpdateBufferLevelStub.called).to.be.false; // jshint ignore:line
        });

        it('an audio tick leaves a video buffer it cannot read alone', function () {
            const { override, videoUpdateBufferLevelStub } = makeOverride({
                parentResult: false, isTrailing: false, isDefended: true, type: 'audio', video: { mediaSourceState: 'closed' }
            });
            override._shouldClearScheduleTimer();
            expect(videoUpdateBufferLevelStub.called).to.be.false; // jshint ignore:line
        });

        it('does not refresh a stalled stream, which is finished', function () {
            const { override, updateBufferLevelStub } =
                makeOverride({ parentResult: true, isTrailing: true, isDefended: true, isStalled: true });
            expect(override._shouldClearScheduleTimer()).to.be.true; // jshint ignore:line
            expect(updateBufferLevelStub.called).to.be.false; // jshint ignore:line
        });
    });

    // What each path costs in wall time, measured at the event that asks for the
    // next segment, with the override merged into dash.js's ScheduleController as
    // registerExtensions() merges it. The tests above check what the override
    // hands its parent; these check what the request waits for.
    describe('merged into the real ScheduleController', function () {
        const REPRESENTATION = { id: 'video_1000k', segmentDuration: 2, mediaInfo: { streamInfo: {} } };
        let ctx, timers, randomStub, scheduleController, settings, bufferLevel, isDefended, needed, listener;
        const onNeeded = () => needed.push(Date.now());

        function create() {
            ctx = createDodgeContext();
            FactoryMaker.extend('ScheduleController', DodgeScheduleControllerOverride, true, ctx);
            settings = Settings(ctx).getInstance();
            settings.update({ dodge: { scheduleWaitBase: 100, scheduleWaitRandom: 50 } });

            const mediaPlayerModel = new MediaPlayerModelMock();
            mediaPlayerModel.getScheduleTimeout = () => settings.get().streaming.scheduling.defaultTimeout;
            mediaPlayerModel.getBufferTimeDefaultUnadjusted = () => 12;
            const dashMetrics = new DashMetricsMock();
            dashMetrics.getCurrentBufferLevel = () => bufferLevel;
            const sourceBuffer = {};
            const bufferController = {
                getIsBufferingCompleted: () => false,
                updateBufferLevel: sinon.stub(),
                getMediaSource: () => ({ readyState: 'open', sourceBuffers: [sourceBuffer] }),
                getBuffer: () => ({ getBuffer: () => sourceBuffer })
            };

            scheduleController = ScheduleController(ctx).create({
                streamInfo: { id: 'stream_0' },
                type: 'video',
                dashHandler: {
                    getRemainingInitCycles: () => 0,
                    restartInitCycles: () => 0,
                    getIsDefended: () => isDefended,
                    getIsTrailing: () => false
                },
                dashMetrics,
                mediaPlayerModel,
                textController: new TextControllerMock(),
                playbackController: new PlaybackControllerMock(),
                representationController: { getCurrentRepresentation: () => REPRESENTATION },
                abrController: {
                    handlePendingManualQualitySwitch: () => false,
                    checkPlaybackQuality: () => false,
                    isPlayingAtTopQuality: () => false
                },
                bufferController,
                fragmentModel: { getRequests: () => [] },
                settings
            });
            scheduleController.initialize(true);
            // Steady state: the init segment is in, so the media path decides on the level.
            scheduleController.setLastInitializedRepresentationId(REPRESENTATION.id);

            listener = {};
            EventBus(ctx).getInstance().on(Events.MEDIA_FRAGMENT_NEEDED, onNeeded, listener);
        }

        beforeEach(function () {
            timers = sinon.useFakeTimers();
            // Every draw lands 20 ms into the 50 ms range.
            randomStub = sinon.stub(Math, 'random').returns(0.4);
            bufferLevel = 0;
            isDefended = true;
            needed = [];
            create();
        });

        afterEach(function () {
            EventBus(ctx).getInstance().off(Events.MEDIA_FRAGMENT_NEEDED, onNeeded, listener);
            scheduleController.reset();
            randomStub.restore();
            timers.restore();
            releaseDodgeContexts();
        });

        // Responses (through DodgeHandler) and StreamProcessor's restarts, a defended
        // stream's appends excepted, all restart the timer with startScheduleTimer(0).
        it('a restart from outside waits the drawn delay before the next segment is asked for', function () {
            scheduleController.startScheduleTimer(0);
            timers.tick(119);
            expect(needed).to.deep.equal([]);
            timers.tick(1);
            expect(needed).to.deep.equal([120]);
        });

        it('every restart from outside draws its own delay', function () {
            randomStub.returns(1);
            scheduleController.startScheduleTimer(0);
            timers.tick(150);
            randomStub.returns(0);
            scheduleController.startScheduleTimer(0);
            timers.tick(100);
            expect(needed).to.deep.equal([150, 250]);
        });

        it('an undefended stream asks at once', function () {
            isDefended = false;
            scheduleController.startScheduleTimer(0);
            timers.tick(0);
            expect(needed).to.deep.equal([0]);
        });

        // Open (PACE-2): ScheduleController restarts its own timer through a closure
        // when a tick finds the buffer full, so the poll never reaches the override and
        // waits scheduleTimeout exactly. That is the same in every member and longer
        // than any drawn wait under the default settings. Pinned as it is, so a
        // change would be visible here.
        it('a tick that finds the buffer full polls again after scheduleTimeout, without a drawn delay', function () {
            bufferLevel = 30;
            scheduleController.startScheduleTimer(0);
            timers.tick(120);
            expect(needed).to.deep.equal([]);
            bufferLevel = 0;
            timers.tick(499);
            expect(needed).to.deep.equal([]);
            timers.tick(1);
            expect(needed).to.deep.equal([620]);
        });

        it('the poll keeps its period while the buffer stays full', function () {
            bufferLevel = 30;
            scheduleController.startScheduleTimer(0);
            timers.tick(120 + 3 * 500);
            bufferLevel = 0;
            timers.tick(500);
            expect(needed).to.deep.equal([120 + 4 * 500]);
        });

        // Also the closure path, and only when scheduleWhilePaused is off (it is on
        // by default): playback starting asks at once, in every member alike.
        it('PLAYBACK_STARTED with scheduleWhilePaused off asks at once, without a drawn delay', function () {
            settings.update({ streaming: { scheduling: { scheduleWhilePaused: false } } });
            EventBus(ctx).getInstance().trigger(MediaPlayerEvents.PLAYBACK_STARTED, { startTime: 0 });
            timers.tick(0);
            expect(needed).to.deep.equal([0]);
        });

        it('PLAYBACK_STARTED with scheduleWhilePaused on, the default, schedules nothing', function () {
            EventBus(ctx).getInstance().trigger(MediaPlayerEvents.PLAYBACK_STARTED, { startTime: 0 });
            timers.tick(1000);
            expect(needed).to.deep.equal([]);
        });
    });

});
