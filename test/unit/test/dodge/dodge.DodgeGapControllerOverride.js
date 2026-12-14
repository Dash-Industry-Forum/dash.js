import DodgeGapControllerOverride from '../../../../src/dodge/overrides/DodgeGapControllerOverride.js';
import GapController from '../../../../src/streaming/controllers/GapController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Settings from '../../../../src/core/Settings.js';
import { createDodgeContext, releaseDodgeContexts } from '../../helpers/DodgeContexts.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import StreamControllerMock from '../../mocks/StreamControllerMock.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';

import sinon from 'sinon';
import { expect } from 'chai';

// ************************************************************************
// TESTS
// ************************************************************************

describe('DodgeGapControllerOverride', function () {

    // A DodgeHandler with every method the override reads, answering as for playback no defense covers, and the
    // answers a test gives.
    function dodgeHandlerWith(answers) {
        return Object.assign({
            isDodgeActive: () => false,
            isPlaybackAtPlanEnd: () => false,
            holdsGapJump: () => false,
            holdsPlaybackEnd: () => false,
            isSeekingBeforeHole: () => false
        }, answers);
    }

    function makeOverride(isTrailing, hasDodgeHandler = true) {
        const holdsPlaybackEndStub = sinon.stub().returns(isTrailing);
        const dodgeHandler = hasDodgeHandler ? dodgeHandlerWith({ holdsPlaybackEnd: holdsPlaybackEndStub,
            isPlaybackAtPlanEnd: () => false }) : undefined;

        const override = DodgeGapControllerOverride.call(
            { context: { _dodgeHandler: dodgeHandler }, parent: {}, factory: {} }
        );

        return override;
    }

    describe('_shouldJumpGap', function () {

        it('not trailing: returns true (gap jump proceeds normally)', function () {
            const override = makeOverride(false);
            expect(override._shouldJumpGap({ isToNextRange: true })).to.be.true; // jshint ignore:line
            expect(override._shouldJumpGap({ isToNextRange: false })).to.be.true; // jshint ignore:line
        });

        it('during trailing: a hole inside the buffered content is still jumped', function () {
            // A shorter member trails while up to a buffer target of real content
            // is left to play, and a hole in it left unjumped freezes the picture.
            const override = makeOverride(true);
            expect(override._shouldJumpGap({ isToNextRange: true })).to.be.true; // jshint ignore:line
        });

        it('during trailing: the jump to stream end and the stall fix are suppressed (no spurious seek)', function () {
            const override = makeOverride(true);
            expect(override._shouldJumpGap({ isToNextRange: false })).to.be.false; // jshint ignore:line
        });

        // END-12: a stream's end waits for the end of the plan, with the media source not yet ended, and a seek to the
        // stream's end would clear the buffer there, for a member with no trailing padding too.
        it('while a stream\'s end waits for the end of the plan: the jump to stream end and the stall fix are suppressed', function () {
            const override = DodgeGapControllerOverride.call({ context: { _dodgeHandler: dodgeHandlerWith({
                isDodgeTrailing: () => false, holdsPlaybackEnd: () => true }) }, parent: {}, factory: {} });
            expect(override._shouldJumpGap({ isToNextRange: false })).to.be.false; // jshint ignore:line
            expect(override._shouldJumpGap({ isToNextRange: true })).to.be.true; // jshint ignore:line
        });

        // END-10, END-12: a defended stream's end is the plan's, so dash.js's jump to the stream's end, which
        // PlaybackController announces as a seek of the viewer's, and its stall fix are never made in defended playback.
        it('in defended playback: the jump to stream end and the stall fix are suppressed, whatever holds', function () {
            const override = DodgeGapControllerOverride.call({ context: { _dodgeHandler: dodgeHandlerWith({
                isDodgeActive: () => true, holdsPlaybackEnd: () => false, isPlaybackAtPlanEnd: () => false }) },
            parent: {}, factory: {} });
            expect(override._shouldJumpGap({ isToNextRange: false })).to.be.false; // jshint ignore:line
            expect(override._shouldJumpGap({ isToNextRange: true })).to.be.true; // jshint ignore:line
        });

        // END-12: once the element has been put at the end of its media at the end of the plan, there is nothing
        // left to play, and a jump that waited from before would seek it again and have it end a second time.
        it('once the element has been put at the end of the plan: no gap is jumped, a hole ahead included', function () {
            const override = DodgeGapControllerOverride.call({ context: { _dodgeHandler: dodgeHandlerWith({
                isPlaybackAtPlanEnd: () => true, holdsPlaybackEnd: () => true }) }, parent: {}, factory: {} });
            expect(override._shouldJumpGap({ isToNextRange: true })).to.be.false; // jshint ignore:line
            expect(override._shouldJumpGap({ isToNextRange: false })).to.be.false; // jshint ignore:line
        });

        // END-13: a jump to a period's end while that end waits for the playhead clock, or from before the active
        // period into it, is Dodge's (DodgeHandler.holdsGapJump), and the jump's target and origin go there.
        it('leaves a jump DodgeHandler holds to Dodge, whatever else holds', function () {
            const holdsGapJump = sinon.stub().returns(true);
            const override = DodgeGapControllerOverride.call({ context: { _dodgeHandler: dodgeHandlerWith({
                holdsGapJump, holdsPlaybackEnd: () => true }) }, parent: {}, factory: {} });
            const jump = { isToNextRange: true, toInSeconds: 24, fromInSeconds: 20 };
            expect(override._shouldJumpGap(jump)).to.be.false; // jshint ignore:line
            expect(holdsGapJump.calledOnceWith(jump)).to.be.true; // jshint ignore:line
            holdsGapJump.returns(false);
            expect(override._shouldJumpGap(jump)).to.be.true; // jshint ignore:line
        });

        it('dodgeHandler absent: returns true (no crash, gap jumping unaffected)', function () {
            const override = DodgeGapControllerOverride.call(
                { context: {}, parent: {}, factory: {} }
            );
            expect(override._shouldJumpGap({ isToNextRange: false })).to.be.true; // jshint ignore:line
        });
    });

    describe('_gapJumpWaitMs', function () {

        function makeWaitOverride(active, parentWait = 0) {
            const parent = { _gapJumpWaitMs: sinon.stub().returns(parentWait) };
            const dodgeHandler = dodgeHandlerWith({ isDodgeTrailing: () => false, isDodgeActive: () => active });
            const override = DodgeGapControllerOverride.call(
                { context: { _dodgeHandler: dodgeHandler }, parent, factory: {} }
            );
            return { override, parent };
        }

        it('defended static stream: waits the time to the gap end at the playback rate', function () {
            const { override } = makeWaitOverride(true);
            expect(override._gapJumpWaitMs({ timeUntilGapEnd: 0.25, isDynamic: false, playbackRate: 1 }))
                .to.be.closeTo(250, 1e-9);
            expect(override._gapJumpWaitMs({ timeUntilGapEnd: 0.25, isDynamic: false, playbackRate: 2 }))
                .to.be.closeTo(125, 1e-9);
        });

        it('defended dynamic stream: waits the same, not dash.js\'s value', function () {
            const { override, parent } = makeWaitOverride(true, 7);
            expect(override._gapJumpWaitMs({ timeUntilGapEnd: 0.25, isDynamic: true, playbackRate: 1 }))
                .to.be.closeTo(250, 1e-9);
            expect(parent._gapJumpWaitMs.called).to.be.false; // jshint ignore:line
        });

        it('no defended stream: dash.js\'s wait', function () {
            const { override, parent } = makeWaitOverride(false, 7);
            expect(override._gapJumpWaitMs({ timeUntilGapEnd: 0.25, isDynamic: false, playbackRate: 1 })).to.equal(7);
            expect(parent._gapJumpWaitMs.calledWith({ timeUntilGapEnd: 0.25, isDynamic: false, playbackRate: 1 }))
                .to.be.true;
        });
    });

    describe('_shouldSeekCrossedGap', function () {

        function makeCrossedOverride(dodgeHandler) {
            return DodgeGapControllerOverride.call({
                context: { _dodgeHandler: dodgeHandler && dodgeHandlerWith(dodgeHandler) },
                parent: {},
                factory: {}
            });
        }

        it('defended playback: a hole playback crossed between two checks is sought across', function () {
            expect(makeCrossedOverride({ isDodgeTrailing: () => false, isDodgeActive: () => true })
                ._shouldSeekCrossedGap()).to.be.true;
        });

        it('no defended stream, or no handler: dash.js leaves it', function () {
            expect(makeCrossedOverride({ isDodgeTrailing: () => false, isDodgeActive: () => false })
                ._shouldSeekCrossedGap()).to.be.false;
            expect(makeCrossedOverride(undefined)._shouldSeekCrossedGap()).to.be.false; // jshint ignore:line
        });
    });

    describe('_shouldIgnoreSeekingState', function () {

        function makeSeekingOverride(dodgeHandler, parentAnswer = false) {
            return DodgeGapControllerOverride.call({
                context: { _dodgeHandler: dodgeHandler && dodgeHandlerWith(dodgeHandler) },
                parent: { _shouldIgnoreSeekingState: () => parentAnswer },
                factory: {}
            });
        }

        it('defended playback: an element seeking right before a hole is looked at', function () {
            expect(makeSeekingOverride({ isDodgeActive: () => true, isSeekingBeforeHole: () => true })
                ._shouldIgnoreSeekingState()).to.be.true; // jshint ignore:line
            expect(makeSeekingOverride({ isDodgeActive: () => true, isSeekingBeforeHole: () => false })
                ._shouldIgnoreSeekingState()).to.be.false; // jshint ignore:line
        });

        it('keeps dash.js\'s answer, right before a period\'s end', function () {
            expect(makeSeekingOverride({ isDodgeActive: () => true, isSeekingBeforeHole: () => false }, true)
                ._shouldIgnoreSeekingState()).to.be.true; // jshint ignore:line
        });

        it('no defended stream, or no handler: dash.js\'s answer', function () {
            expect(makeSeekingOverride({ isDodgeActive: () => false, isSeekingBeforeHole: () => true })
                ._shouldIgnoreSeekingState()).to.be.false; // jshint ignore:line
            expect(makeSeekingOverride(undefined)._shouldIgnoreSeekingState()).to.be.false; // jshint ignore:line
        });
    });

    describe('a defended jump, through GapController', function () {
        let ctx, gapController, timers, playbackController, bounds;

        beforeEach(function () {
            timers = sinon.useFakeTimers();
            ctx = createDodgeContext();
            ctx._dodgeHandler = dodgeHandlerWith({ isDodgeActive: () => true, holdsPlaybackEnd: () => false });
            FactoryMaker.extend('GapController', DodgeGapControllerOverride, true, ctx);
            const settings = Settings(ctx).getInstance();
            settings.update({
                streaming: {
                    gaps: {
                        jumpGaps: true,
                        jumpLargeGaps: false,
                        smallGapLimit: 1.5,
                        threshold: 0.3,
                        seekOffset: 0,
                        checkInterval: 250
                    }
                }
            });
            const streamController = new StreamControllerMock();
            streamController.getActiveStream = sinon.stub().returns({ getStreamId: () => 'p0', getStartTime: () => 0, getDuration: () => 100 });
            streamController.getActiveStreamProcessors = sinon.stub().returns([{}]);
            streamController.getIsStreamSwitchInProgress = sinon.stub().returns(false);
            streamController.getHasMediaOrInitialisationError = sinon.stub().returns(false);
            playbackController = new PlaybackControllerMock();
            playbackController.isSeeking = sinon.stub().returns(false);
            playbackController.isPaused = sinon.stub().returns(false);
            playbackController.getIsDynamic = sinon.stub().returns(false);
            playbackController.getTimeToStreamEnd = sinon.stub().returns(90);
            playbackController.getTime = sinon.stub().returns(9.9);
            playbackController.seek = sinon.spy();
            // A hole of 0.1 s between two ranges, the playhead 0.1 s before it.
            bounds = [[0, 10], [10.1, 20]];
            const videoModel = new VideoModelMock();
            videoModel.getBufferRange = sinon.stub().callsFake(() => ({
                length: bounds.length,
                start: i => bounds[i][0],
                end: i => bounds[i][1]
            }));
            videoModel.getPlaybackRate = sinon.stub().returns(1);
            gapController = GapController(ctx).getInstance();
            gapController.setConfig({ settings, playbackController, streamController, videoModel });
            gapController.initialize();
            EventBus(ctx).getInstance().trigger(Events.INITIAL_STREAM_SWITCH);
        });

        afterEach(function () {
            gapController.reset();
            timers.restore();
            releaseDodgeContexts();
        });

        // A seek right before a hole, which Chrome may never complete: dash.js looks for a gap while the element seeks
        // only right before a period's end, and the element stood there until the end of the plan.
        it('seeks across a hole right after a seek\'s target while the element still seeks', function () {
            ctx._dodgeHandler.isSeekingBeforeHole = () => true;
            playbackController.isSeeking.returns(true);
            playbackController.getTime.returns(9.92);
            const bus = EventBus(ctx).getInstance();
            for (let i = 0; i < 20; i++) {
                bus.trigger(Events.WALLCLOCK_TIME_UPDATED, { isDynamic: false, time: new Date() });
            }
            timers.tick(181);
            expect(playbackController.seek.calledOnceWith(10.1, true, true)).to.be.true; // jshint ignore:line
        });

        it('leaves an element seeking elsewhere to the browser', function () {
            ctx._dodgeHandler.isSeekingBeforeHole = () => false;
            playbackController.isSeeking.returns(true);
            playbackController.getTime.returns(9.92);
            const bus = EventBus(ctx).getInstance();
            for (let i = 0; i < 20; i++) {
                bus.trigger(Events.WALLCLOCK_TIME_UPDATED, { isDynamic: false, time: new Date() });
            }
            timers.tick(1000);
            expect(playbackController.seek.called).to.be.false; // jshint ignore:line
        });

        it('waits the media time to the gap end, then seeks across it though playback has played into it', function () {
            timers.tick(251);
            playbackController.getTime.returns(10.05);
            timers.tick(150);
            expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            timers.tick(60);
            expect(playbackController.seek.calledOnceWith(10.1, true, true)).to.be.true; // jshint ignore:line
        });

        it('still seeks when the wait ends with the playhead on the gap end, a millisecond past it', function () {
            // dash.js does not seek to where the playhead already is, and the decoder
            // would then stay at the hole until the next one's seek.
            timers.tick(251);
            playbackController.getTime.returns(10.1);
            timers.tick(210);
            expect(playbackController.seek.calledOnce).to.be.true; // jshint ignore:line
            expect(playbackController.seek.firstCall.args[0]).to.be.closeTo(10.101, 1e-9);
            expect(playbackController.seek.firstCall.args.slice(1)).to.deep.equal([true, true]);
        });

        it('seeks across it from a playhead standing at the gap start', function () {
            timers.tick(461);
            expect(playbackController.seek.calledOnceWith(10.1, true, true)).to.be.true; // jshint ignore:line
        });

        // A playhead that stalls where the video runs out stands at the start of the hole
        // the next segment leaves, and once that segment is in, playback crosses a hole
        // shorter than the check interval before the next check finds it ahead. The decoder
        // restarts only at a seek, so any hole passed since the last one is sought across.
        it('seeks a millisecond past the playhead when playback crossed a hole between two checks', function () {
            bounds = [[0, 10]];
            playbackController.getTime.returns(9.99);
            timers.tick(251);
            bounds = [[0, 10], [10.1, 20]];
            playbackController.getTime.returns(10.2);
            timers.tick(250);
            expect(playbackController.seek.calledOnce).to.be.true; // jshint ignore:line
            expect(playbackController.seek.firstCall.args[0]).to.be.closeTo(10.201, 1e-9);
            expect(playbackController.seek.firstCall.args.slice(1)).to.deep.equal([true, true]);
        });

        it('seeks across a hole playback crossed while trailing', function () {
            ctx._dodgeHandler.holdsPlaybackEnd = () => true;
            bounds = [[0, 10]];
            playbackController.getTime.returns(9.99);
            timers.tick(251);
            bounds = [[0, 10], [10.1, 20]];
            playbackController.getTime.returns(10.2);
            timers.tick(250);
            expect(playbackController.seek.calledOnce).to.be.true; // jshint ignore:line
        });

        it('seeks across a hole whose far side arrived after playback had passed its start', function () {
            bounds = [[0, 10]];
            playbackController.getTime.returns(9.9);
            timers.tick(251);
            playbackController.getTime.returns(10.15);
            timers.tick(250);
            bounds = [[0, 10], [10.1, 20]];
            playbackController.getTime.returns(10.4);
            timers.tick(250);
            expect(playbackController.seek.calledOnce).to.be.true; // jshint ignore:line
            expect(playbackController.seek.firstCall.args[0]).to.be.closeTo(10.401, 1e-9);
        });

        it('a check skipped between the crossing and the next does not forget the hole', function () {
            bounds = [[0, 10]];
            playbackController.getTime.returns(9.99);
            timers.tick(251);
            bounds = [[0, 10], [10.1, 20]];
            playbackController.getTime.returns(10.2);
            playbackController.isPaused.returns(true);
            timers.tick(250);
            playbackController.isPaused.returns(false);
            timers.tick(250);
            expect(playbackController.seek.calledOnce).to.be.true; // jshint ignore:line
            expect(playbackController.seek.firstCall.args[0]).to.be.closeTo(10.201, 1e-9);
        });

        it('leaves a hole a seek crossed', function () {
            bounds = [[0, 10]];
            playbackController.getTime.returns(9.99);
            timers.tick(251);
            bounds = [[0, 10], [10.1, 20]];
            playbackController.getTime.returns(10.2);
            EventBus(ctx).getInstance().trigger(Events.PLAYBACK_SEEKING);
            timers.tick(250);
            expect(playbackController.seek.called).to.be.false; // jshint ignore:line
        });

        it('seeks once across the hole it jumped, not again once the playhead is past it', function () {
            timers.tick(251);
            playbackController.getTime.returns(10.05);
            timers.tick(210);
            playbackController.getTime.returns(10.3);
            timers.tick(250);
            expect(playbackController.seek.calledOnceWith(10.1, true, true)).to.be.true; // jshint ignore:line
        });

        it('leaves a range the playhead was already inside at the last check', function () {
            playbackController.getTime.returns(10.5);
            timers.tick(251);
            playbackController.getTime.returns(10.75);
            timers.tick(250);
            expect(playbackController.seek.called).to.be.false; // jshint ignore:line
        });
        
        it('no defended stream: jumps the gap at once, as dash.js does', function () {
            ctx._dodgeHandler.isDodgeActive = () => false;
            timers.tick(252);
            expect(playbackController.seek.calledOnceWith(10.1, true, true)).to.be.true; // jshint ignore:line
        });
    });
});
