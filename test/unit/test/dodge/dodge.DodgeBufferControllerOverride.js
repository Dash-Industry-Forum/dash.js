import DodgeBufferControllerOverride from '../../../../src/dodge/overrides/DodgeBufferControllerOverride.js';
import { createPlayheadClock } from '../../../../src/dodge/utils/PlayheadClock.js';
import { init as fmp4Init, read as fmp4Read, segment as fmp4Segment } from '../../helpers/Fmp4.js';
import Debug from '../../../../src/core/Debug.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import Settings from '../../../../src/core/Settings.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import { createDodgeContext, releaseDodgeContexts } from '../../helpers/DodgeContexts.js';
import BufferController from '../../../../src/streaming/controllers/BufferController.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import StreamControllerMock from '../../mocks/StreamControllerMock.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import MediaControllerMock from '../../mocks/MediaControllerMock.js';
import AbrControllerMock from '../../mocks/AbrControllerMock.js';
import TextControllerMock from '../../mocks/TextControllerMock.js';
import RepresentationControllerMock from '../../mocks/RepresentationControllerMock.js';

import sinon from 'sinon';
import { expect } from 'chai';

// ****************************************************************************
// TESTS
// ****************************************************************************

describe('DodgeBufferControllerOverride', function () {
    let context, override, mockParent, dashHandler, playbackController, capabilities, dodgeHandler, clock;

    beforeEach(function () {
        context = createDodgeContext();

        // Debug must be present because the override calls Debug(context).getInstance()
        Debug(context).getInstance();

        mockParent = {
            setMockBuffer: sinon.stub(),
            updateBufferLevel: sinon.stub(),
            reset: sinon.stub(),
            _onInitFragmentLoaded: sinon.stub(),
            _onMediaFragmentLoaded: sinon.stub(),
            appendToBuffer: sinon.stub(),
            changeType: sinon.stub().resolves(),
            prepareForDefaultQualitySwitch: sinon.stub().resolves(),
            getInitChunkFromCache: sinon.stub().returns(null),
            getType: sinon.stub().returns('video'),
            getIsBufferingCompleted: sinon.stub().returns(false),
            setIsBufferingCompleted: sinon.stub(),
            prepareForPlaybackSeek: sinon.stub().resolves(),
            hasBufferAtTime: sinon.stub().returns(false),
            _getRealBufferLengthInSeconds: sinon.stub().returns(0),
        };

        dashHandler = {
            getIsTrailing: sinon.stub().returns(false),
            hasUnrequestedCycles: sinon.stub().returns(false),
        };

        // The trailing drain is paced by wall-clock time during which the playhead
        // does not advance, so tests control both: Date through a fake clock, the
        // playhead through getTime().
        clock = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date'] });
        playbackController = {
            getTime: sinon.stub().returns(100),
            isPaused: sinon.stub().returns(false),
            getPlaybackStalled: sinon.stub().returns(false),
            getPlaybackRate: sinon.stub().returns(1),
        };

        capabilities = {
            supportsChangeType: sinon.stub().returns(true),
        };

        // Reached the way the other Dodge overrides reach it, off the context the
        // player registered it on.
        dodgeHandler = {
            setLastInitializedRepresentation: sinon.stub(),
        };
        context._dodgeHandler = dodgeHandler;

        override = DodgeBufferControllerOverride.call(
            { context, parent: mockParent, factory: {} },
            { dashHandler, playbackController, capabilities, type: 'video', settings: Settings(context).getInstance() }
        );
    });

    afterEach(function () {
        clock.restore();
        releaseDodgeContexts();
    });

    // onBufferCycleLoaded

    describe('onBufferCycleLoaded', function () {

        it('increments mockBuffer by (segmentDuration - actualDuration) and syncs to parent', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 3.97 });
            expect(mockParent.setMockBuffer.calledOnce).to.be.true; // jshint ignore:line
            expect(mockParent.setMockBuffer.firstCall.args[0]).to.be.closeTo(0.03, 1e-9);
        });

        it('can produce a negative mockBuffer when actualDuration exceeds segmentDuration', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 4.03 });
            expect(mockParent.setMockBuffer.firstCall.args[0]).to.be.closeTo(-0.03, 1e-9);
        });

        it('accumulates across multiple calls', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 3.97 });
            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 3.97 });
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0.06, 1e-9);
        });

        // ABR and the start-of-playback check read the reported buffer level.
        it('reports the corrected level at once, after syncing the mock buffer', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.8 });
            expect(mockParent.updateBufferLevel.calledOnce).to.be.true; // jshint ignore:line
            expect(mockParent.updateBufferLevel.calledAfter(mockParent.setMockBuffer)).to.be.true; // jshint ignore:line
        });

        it('zero variance when actualDuration equals segmentDuration', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 4 });
            expect(mockParent.setMockBuffer.calledOnceWith(0)).to.be.true; // jshint ignore:line
        });

        it('resets mockBuffer before accumulating when a seek has left the trailing phase', function () {
            // Enter trailing state
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            // A seek back into content: the handler requests content cycles again.
            dashHandler.getIsTrailing.returns(false);
            dashHandler.hasUnrequestedCycles.returns(true);
            // onBufferCycleLoaded should reset trailing state then accumulate
            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 3.9 });

            // First call resets to 0, second call sets accumulated value
            // After reset, mockBuffer = 0 + (4 - 3.9) = 0.1
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0.1, 1e-9);
        });

        // The phase begins when the last content cycle is requested, before its segment's
        // response and append: that append adds its variance to what the phase carries.
        it('the last content segment, appended after the trailing phase began, adds to the variance the phase carries', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 4.2 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 3.9 });

            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.1, 1e-9);
        });

        it('large negative variance is accepted', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 5 });
            expect(mockParent.setMockBuffer.firstCall.args[0]).to.be.closeTo(-3, 1e-9);
        });

        it('large positive variance accumulates correctly', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 10 }, actualDuration: 3 });
            expect(mockParent.setMockBuffer.firstCall.args[0]).to.be.closeTo(7, 1e-9);
        });

    });

    // PACE-6: the variance banked is where the buffered media ends against where the released segments end
    // nominally. A seek to where nothing is buffered clears that media; StreamProcessor calls
    // prepareForPlaybackSeek only then.
    describe('prepareForPlaybackSeek, a seek to where nothing is buffered', function () {
        // A 4 s segment starting nominally at `startTime`, whose append added `actualDuration` to the buffer.
        const released = (startTime, actualDuration) => ({ representation: { segmentDuration: 4 }, actualDuration,
            request: { startTime, duration: 4, buffer: true } });

        beforeEach(function () {
            mockParent.getRangeAt = sinon.stub().returns(null);
        });

        it('is passed on to the parent', async function () {
            await override.prepareForPlaybackSeek();
            expect(mockParent.prepareForPlaybackSeek.calledOnce).to.be.true; // jshint ignore:line
        });

        // A segment that sits 0.2 s later than its nominal start (a hole before it) banks -0.2 s, which the next
        // segment, overlapping it, gives back. A seek between the two leaves the -0.2 s behind for good unless
        // the first release after it sets the variance from where its own media ends.
        it('the first release after it sets the variance from its media\'s end against its nominal end', function () {
            override.onBufferCycleLoaded(released(24, 4.2));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.2, 1e-9);
            override.prepareForPlaybackSeek();
            mockParent.getRangeAt.withArgs(34).returns({ start: 32, end: 36 });
            override.onBufferCycleLoaded(released(32, 4));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0, 1e-9);
        });

        it('a release whose media starts late after it banks where its media ends', function () {
            override.prepareForPlaybackSeek();
            mockParent.getRangeAt.withArgs(26).returns({ start: 24.2, end: 28.2 });
            override.onBufferCycleLoaded(released(24, 4));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.2, 1e-9);
        });

        it('later releases accumulate again', function () {
            override.prepareForPlaybackSeek();
            mockParent.getRangeAt.withArgs(34).returns({ start: 32, end: 36 });
            override.onBufferCycleLoaded(released(32, 4));
            mockParent.getRangeAt.withArgs(38).returns({ start: 32, end: 40.2 });
            override.onBufferCycleLoaded(released(36, 4.2));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.2, 1e-9);
        });

        // Media kept through the seek still ends where the variance banked describes; a release behind its end
        // does not end its range.
        it('a release that does not end its buffered range accumulates as before', function () {
            override.onBufferCycleLoaded(released(20, 3.9));
            override.prepareForPlaybackSeek();
            mockParent.getRangeAt.withArgs(34).returns({ start: 20, end: 44 });
            override.onBufferCycleLoaded(released(32, 3.9));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0.2, 1e-9);
        });

        it('without a seek, a release accumulates whatever its range', function () {
            override.onBufferCycleLoaded(released(24, 4.2));
            mockParent.getRangeAt.withArgs(34).returns({ start: 32, end: 36 });
            override.onBufferCycleLoaded(released(32, 4));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.2, 1e-9);
        });

        // Such a seek resumes the plan in the content, so the trailing credit, which stands for padding past the
        // content's end, leaves the level at the seek. Kept until a content cycle loaded, it held the level within
        // a segment of the target when the seek came with the playhead at the end of the content (a viewer going
        // back once a shorter member, or a title padded to a length, has played its content): the scheduler does
        // not request there, nothing loaded, and playback stood at the seek's target for good.
        describe('in the trailing phase', function () {
            const padding = (trailingIndex) => ({ trail: true, buffer: true, trailingIndex,
                representation: { segmentDuration: 4 } });

            beforeEach(function () {
                dashHandler.getIsTrailing.returns(true);
                override.updateBufferLevel();
                [0, 1, 2, 3, 4, 5, 6].forEach((i) => override.onPaddingLoaded(padding(i)));
                expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(28);
            });

            it('takes the trailing credit out of the level while padding is still to go out', function () {
                override.prepareForPlaybackSeek();
                expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(0);
                override.updateBufferLevel();
                expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(0);
            });

            it('takes it out once the last trailing padding has gone out', function () {
                mockParent.getIsBufferingCompleted.returns(true);
                dashHandler.getIsTrailing.returns(false);
                override.onPaddingLoaded(padding(7));
                expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(32);
                override.prepareForPlaybackSeek();
                expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(0);
                override.updateBufferLevel();
                expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(0);
            });

            it('closes the phase once its last padding had gone out, so stalls are decided from real media', function () {
                mockParent.getIsBufferingCompleted.returns(true);
                dashHandler.getIsTrailing.returns(false);
                override.onPaddingLoaded(padding(7));
                expect(override.isTrailingPhaseOpen()).to.be.true; // jshint ignore:line
                override.prepareForPlaybackSeek();
                expect(override.isTrailingPhaseOpen()).to.be.false; // jshint ignore:line
            });

            it('credits the trailing indices again when the plan reaches its padding again', function () {
                override.prepareForPlaybackSeek();
                override.onPaddingLoaded(padding(0));
                expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(4);
            });
        });
    });

    // PACE-7: StreamProcessor keeps the buffer where a seek of the viewer's points to in media,
    // and otherwise clears it and fetches from there.
    describe('hasBufferAtTime, where a seek of the viewer\'s lands', function () {
        let smallGapLimit;

        beforeEach(function () {
            smallGapLimit = Settings(context).getInstance().get().streaming.gaps.smallGapLimit;
            dashHandler.getIsDefended = sinon.stub().returns(true);
            mockParent.getRangeAt = sinon.stub().returns(null);
            mockParent.getRangeAt.withArgs(12.1, smallGapLimit).returns({ start: 0, end: 30 });
        });

        afterEach(function () {
            Settings(context).getInstance().reset();
        });

        it('a defended stream counts a time in a hole the gap controller jumps as buffered', function () {
            expect(override.hasBufferAtTime(12.1)).to.be.true; // jshint ignore:line
        });

        it('a defended stream counts a time in no range and in no such hole as not buffered', function () {
            expect(override.hasBufferAtTime(40)).to.be.false; // jshint ignore:line
        });

        it('a defended stream counts what dash.js counts as buffered', function () {
            mockParent.hasBufferAtTime.withArgs(30).returns(true);
            expect(override.hasBufferAtTime(30)).to.be.true; // jshint ignore:line
        });

        it('a stream that is not defended gets dash.js\'s answer', function () {
            dashHandler.getIsDefended.returns(false);
            expect(override.hasBufferAtTime(12.1)).to.be.false; // jshint ignore:line
        });

        it('with gap jumping off, dash.js\'s answer', function () {
            Settings(context).getInstance().update({ streaming: { gaps: { jumpGaps: false } } });
            expect(override.hasBufferAtTime(12.1)).to.be.false; // jshint ignore:line
        });
    });

    // onPaddingLoaded

    describe('onPaddingLoaded', function () {

        it('e.trail = false, does not call parent.setMockBuffer()', function () {
            override.onPaddingLoaded({ trail: false, buffer: false, representation: { segmentDuration: 4 } });
            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
        });

        it('e.trail = true, e.buffer = false, does not increment mockBuffer', function () {
            override.onPaddingLoaded({ trail: true, buffer: false, representation: { segmentDuration: 4 } });
            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
        });

        it('e.trail = true, e.buffer = true, increments mockBuffer by segmentDuration and syncs to parent', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            expect(mockParent.setMockBuffer.calledOnceWith(4)).to.be.true; // jshint ignore:line
        });

        it('e.trail = true, e.buffer = true, reports the credited level at once', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            expect(mockParent.updateBufferLevel.calledOnce).to.be.true; // jshint ignore:line
            expect(mockParent.updateBufferLevel.calledAfter(mockParent.setMockBuffer)).to.be.true; // jshint ignore:line
        });

        it('accumulates mockBuffer across calls', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(8);
        });

        it('e.trail = false after the trailing phase was entered, resets mockBuffer to 0', function () {
            // Build up trailing state via updateBufferLevel
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel(); // enters the phase
            mockParent.setMockBuffer.reset();

            // A non-trailing padding cycle should now trigger the reset
            override.onPaddingLoaded({ trail: false, buffer: false, representation: { segmentDuration: 4 } });
            expect(mockParent.setMockBuffer.calledOnceWith(0)).to.be.true; // jshint ignore:line
        });

        // A switch in trailing padding resumes bursts back and requests trailing buffer directives
        // again, as a longer member's refetch requests segments it has buffered: their time is
        // in the mock buffer already. Credited by index, each once, so it does not matter
        // which of two requests for one buffer directive is answered first.
        it('credits each trailing index once: a buffer directive requested again after a switch adds nothing', function () {
            for (const index of [0, 1, 1, 0, 2]) {
                override.onPaddingLoaded({
                    trail: true, buffer: true, trailingIndex: index, representation: { segmentDuration: 4 }
                });
            }
            expect(mockParent.setMockBuffer.args.map(a => a[0])).to.deep.equal([4, 8, 12]);
        });

        // A content cycle a switch in trailing padding refetches is padding (its segment
        // was released before), and its buffer directive releases nothing new: the trailing phase
        // goes on, with what it has credited.
        it('a trailing-phase padding response that releases no trailing index neither credits nor resets', function () {
            dashHandler.getIsTrailing.returns(true);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.updateBufferLevel(); // the phase is under way
            mockParent.setMockBuffer.resetHistory();
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: -1, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: false, trailingIndex: -1, representation: { segmentDuration: 4 }
            });
            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
        });

        // Leaving the trailing phase (a seek back into content) puts every credit back to
        // nothing; when the plan reaches its trailing padding again, each index is credited anew.
        it('leaving the trailing phase clears the credited indices, so the next phase credits them again', function () {
            dashHandler.getIsTrailing.returns(true);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.updateBufferLevel();
            override.onPaddingLoaded({ trail: false, buffer: false, representation: { segmentDuration: 4 } });
            mockParent.setMockBuffer.resetHistory();
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            expect(mockParent.setMockBuffer.firstCall.args[0]).to.equal(4);
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(4);
        });
    });

    // updateBufferLevel

    describe('updateBufferLevel', function () {

        it('when not trailing, delegates to parent.updateBufferLevel()', function () {
            dashHandler.getIsTrailing.returns(false);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
            expect(mockParent.updateBufferLevel.calledOnce).to.be.true; // jshint ignore:line
        });

        it('when trailing, drains mockBuffer by the wall-clock time the playhead stood still', function () {
            // Load 8s into mockBuffer via two trailing padding events
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel(); // enters the phase: nothing has elapsed yet
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(8);
            mockParent.setMockBuffer.reset();
            mockParent.updateBufferLevel.reset();

            // Three seconds pass and the playhead does not move: the end of real
            // content, where the player is stalled by definition.
            clock.tick(3000);
            override.updateBufferLevel(); // currentMockBuffer = 8 - 3 = 5

            expect(mockParent.setMockBuffer.calledOnceWith(5)).to.be.true; // jshint ignore:line
            expect(mockParent.updateBufferLevel.calledOnce).to.be.true; // jshint ignore:line
        });

        it('when trailing, clamps mockBuffer to 0 when the standstill exceeds the accumulated value', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            clock.tick(10000); // more than the 4s in mockBuffer
            override.updateBufferLevel();

            expect(mockParent.setMockBuffer.calledOnceWith(0)).to.be.true; // jshint ignore:line
        });

        // At the end of the credit, a longer member's playhead would stand at the end of its own buffer: the time
        // the shorter member's stands on is not owed, and the next credit counts whole.
        it('a standstill past the credit is not carried into the next credit', function () {
            dashHandler.getIsTrailing.returns(true);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.updateBufferLevel();

            clock.tick(10000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(0);

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(4);
        });

        it('while the playhead advances, the mock buffer holds', function () {
            // Real content is still playing when the phase begins (the last
            // content cycle has been requested but the buffer is not empty). The
            // real buffer drains through playback; the mock credit must not.
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            clock.tick(3000);
            playbackController.getTime.returns(103);
            override.updateBufferLevel();

            expect(mockParent.setMockBuffer.calledOnceWith(8)).to.be.true; // jshint ignore:line
        });

        it('only the time the playhead did not advance drains', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            // Five seconds pass, the playhead moves two of them: three drain.
            clock.tick(5000);
            playbackController.getTime.returns(102);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(5, 1e-9);

            // Two more seconds at a standstill drain two more; nothing drains twice.
            clock.tick(2000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(3, 1e-9);
        });

        it('a playhead that jumps backward does not credit the mock buffer', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 8 }
            });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            clock.tick(2000);
            playbackController.getTime.returns(90);
            override.updateBufferLevel();

            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(6, 1e-9);
        });

        it('skips mock buffer logic when dashHandler is undefined, still calls parent', function () {
            // Create override without dashHandler
            const noDashOverride = DodgeBufferControllerOverride.call(
                { context, parent: mockParent, factory: {} },
                { dashHandler: undefined, playbackController, capabilities, settings: Settings(context).getInstance() }
            );
            mockParent.setMockBuffer.reset();
            mockParent.updateBufferLevel.reset();

            noDashOverride.updateBufferLevel();

            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
            expect(mockParent.updateBufferLevel.calledOnce).to.be.true; // jshint ignore:line
        });

        it('skips mock buffer logic when playbackController is undefined, still calls parent', function () {
            const noPbOverride = DodgeBufferControllerOverride.call(
                { context, parent: mockParent, factory: {} },
                { dashHandler, playbackController: undefined, capabilities }
            );
            mockParent.setMockBuffer.reset();
            mockParent.updateBufferLevel.reset();

            noPbOverride.updateBufferLevel();

            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
            expect(mockParent.updateBufferLevel.calledOnce).to.be.true; // jshint ignore:line
        });

        it('resets mockBuffer when a seek leaves the trailing phase', function () {
            // Enter trailing
            dashHandler.getIsTrailing.returns(true);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            // A seek back into content: the handler requests content cycles again.
            dashHandler.getIsTrailing.returns(false);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.updateBufferLevel();

            expect(mockParent.setMockBuffer.calledOnceWith(0)).to.be.true; // jshint ignore:line
        });

        // getIsTrailing() goes false when the last trailing cycle is requested, with nothing left to
        // request. The credit drains on to the plan's end: the audio scheduler's target reads the
        // video level last reported, and the audio's own trailing cycles may still be to come.
        it('after the last trailing cycle is requested, the credit drains on', function () {
            dashHandler.getIsTrailing.returns(true);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            dashHandler.getIsTrailing.returns(false);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(4);

            clock.tick(1000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(3, 1e-9);
        });

        // A member whose media runs longer than the MPD says carries a negative variance into the
        // phase (PACE-6): its real buffer reaches that much past the nominal end, and the level is a
        // longer member's only with the variance in it.
        it('a negative variance carried into the trailing phase stays in the mock buffer', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 4.2 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.2, 1e-9);

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(3.8, 1e-9);
        });

        it('does not need the player to have reached the declared stream end', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 8 }
            });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            clock.tick(4000);
            override.updateBufferLevel();

            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(4, 1e-9);
        });
    });

    // PLAY-3: stalls are decided from real media. Outside the trailing phase, the mock buffer
    // holds the duration variance alone, which no media backs; in it, the padding past the
    // end of the content, where the playhead waits at the end.
    describe('the mock buffer and stalls', function () {

        it('outside the trailing phase, none of the mock buffer counts toward a stall', function () {
            expect(override._getMockBufferForStalls(2.1)).to.equal(0);
        });

        it('in the trailing phase, all of it counts', function () {
            dashHandler.getIsTrailing.returns(true);
            expect(override._getMockBufferForStalls(2.1)).to.equal(2.1);
        });

        it('after the last trailing request, until its response, all of it still counts', function () {
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            dashHandler.getIsTrailing.returns(false);
            expect(override._getMockBufferForStalls(2.1)).to.equal(2.1);
        });
    });

    // PLAY-3: ABR's buffer state is measured against the playhead clock, so it follows the plan's
    // nominal time alike in every member of a set; only the playhead's stall reads real media.
    describe('the playhead\'s stall threshold', function () {

        it('a defended stream\'s is a second, or dash.js\'s threshold when that is higher', function () {
            dashHandler.getIsDefended = sinon.stub().returns(true);
            expect(override._getPlayheadStallThreshold(0.3)).to.equal(1);
            expect(override._getPlayheadStallThreshold(1.5)).to.equal(1.5);
        });

        it('a stream that is not defended keeps dash.js\'s', function () {
            dashHandler.getIsDefended = sinon.stub().returns(false);
            expect(override._getPlayheadStallThreshold(0.3)).to.equal(0.3);
        });
    });

    describe('the buffer state ABR reads', function () {

        it('a defended stream\'s is the level the scheduler reads', function () {
            dashHandler.getIsDefended = sinon.stub().returns(true);
            expect(override._getLevelForBufferState(0.1, 7)).to.equal(7);
        });

        it('a stream that is not defended keeps dash.js\'s', function () {
            dashHandler.getIsDefended = sinon.stub().returns(false);
            expect(override._getLevelForBufferState(0.1, 7)).to.equal(0.1);
        });
    });

    describe('playhead standstills', function () {

        function sample(ms, time) {
            clock.tick(ms);
            playbackController.getTime.returns(time);
            override.updateBufferLevel();
        }

        it('a playhead standing still while playing leaves the mock buffer alone', function () {
            sample(0, 100);
            sample(1000, 101);
            sample(130, 101);
            sample(1000, 102);
            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
        });

        it('a playhead jumping forward leaves the mock buffer alone', function () {
            sample(0, 100);
            sample(10, 100.3);
            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
        });

        it('a cycle load hands the parent the duration variance alone', function () {
            sample(0, 100);
            sample(500, 100);
            override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.9 });
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0.1, 1e-6);
        });

        it('the trailing phase hands the parent its credit alone', function () {
            sample(0, 100);
            sample(2000, 100);
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0, 1e-6);
        });
    });

    // PACE-11. The level a defended stream reports is measured against the playhead
    // a player without holes would have, so a standstill of the real playhead (the
    // decoder restarting after a gap seek) never reaches the scheduler.
    describe('the simulated playhead', function () {
        let playheadClock;

        // Wall-clock seconds near 1.7e9 carry about 1e-7 of rounding.
        function now() {
            return Date.now() / 1000;
        }

        beforeEach(function () {
            playheadClock = createPlayheadClock();
            dodgeHandler.getPlayheadClock = () => playheadClock;
            dashHandler.getIsDefended = sinon.stub().returns(true);
            mockParent.getRangeAt = sinon.stub().returns({ start: 0, end: 130 });
            playheadClock.play(now(), 100);
        });

        it('a standstill of the real playhead is lag, and the lag stays once it moves on', function () {
            clock.tick(1000);
            playbackController.getTime.returns(101);
            expect(override._getPlayheadLag()).to.be.closeTo(0, 1e-6);
            clock.tick(150);
            expect(override._getPlayheadLag()).to.be.closeTo(0.15, 1e-6);
            clock.tick(1000);
            playbackController.getTime.returns(102);
            expect(override._getPlayheadLag()).to.be.closeTo(0.15, 1e-6);
        });

        it('no lag before playback starts', function () {
            playheadClock.forget();
            clock.tick(1000);
            expect(override._getPlayheadLag()).to.equal(0);
        });

        it('no lag for a stream that is not defended', function () {
            dashHandler.getIsDefended.returns(false);
            clock.tick(1000);
            expect(override._getPlayheadLag()).to.equal(0);
        });

        it('outside the trailing phase a player without holes stops at the buffered end plus the duration variance', function () {
            mockParent.getRangeAt.returns({ start: 0, end: 101 });
            override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.5 });
            clock.tick(5000);
            expect(override._getPlayheadLag()).to.be.closeTo(1.5, 1e-6);
        });

        it('a released segment whose append has not ended counts toward where it stops', function () {
            mockParent.getRangeAt.returns({ start: 0, end: 101 });
            mockParent.appendToBuffer.returns(new Promise(() => {}));
            override._onMediaFragmentLoaded({
                chunk: { segmentType: 'MediaSegment', index: 50, representation: { id: 'video_1000k', segmentDuration: 2 } },
                request: { buffer: true, trail: false }
            });
            clock.tick(5000);
            expect(override._getPlayheadLag()).to.be.closeTo(3, 1e-6);
        });

        // PACE-6, PACE-11: until the first release after a seek to where nothing is buffered, the variance banked
        // describes media the seek cleared, and a release whose append the seek aborts adds nothing.
        it('after a seek to where nothing is buffered, it waits at the target for the first release', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.5 });
            mockParent.appendToBuffer.returns(new Promise(() => {}));
            override._onMediaFragmentLoaded({
                chunk: { segmentType: 'MediaSegment', index: 50,
                    representation: { id: 'video_1000k', segmentDuration: 2 } },
                request: { buffer: true, trail: false }
            });
            playbackController.getTime.returns(140);
            mockParent.getRangeAt.returns(null);
            playheadClock.seek(now(), 140);
            override.prepareForPlaybackSeek();
            override.updateBufferLevel();
            clock.tick(2000);
            expect(playheadClock.getTime(now())).to.be.closeTo(140, 1e-6);
        });

        it('in the trailing phase it stops at the end of the real media', function () {
            mockParent.getRangeAt.returns({ start: 0, end: 101 });
            override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.5 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            clock.tick(5000);
            expect(override._getPlayheadLag()).to.be.closeTo(1, 1e-6);
        });

        // The clock learns where the buffer ends only when the level is updated, so it
        // must run up to now against the end it knew before it is told the new one.
        // Told first, it would make up the time it stood at the old end as if the
        // media had been there all along.
        it('a buffered end that grows lets the clock run on from when it grew, not from before', function () {
            mockParent.getRangeAt.returns({ start: 0, end: 101 });
            override.updateBufferLevel();
            clock.tick(3000);
            playbackController.getTime.returns(101);
            mockParent.getRangeAt.returns({ start: 0, end: 130 });
            override.updateBufferLevel();

            expect(override._getPlayheadLag()).to.be.closeTo(0, 1e-6);
        });

        // A longer member of the set, still in content, holds its level while the viewer
        // pauses: its clock stands, and with it the playhead the level is measured against.
        // A shorter member in its trailing padding has to do the same.
        it('the trailing drain stops while the viewer pauses, and goes on when playback does', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            mockParent.getRangeAt.returns({ start: 0, end: 100 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            clock.tick(2000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(6, 1e-6);

            playheadClock.pause(now());
            clock.tick(5000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(6, 1e-6);

            playheadClock.play(now(), 100);
            clock.tick(1000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(5, 1e-6);
        });

        it('the trailing drain runs at the playback rate', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            mockParent.getRangeAt.returns({ start: 0, end: 100 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            playheadClock.setRate(now(), 2);
            clock.tick(1500);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(5, 1e-6);
        });

        it('the trailing drain counts the simulated playhead standing still, not the real one', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            mockParent.getRangeAt.returns({ start: 0, end: 103 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            mockParent.setMockBuffer.reset();

            // The real playhead stands at 100 throughout; the simulated one plays on
            // to the end of the real media at 103, and nothing drains meanwhile.
            clock.tick(3000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(8, 1e-6);

            // Standing at the end, the credit drains at playback rate.
            clock.tick(2000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(6, 1e-6);
        });

        // A longer member that seeks back within its buffer has that much more media ahead and plays it again. Its
        // playhead was as far past the end of the shorter member's content as the shorter member had stood there,
        // so the seek gives it back that much more: the shorter member's credit gets back what it drained, does not
        // drain while it plays the media again, nor while it waits at the target for media past it, and drains
        // once its playhead stands at the end again. Kept drained, it left the shorter member's level lower by the
        // time it had stood at the end, and its trailing requests went out that much sooner than a longer member's.
        it('a seek of the viewer\'s back within the buffer in the trailing phase gives back what drained, and drains again once the playhead stands at the end', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            mockParent.getRangeAt.returns({ start: 0, end: 103 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            clock.tick(4000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(7, 1e-6);

            playheadClock.seek(now(), 90);
            playbackController.getTime.returns(90);
            clock.tick(300);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(8, 1e-6);
            clock.tick(13000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(8, 1e-6);

            clock.tick(2000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(6, 1e-6);
        });

        it('every seek of the viewer\'s back in the trailing phase gives back what drained since the one before', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            mockParent.getRangeAt.returns({ start: 0, end: 103 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            clock.tick(5000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(6, 1e-6);

            playheadClock.seek(now(), 101);
            playbackController.getTime.returns(101);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(8, 1e-6);
            clock.tick(5000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(5, 1e-6);

            playheadClock.seek(now(), 95);
            playbackController.getTime.returns(95);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(8, 1e-6);
        });

        it('a seek of the viewer\'s forward within the buffer in the trailing phase drains from when the playhead stands at the end', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            mockParent.getRangeAt.returns({ start: 0, end: 110 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            clock.tick(1000);
            override.updateBufferLevel();

            playheadClock.seek(now(), 106);
            playbackController.getTime.returns(106);
            override.updateBufferLevel();
            clock.tick(4000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(8, 1e-6);

            clock.tick(2000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(6, 1e-6);
        });
    });

    // PLAY-2. A defended video segment that would start after the buffer's end
    // has its first frame moved back to that end before it is appended, so the
    // buffer is continuous and the decoder plays across without a seek.
    describe('closing holes', function () {
        const ts = 15360;
        let ranges;

        function timeRanges(list) {
            return { length: list.length, start: (i) => list[i][0], end: (i) => list[i][1] };
        }

        function chunkOf(bytes, id = 'video_4000k') {
            return { bytes: bytes.buffer, segmentType: 'MediaSegment', representation: { id }, homeRepresentationId: null, index: 2 };
        }

        beforeEach(function () {
            ranges = [[0, 1.8]];
            dashHandler.getIsDefended = sinon.stub().returns(true);
            mockParent.getBuffer = () => ({
                getAllBufferRanges: () => timeRanges(ranges),
                getBuffer: () => ({ timestampOffset: 0 })
            });
            mockParent.getInitChunkFromCache.withArgs('video_4000k').returns({ bytes: fmp4Init({ timescale: ts }).buffer });
        });

        it('appends a segment that would start after the buffer\'s end with its first frame moved back', async function () {
            const bytes = fmp4Segment({ tfdt: 30750, durations: [512, 512, 512] });
            await override._onMediaFragmentLoaded({ chunk: chunkOf(bytes), request: {} });
            const appended = mockParent.appendToBuffer.firstCall.args[0];
            const p = fmp4Read(new Uint8Array(appended.bytes));
            expect(p.tfdt / ts).to.be.closeTo(1.8, 1 / ts);
            expect(p.durations.slice(1)).to.deep.equal([512, 512]);
            expect(appended.index).to.equal(2);
            expect(appended.representation.id).to.equal('video_4000k');
        });

        it('appends as it came a segment that meets the buffer once the init\'s edit list is applied', async function () {
            // GPAC's B-frame layout: Chrome takes the edit list's two frames out of every
            // presentation time, so this segment starts where the buffer ends.
            mockParent.getInitChunkFromCache.withArgs('video_4000k').returns({ bytes: fmp4Init({ timescale: ts, edits: [{ mediaTime: 1024 }] }).buffer });
            ranges = [[0, 2.0]];
            const chunk = chunkOf(fmp4Segment({ tfdt: 30720, durations: [512, 512], cts: [1024, 512] }));
            await override._onMediaFragmentLoaded({ chunk, request: {} });
            expect(mockParent.appendToBuffer.firstCall.args[0]).to.equal(chunk);
        });

        it('appends as it came a segment that meets the buffer', async function () {
            ranges = [[0, 30750 / ts]];
            const chunk = chunkOf(fmp4Segment({ tfdt: 30750, durations: [512, 512] }));
            await override._onMediaFragmentLoaded({ chunk, request: {} });
            expect(mockParent.appendToBuffer.firstCall.args[0]).to.equal(chunk);
        });

        it('appends as it came a segment of a stream that is not defended', async function () {
            dashHandler.getIsDefended.returns(false);
            const chunk = chunkOf(fmp4Segment({ tfdt: 30750, durations: [512, 512] }));
            await override._onMediaFragmentLoaded({ chunk, request: {} });
            expect(mockParent.appendToBuffer.firstCall.args[0]).to.equal(chunk);
        });

        it('appends audio as it came', async function () {
            const audioOverride = DodgeBufferControllerOverride.call(
                { context, parent: mockParent, factory: {} },
                { dashHandler, playbackController, capabilities, type: 'audio', settings: Settings(context).getInstance() }
            );
            const chunk = chunkOf(fmp4Segment({ tfdt: 30750, durations: [512, 512] }));
            await audioOverride._onMediaFragmentLoaded({ chunk, request: {} });
            expect(mockParent.appendToBuffer.firstCall.args[0]).to.equal(chunk);
        });

        it('appends as it came a segment whose init segment it has not seen', async function () {
            const chunk = chunkOf(fmp4Segment({ tfdt: 30750, durations: [512, 512] }), 'video_2000k');
            await override._onMediaFragmentLoaded({ chunk, request: {} });
            expect(mockParent.appendToBuffer.firstCall.args[0]).to.equal(chunk);
        });

        it('closes the hole before a quality override\'s media with the alternate representation\'s timing', async function () {
            const alternateRep = { id: 'video_2000k' };
            const homeRep = { id: 'video_4000k' };
            mockParent.getInitChunkFromCache.withArgs('video_2000k').returns({ representation: alternateRep, bytes: fmp4Init({ timescale: 30000 }).buffer });
            mockParent.getInitChunkFromCache.withArgs('video_4000k').returns({ representation: homeRep, bytes: fmp4Init({ timescale: ts }).buffer });
            const bytes = fmp4Segment({ tfdt: 60060, durations: [1001, 1001] });
            const chunk = { bytes: bytes.buffer, segmentType: 'MediaSegment', representation: alternateRep, homeRepresentationId: 'video_4000k', index: 2 };
            await override._onMediaFragmentLoaded({ chunk, request: {} });
            const media = mockParent.appendToBuffer.getCall(1).args[0];
            expect(fmp4Read(new Uint8Array(media.bytes)).tfdt / 30000).to.be.closeTo(1.8, 1 / 30000);
        });
    });

    // PLAY-4. Where a rung change brings a segment that begins before the buffer's
    // end, MSE takes out the frames it overlaps; Chrome's video stream, having read
    // them, reads on from the first keyframe after them, past the new segment's
    // own. Moved later by the overlap, the segment overlaps nothing.
    describe('an overlap a rung change leaves near the playhead', function () {
        const ts = 15360;
        const high = { id: 'video_4000k', bandwidth: 4000000 };
        const mid = { id: 'video_2000k', bandwidth: 2000000 };
        // The 4000k rung's segment 5 ends at 12.1333 s, a frame after the 2000k
        // rung's segment 6 begins (its segments start 0.133 and 0.1 s after each
        // 2 s mark).
        const end = 186368 / ts;
        let ranges, playheadClock;

        function timeRanges(list) {
            return { length: list.length, start: (i) => list[i][0], end: (i) => list[i][1] };
        }

        function segmentAt(rep, index, tfdt) {
            return { bytes: fmp4Segment({ tfdt, durations: [512, 512, 512] }).buffer,
                segmentType: 'MediaSegment', representation: rep, homeRepresentationId: null, index };
        }

        async function append(chunk) {
            mockParent.appendToBuffer.resetHistory();
            await override._onMediaFragmentLoaded({ chunk, request: {} });
            return mockParent.appendToBuffer.firstCall.args[0];
        }

        beforeEach(async function () {
            ranges = [[0, end]];
            dashHandler.getIsDefended = sinon.stub().returns(true);
            mockParent.getBuffer = () => ({
                getAllBufferRanges: () => timeRanges(ranges),
                getBuffer: () => ({ timestampOffset: 0 })
            });
            mockParent.getInitChunkFromCache.withArgs('video_4000k').returns({ bytes: fmp4Init({ timescale: ts }).buffer });
            mockParent.getInitChunkFromCache.withArgs('video_2000k').returns({ bytes: fmp4Init({ timescale: ts }).buffer });
            playheadClock = createPlayheadClock();
            playheadClock.play(Date.now() / 1000, 0);
            dodgeHandler.getPlayheadClock = () => playheadClock;
            playbackController.getTime.returns(11.833);
            await append(segmentAt(high, 5, 155648));
        });

        it('appends a segment from another representation that begins inside the buffer near the playhead moved later to the buffer\'s end', async function () {
            const chunk = segmentAt(mid, 6, 185856);
            const appended = await append(chunk);
            expect(appended).to.not.equal(chunk);
            const p = fmp4Read(new Uint8Array(appended.bytes));
            expect(p.tfdt).to.equal(186368);
            expect(p.durations).to.deep.equal([512, 512, 512]);
            expect(appended.index).to.equal(6);
            expect(appended.representation).to.equal(mid);
        });

        it('appends as it came a segment from the representation of the one before it', async function () {
            const chunk = segmentAt(high, 6, 185856);
            expect(await append(chunk)).to.equal(chunk);
        });

        it('appends as it came an overlap more than two seconds ahead of the playhead, which the decoder has not read', async function () {
            playbackController.getTime.returns(10.0);
            const chunk = segmentAt(mid, 6, 185856);
            expect(await append(chunk)).to.equal(chunk);
        });

        it('appends as it came a segment from another representation that begins at the buffer\'s end', async function () {
            const chunk = segmentAt(mid, 6, 186368);
            expect(await append(chunk)).to.equal(chunk);
        });

        it('appends as it came an overlap before playback has begun', async function () {
            playheadClock = createPlayheadClock();
            const chunk = segmentAt(mid, 6, 185856);
            expect(await append(chunk)).to.equal(chunk);
        });

        it('appends as it came an overlap after a seek of the viewer\'s, until playback resumes', async function () {
            playheadClock.seek(Date.now() / 1000, 11.833);
            const chunk = segmentAt(mid, 6, 185856);
            expect(await append(chunk)).to.equal(chunk);
        });
    });

    // SW-7. A segment the runtime fetched again after a resume replaces the
    // buffered copy when it is a better one, the bytes having been downloaded
    // either way, and nothing that paces the plan hears of it.
    describe('upgrades', function () {
        let sinkAppend, playheadClock;

        const low = { id: 'video_1000k', bandwidth: 1000000 };
        const high = { id: 'video_4000k', bandwidth: 4000000 };

        function media(rep, index = 0) {
            return { representation: rep, homeRepresentationId: null, segmentType: 'MediaSegment', index, start: 2 * index,
                end: 2 * index + 2, bytes: new ArrayBuffer(4) };
        }

        // A held copy goes in behind the append that lets it, on the same chain.
        function appendsSettled() {
            return new Promise((resolve) => setTimeout(resolve, 0));
        }

        beforeEach(async function () {
            sinkAppend = sinon.stub().resolves({});
            mockParent.getBuffer = () => ({ append: sinkAppend });
            // Upgrades come from defended streams, whose playhead clock says
            // whether playback has begun.
            playheadClock = createPlayheadClock();
            dodgeHandler.getPlayheadClock = () => playheadClock;
            dashHandler.getIsDefended = sinon.stub().returns(true);
            playbackController.getTime.returns(0);
            await override._onMediaFragmentLoaded({ chunk: media(low), request: {} });
            mockParent.appendToBuffer.resetHistory();
        });

        it('before playback begins, appends a better copy of the segment the playhead stands at', async function () {
            expect(await override.appendUpgrade(media(high))).to.be.true; // jshint ignore:line
        });

        it('until playback resumes after a viewer\'s seek, appends a better copy at its target', async function () {
            playheadClock.play(Date.now() / 1000, 0);
            playheadClock.seek(Date.now() / 1000, 0.5);
            playbackController.getTime.returns(0.5);
            expect(await override.appendUpgrade(media(high))).to.be.true; // jshint ignore:line
        });

        it('takes out of the mock buffer what a better copy adds to the buffered time, so the level stays where it was', async function () {
            // The copy goes in without an append event, so the mock buffer would not
            // hear of it; where it ends later than the copy it replaces, the level
            // would rise with it, by however each member's holes held its upgrades.
            sinkAppend.resolves({ trace: [9.5, 10.0, 10.133] });
            mockParent.setMockBuffer.resetHistory();
            mockParent.updateBufferLevel.resetHistory();
            expect(await override.appendUpgrade(media(high))).to.be.true; // jshint ignore:line
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.133, 1e-9);
            expect(mockParent.updateBufferLevel.calledAfter(mockParent.setMockBuffer)).to.be.true; // jshint ignore:line
        });

        it('leaves the mock buffer alone where a better copy adds nothing to the buffered time', async function () {
            sinkAppend.resolves({ trace: [10.0, 10.0] });
            mockParent.setMockBuffer.resetHistory();
            expect(await override.appendUpgrade(media(high))).to.be.true; // jshint ignore:line
            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
        });

        it('once playback is under way, appends no better copy of a segment the playhead is within half a second of', async function () {
            // Chrome decodes ahead of the playhead, and replacing frames it has
            // read stands the picture still.
            await override._onMediaFragmentLoaded({ chunk: media(low, 1), request: {} });
            playheadClock.play(Date.now() / 1000, 0);
            playbackController.getTime.returns(1.6);
            expect(await override.appendUpgrade(media(high, 1))).to.be.false; // jshint ignore:line
            playbackController.getTime.returns(1.4);
            expect(await override.appendUpgrade(media(high, 1))).to.be.true; // jshint ignore:line
        });

        it('holds a better copy while the next segment is buffered from another representation', async function () {
            // On encodes whose rungs do not share frame boundaries the copy ends
            // after that segment's first frame, and overwriting it takes the
            // segment out of the buffer.
            await override._onMediaFragmentLoaded({ chunk: media(low, 1), request: {} });
            expect(await override.appendUpgrade(media(high, 0))).to.be.false; // jshint ignore:line
            await appendsSettled();
            expect(sinkAppend.called).to.be.false; // jshint ignore:line
        });

        it('appends a held copy once the next segment is upgraded to its representation, the later segment first', async function () {
            await override._onMediaFragmentLoaded({ chunk: media(low, 1), request: {} });
            const first = media(high, 0);
            const second = media(high, 1);
            await override.appendUpgrade(first);
            expect(await override.appendUpgrade(second)).to.be.true; // jshint ignore:line
            await appendsSettled();
            expect(sinkAppend.callCount).to.equal(2);
            expect(sinkAppend.firstCall.args[0]).to.equal(second);
            expect(sinkAppend.secondCall.args[0]).to.equal(first);
        });

        it('drops a held copy the playhead comes near before the next segment is upgraded', async function () {
            await override._onMediaFragmentLoaded({ chunk: media(low, 1), request: {} });
            await override.appendUpgrade(media(high, 0));
            playheadClock.play(Date.now() / 1000, 0);
            playbackController.getTime.returns(0.3);
            expect(await override.appendUpgrade(media(high, 1))).to.be.true; // jshint ignore:line
            await appendsSettled();
            expect(sinkAppend.callCount).to.equal(1);
            expect(sinkAppend.firstCall.args[0].index).to.equal(1);
        });

        it('holds a better copy while the next segment has its first frame moved back to close a hole', async function () {
            // That frame now begins where this segment's buffered copy ends, so
            // even a copy from the next segment's own representation overruns it.
            const ts = 15360;
            mockParent.getBuffer = () => ({
                append: sinkAppend,
                getAllBufferRanges: () => ({ length: 1, start: () => 0, end: () => 1.8 }),
                getBuffer: () => ({ timestampOffset: 0 })
            });
            mockParent.getInitChunkFromCache.withArgs('video_4000k').returns({ bytes: fmp4Init({ timescale: ts }).buffer });
            const next = { bytes: fmp4Segment({ tfdt: 30750, durations: [512, 512] }).buffer, segmentType: 'MediaSegment',
                representation: high, homeRepresentationId: null, index: 1, start: 2, end: 4 };
            await override._onMediaFragmentLoaded({ chunk: next, request: {} });
            expect(await override.appendUpgrade(media(high, 0))).to.be.false; // jshint ignore:line
            await appendsSettled();
            expect(sinkAppend.called).to.be.false; // jshint ignore:line
        });

        it('forgets a held copy on reset', async function () {
            await override._onMediaFragmentLoaded({ chunk: media(low, 1), request: {} });
            await override.appendUpgrade(media(high, 0));
            override.reset();
            await override._onMediaFragmentLoaded({ chunk: media(low, 0), request: {} });
            await override._onMediaFragmentLoaded({ chunk: media(low, 1), request: {} });
            expect(await override.appendUpgrade(media(high, 1))).to.be.true; // jshint ignore:line
            await appendsSettled();
            expect(sinkAppend.callCount).to.equal(1);
        });

        it('appends a better copy straight into the SourceBuffer', async function () {
            const chunk = media(high);
            expect(await override.appendUpgrade(chunk)).to.be.true; // jshint ignore:line
            expect(sinkAppend.calledOnceWith(chunk)).to.be.true; // jshint ignore:line
            expect(mockParent.appendToBuffer.called).to.be.false; // jshint ignore:line
            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
            expect(mockParent.updateBufferLevel.called).to.be.false; // jshint ignore:line
        });

        it('keeps the buffered copy when the refetch is no better', async function () {
            expect(await override.appendUpgrade(media(low))).to.be.false; // jshint ignore:line
            expect(await override.appendUpgrade(media({ id: 'video_500k', bandwidth: 500000 }))).to.be.false; // jshint ignore:line
            expect(sinkAppend.called).to.be.false; // jshint ignore:line
        });

        it('keeps the buffered copy once the playhead has passed the segment', async function () {
            playbackController.getTime.returns(2.5);
            expect(await override.appendUpgrade(media(high))).to.be.false; // jshint ignore:line
            expect(sinkAppend.called).to.be.false; // jshint ignore:line
        });

        it('appends nothing for a segment it never appended', async function () {
            expect(await override.appendUpgrade(media(high, 7))).to.be.false; // jshint ignore:line
            expect(sinkAppend.called).to.be.false; // jshint ignore:line
        });

        it('an upgraded copy is what a later refetch is measured against', async function () {
            await override.appendUpgrade(media(high));
            expect(await override.appendUpgrade(media({ id: 'video_2000k', bandwidth: 2000000 }))).to.be.false; // jshint ignore:line
            expect(sinkAppend.calledOnce).to.be.true; // jshint ignore:line
        });

        describe('while a better copy goes in', function () {
            // Mid-append, the SourceBuffer has taken the buffered copy's frames out up to the next keyframe and put in
            // only some of the new copy's, so read then, the buffer at the playhead ends inside the segment.
            let ranges, finishAppend, upgraded;

            beforeEach(async function () {
                await override._onMediaFragmentLoaded({ chunk: media(low, 1), request: {} });
                await override._onMediaFragmentLoaded({ chunk: media(high, 2), request: {} });
                ranges = [{ start: 0, end: 6 }];
                mockParent.getRangeAt = (time) =>
                    ranges.find((range) => range.start <= time && time < range.end) || null;
                mockParent._getRealBufferLengthInSeconds.callsFake((time) => {
                    const range = mockParent.getRangeAt(time);
                    return range ? range.end - time : 0;
                });
                sinkAppend.returns(new Promise((resolve) => {
                    finishAppend = resolve;
                }));
                upgraded = override.appendUpgrade(media(high, 1));
                await appendsSettled();
            });

            it('bridges the hole its append leaves in the segment it replaces, so the level does not fall', async function () {
                ranges = [{ start: 0, end: 2.4 }, { start: 4, end: 6 }];
                expect(override._getRealBufferLengthInSeconds(0, 0.3)).to.equal(6);
                finishAppend({});
                await upgraded;
                expect(override._getRealBufferLengthInSeconds(0, 0.3)).to.equal(2.4);
            });

            it('bridges it up to where the buffer ended when the append began when nothing follows the segment', function () {
                ranges = [{ start: 0, end: 2.4 }];
                expect(override._getRealBufferLengthInSeconds(0, 0.3)).to.equal(6);
            });

            it('bridges nothing short of the segment it replaces', function () {
                ranges = [{ start: 0, end: 1 }, { start: 4, end: 6 }];
                expect(override._getRealBufferLengthInSeconds(0, 0.3)).to.equal(1);
            });

            it('tells the playhead clock the buffer ends where it ended before', function () {
                playheadClock.play(Date.now() / 1000, 0);
                const setEnd = sinon.spy(playheadClock, 'setEnd');
                ranges = [{ start: 0, end: 2.4 }, { start: 4, end: 6 }];
                override.updateBufferLevel();
                expect(setEnd.lastCall.args[1]).to.be.closeTo(6, 1e-9);
            });
        });
    });

    // reset

    describe('reset', function () {

        it('resets internal state and delegates to parent.reset()', function () {
            // Add some state first
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            mockParent.setMockBuffer.reset();

            override.reset(false, false);

            expect(mockParent.reset.calledOnceWith(false, false)).to.be.true; // jshint ignore:line
            // After reset, a non-trailing updateBufferLevel should not call setMockBuffer
            dashHandler.getIsTrailing.returns(false);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
        });

        it('resets mockBuffer to zero after accumulation', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 3.5 });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            mockParent.setMockBuffer.reset();

            override.reset(false, false);

            // Verify by accumulating again - value should start from zero, not from prior state
            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 3.9 });
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0.1, 1e-9);
        });
    });

    // _onMediaFragmentLoaded (init sandwich for quality overrides)

    describe('_onMediaFragmentLoaded', function () {

        it('appends non-override chunks through the parent appendToBuffer', async function () {
            const e = {
                chunk: { representation: { id: 'video_1000k' }, homeRepresentationId: null },
                request: {}
            };
            await override._onMediaFragmentLoaded(e);
            expect(mockParent.appendToBuffer.calledOnce).to.be.true; // jshint ignore:line
            expect(mockParent.appendToBuffer.firstCall.args[0]).to.equal(e.chunk);
            expect(mockParent.appendToBuffer.firstCall.args[1]).to.equal(e.request);
            expect(mockParent._onMediaFragmentLoaded.called).to.be.false; // jshint ignore:line
        });

        it('sandwiches quality override chunk with changeType() + init segments when both inits are cached', async function () {
            const alternateRep = { id: 'video_500k' };
            const homeRep = { id: 'video_1000k' };
            const alternateInit = { representation: alternateRep, bytes: new Uint8Array(10) };
            const homeInit = { representation: homeRep, bytes: new Uint8Array(20) };
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns(alternateInit);
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(homeInit);

            const chunk = {
                representation: alternateRep,
                homeRepresentationId: 'video_1000k'
            };
            const request = {};
            await override._onMediaFragmentLoaded({ chunk, request });

            // Sequence: changeType(alt), append(altInit), append(chunk, request), changeType(home), append(homeInit)
            expect(mockParent.changeType.callCount).to.equal(2);
            expect(mockParent.appendToBuffer.callCount).to.equal(3);

            expect(mockParent.changeType.getCall(0).args[0]).to.equal(alternateRep);
            expect(mockParent.changeType.getCall(0).calledBefore(mockParent.appendToBuffer.getCall(0))).to.be.true;

            expect(mockParent.appendToBuffer.getCall(0).args[0]).to.equal(alternateInit);
            expect(mockParent.appendToBuffer.getCall(1).args[0]).to.equal(chunk);
            expect(mockParent.appendToBuffer.getCall(1).args[1]).to.equal(request);

            expect(mockParent.changeType.getCall(1).args[0]).to.equal(homeRep);
            expect(mockParent.changeType.getCall(1).calledAfter(mockParent.appendToBuffer.getCall(1))).to.be.true;
            expect(mockParent.changeType.getCall(1).calledBefore(mockParent.appendToBuffer.getCall(2))).to.be.true;

            expect(mockParent.appendToBuffer.getCall(2).args[0]).to.equal(homeInit);
            expect(mockParent._onMediaFragmentLoaded.called).to.be.false; // jshint ignore:line
        });

        it('records the home representation as last initialized before appending the override media', async function () {
            const alternateRep = { id: 'video_500k' };
            const homeRep = { id: 'video_1000k' };
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns({ representation: alternateRep });
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns({ representation: homeRep });

            await override._onMediaFragmentLoaded({
                chunk: { representation: alternateRep, homeRepresentationId: 'video_1000k' },
                request: {}
            });

            expect(dodgeHandler.setLastInitializedRepresentation.calledOnceWith('video', 'video_1000k')).to.be.true; // jshint ignore:line

            // It has to land between the two appends. The alternate init append makes
            // StreamProcessor record the alternate representation and start the schedule
            // timer; a tick that arrives before the home init goes back in would read the
            // home representation as needing an init segment and replay its init cycles.
            expect(dodgeHandler.setLastInitializedRepresentation.getCall(0)
                .calledAfter(mockParent.appendToBuffer.getCall(0))).to.be.true; // jshint ignore:line
            expect(dodgeHandler.setLastInitializedRepresentation.getCall(0)
                .calledBefore(mockParent.appendToBuffer.getCall(1))).to.be.true; // jshint ignore:line
        });

        it('does not record a representation for a plain append that is not a quality override', async function () {
            await override._onMediaFragmentLoaded({
                chunk: { representation: { id: 'video_1000k' }, homeRepresentationId: null },
                request: {}
            });

            expect(dodgeHandler.setLastInitializedRepresentation.called).to.be.false; // jshint ignore:line
        });

        it('does not record a representation when the sandwich stalls on a missing init', async function () {
            mockParent.getInitChunkFromCache.returns(null);

            await override._onMediaFragmentLoaded({
                chunk: { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' },
                request: {}
            });

            expect(mockParent.appendToBuffer.called).to.be.false; // jshint ignore:line
            expect(dodgeHandler.setLastInitializedRepresentation.called).to.be.false; // jshint ignore:line
        });

        it('completes the sandwich when no Dodge handler is registered on the context', async function () {
            delete context._dodgeHandler;
            const alternateRep = { id: 'video_500k' };
            const homeRep = { id: 'video_1000k' };
            const alternateInit = { representation: alternateRep };
            const homeInit = { representation: homeRep };
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns(alternateInit);
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(homeInit);

            await override._onMediaFragmentLoaded({
                chunk: { representation: alternateRep, homeRepresentationId: 'video_1000k' },
                request: {}
            });

            expect(mockParent.appendToBuffer.callCount).to.equal(3);
            expect(mockParent.appendToBuffer.getCall(2).args[0]).to.equal(homeInit);
        });

        it('skips changeType calls when useChangeType is disabled in settings', async function () {
            const alternateRep = { id: 'video_500k' };
            const homeRep = { id: 'video_1000k' };
            const alternateInit = { representation: alternateRep };
            const homeInit = { representation: homeRep };
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns(alternateInit);
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(homeInit);

            const settings = Settings(context).getInstance();
            settings.update({ streaming: { buffer: { useChangeType: false } } });
            try {
                const mediaChunk = { representation: alternateRep, homeRepresentationId: 'video_1000k' };
                const request = {};
                await override._onMediaFragmentLoaded({ chunk: mediaChunk, request });
                expect(mockParent.changeType.called).to.be.false; // jshint ignore:line
                expect(mockParent.appendToBuffer.callCount).to.equal(3);
                expect(mockParent.appendToBuffer.getCall(0).args[0]).to.equal(alternateInit);
                expect(mockParent.appendToBuffer.getCall(1).args[0]).to.equal(mediaChunk);
                expect(mockParent.appendToBuffer.getCall(2).args[0]).to.equal(homeInit);
                expect(mockParent._onMediaFragmentLoaded.called).to.be.false; // jshint ignore:line
            } finally {
                settings.update({ streaming: { buffer: { useChangeType: true } } });
            }
        });

        it('skips changeType calls when capability is not supported', async function () {
            const alternateRep = { id: 'video_500k' };
            const homeRep = { id: 'video_1000k' };
            const alternateInit = { representation: alternateRep };
            const homeInit = { representation: homeRep };
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns(alternateInit);
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(homeInit);

            capabilities.supportsChangeType.returns(false);
            const mediaChunk = { representation: alternateRep, homeRepresentationId: 'video_1000k' };
            const request = {};
            await override._onMediaFragmentLoaded({ chunk: mediaChunk, request });
            expect(mockParent.changeType.called).to.be.false; // jshint ignore:line
            expect(mockParent.appendToBuffer.callCount).to.equal(3);
            expect(mockParent.appendToBuffer.getCall(0).args[0]).to.equal(alternateInit);
            expect(mockParent.appendToBuffer.getCall(1).args[0]).to.equal(mediaChunk);
            expect(mockParent.appendToBuffer.getCall(2).args[0]).to.equal(homeInit);
        });

        it('stalls when alternate init is not cached', async function () {
            const homeInit = { representation: { id: 'video_1000k' }, bytes: new Uint8Array(20) };
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns(null);
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(homeInit);

            await override._onMediaFragmentLoaded({
                chunk: { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' },
                request: {}
            });

            expect(mockParent.appendToBuffer.called).to.be.false; // jshint ignore:line
            expect(mockParent._onMediaFragmentLoaded.called).to.be.false; // jshint ignore:line
        });

        it('stalls when home init is not cached', async function () {
            const alternateInit = { representation: { id: 'video_500k' }, bytes: new Uint8Array(10) };
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns(alternateInit);
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(null);

            await override._onMediaFragmentLoaded({
                chunk: { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' },
                request: {}
            });

            expect(mockParent.appendToBuffer.called).to.be.false; // jshint ignore:line
            expect(mockParent._onMediaFragmentLoaded.called).to.be.false; // jshint ignore:line
        });

        it('stalls when both inits are not cached', async function () {
            await override._onMediaFragmentLoaded({
                chunk: { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' },
                request: {}
            });

            expect(mockParent.appendToBuffer.called).to.be.false; // jshint ignore:line
            expect(mockParent._onMediaFragmentLoaded.called).to.be.false; // jshint ignore:line
        });

        it('handles consecutive quality overrides correctly', async function () {
            const altRep = { id: 'video_500k' };
            const homeRep = { id: 'video_1000k' };
            const altInit = { representation: altRep, bytes: new Uint8Array(10) };
            const homeInit = { representation: homeRep, bytes: new Uint8Array(20) };
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns(altInit);
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(homeInit);

            await override._onMediaFragmentLoaded({
                chunk: { representation: altRep, homeRepresentationId: 'video_1000k' },
                request: {}
            });
            await override._onMediaFragmentLoaded({
                chunk: { representation: altRep, homeRepresentationId: 'video_1000k' },
                request: {}
            });

            expect(mockParent.changeType.callCount).to.equal(4);
            expect(mockParent.appendToBuffer.callCount).to.equal(6);
        });

        // Concurrent release. The event bus does not await handlers, so a flush
        // that releases more than one segment starts every handler back to back.

        function recordAppendOrder(order) {
            mockParent.appendToBuffer = function (chunk) {
                order.push('append:' + (chunk.label || chunk.name));
                // A real append settles on a later task, not immediately.
                return new Promise((resolve) => setTimeout(resolve, 0));
            };
            mockParent.changeType = function (representation) {
                order.push('changeType:' + representation.id);
                return Promise.resolve();
            };
            // Media no longer routes through the parent's handler. Recording it
            // anyway means a regression to it shows up as a wrong order string
            // rather than a missing append.
            mockParent._onMediaFragmentLoaded.callsFake(function (e) {
                order.push('parentAppend:' + e.chunk.name);
            });
        }

        function cacheInits() {
            const altRep = { id: 'video_500k' };
            const homeRep = { id: 'video_1000k' };
            mockParent.getInitChunkFromCache.withArgs('video_500k')
                .returns({ representation: altRep, bytes: new Uint8Array(10), label: 'altInit' });
            mockParent.getInitChunkFromCache.withArgs('video_1000k')
                .returns({ representation: homeRep, bytes: new Uint8Array(20), label: 'homeInit' });
            return { altRep, homeRep };
        }

        it('two overrides released together: each sandwich completes before the next begins', async function () {
            const { altRep } = cacheInits();
            const order = [];
            recordAppendOrder(order);

            const chunkA = { representation: altRep, homeRepresentationId: 'video_1000k', name: 'segA' };
            const chunkB = { representation: altRep, homeRepresentationId: 'video_1000k', name: 'segB' };

            const pA = override._onMediaFragmentLoaded({ chunk: chunkA, request: {} });
            const pB = override._onMediaFragmentLoaded({ chunk: chunkB, request: {} });
            await Promise.all([pA, pB]);

            expect(order.join(' > ')).to.equal([
                'changeType:video_500k', 'append:altInit', 'append:segA',
                'changeType:video_1000k', 'append:homeInit',
                'changeType:video_500k', 'append:altInit', 'append:segB',
                'changeType:video_1000k', 'append:homeInit'
            ].join(' > '));
        });

        it('override plus ordinary segment: the ordinary segment does not land inside the sandwich', async function () {
            const { altRep, homeRep } = cacheInits();
            const order = [];
            recordAppendOrder(order);

            const overrideChunk = { representation: altRep, homeRepresentationId: 'video_1000k', name: 'segA' };
            const plainChunk = { representation: homeRep, homeRepresentationId: null, name: 'segB' };

            const pA = override._onMediaFragmentLoaded({ chunk: overrideChunk, request: {} });
            const pB = override._onMediaFragmentLoaded({ chunk: plainChunk, request: {} });
            await Promise.all([pA, pB]);

            // segA was released first, so its whole sandwich precedes segB.
            expect(order.join(' > ')).to.equal([
                'changeType:video_500k', 'append:altInit', 'append:segA',
                'changeType:video_1000k', 'append:homeInit',
                'append:segB'
            ].join(' > '));
        });

        it('a failed sandwich does not stop the next release from being appended', async function () {
            const { altRep, homeRep } = cacheInits();
            const order = [];
            recordAppendOrder(order);
            const failing = mockParent.appendToBuffer;
            mockParent.appendToBuffer = function (chunk) {
                if (chunk.name === 'segA') {
                    return Promise.reject(new Error('append failed'));
                }
                return failing(chunk);
            };

            const chunkA = { representation: altRep, homeRepresentationId: 'video_1000k', name: 'segA' };
            const plainChunk = { representation: homeRep, homeRepresentationId: null, name: 'segB' };

            const pA = override._onMediaFragmentLoaded({ chunk: chunkA, request: {} });
            const pB = override._onMediaFragmentLoaded({ chunk: plainChunk, request: {} });
            await Promise.all([pA, pB]);

            expect(order).to.include('append:segB');
        });

        it('two ordinary segments released together: the second is not appended until the first settles', async function () {
            const homeRep = { id: 'video_1000k' };
            const order = [];
            let settleFirst;
            mockParent.appendToBuffer = function (chunk) {
                order.push('append:' + chunk.name);
                if (chunk.name === 'segA') {
                    return new Promise((resolve) => { settleFirst = resolve; });
                }
                return Promise.resolve();
            };

            const pA = override._onMediaFragmentLoaded({
                chunk: { representation: homeRep, homeRepresentationId: null, name: 'segA' },
                request: {}
            });
            const pB = override._onMediaFragmentLoaded({
                chunk: { representation: homeRep, homeRepresentationId: null, name: 'segB' },
                request: {}
            });

            // Drain the microtask queue: everything the chain can do without segA
            // settling has now happened.
            await new Promise((resolve) => setTimeout(resolve, 0));

            // segB must still be waiting. Two segments enqueued into the same
            // SourceBufferSink append window share a trace index, so both would be
            // credited with segA's buffer delta and the mock buffer would drift (PACE-6).
            expect(order).to.eql(['append:segA']);

            settleFirst();
            await Promise.all([pA, pB]);
            expect(order).to.eql(['append:segA', 'append:segB']);
        });
    });

    // _onInitFragmentLoaded + Dodge-owned alternate init cache

    describe('_onInitFragmentLoaded', function () {

        it('delegates to parent for home init (no homeRepresentationId)', async function () {
            const e = { chunk: { representation: { id: 'video_1000k' }, homeRepresentationId: null } };
            await override._onInitFragmentLoaded(e);
            expect(mockParent._onInitFragmentLoaded.calledOnce).to.be.true; // jshint ignore:line
            expect(mockParent._onInitFragmentLoaded.firstCall.args[0]).to.equal(e);
        });

        it('alternate init is cached locally and does not delegate to parent', function () {
            const chunk = { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' };
            override._onInitFragmentLoaded({ chunk });
            expect(mockParent._onInitFragmentLoaded.called).to.be.false; // jshint ignore:line
        });

        it('home init is both cached locally and delegated to parent', async function () {
            const homeChunk = { representation: { id: 'video_1000k' }, homeRepresentationId: null };
            await override._onInitFragmentLoaded({ chunk: homeChunk });
            expect(mockParent._onInitFragmentLoaded.calledOnce).to.be.true; // jshint ignore:line
        });

        it('sandwich retrieves alternate init from the local cache (parent cache never consulted for alt)', async function () {
            const alternateInit = { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k', bytes: new Uint8Array(10) };
            const homeInit = { representation: { id: 'video_1000k' }, bytes: new Uint8Array(20) };
            // Only home is in the parent cache. Local cache is primed by _onInitFragmentLoaded.
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns(null);
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(homeInit);

            override._onInitFragmentLoaded({ chunk: alternateInit });

            const mediaChunk = { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' };
            await override._onMediaFragmentLoaded({ chunk: mediaChunk, request: {} });

            expect(mockParent.appendToBuffer.callCount).to.equal(3);
            expect(mockParent.appendToBuffer.getCall(0).args[0]).to.equal(alternateInit);
            expect(mockParent.appendToBuffer.getCall(1).args[0]).to.equal(mediaChunk);
            expect(mockParent.appendToBuffer.getCall(2).args[0]).to.equal(homeInit);
        });

        it('local cache does not depend on streaming.cacheInitSegments - sandwich succeeds regardless', async function () {
            // No Settings object is involved here; the local cache is unconditional.
            const alternateInit = { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k', bytes: new Uint8Array(5) };
            const homeInit = { representation: { id: 'video_1000k' }, bytes: new Uint8Array(8) };
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(homeInit);

            override._onInitFragmentLoaded({ chunk: alternateInit });

            await override._onMediaFragmentLoaded({
                chunk: { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' },
                request: {}
            });

            expect(mockParent.appendToBuffer.callCount).to.equal(3);
        });

        it('a quality override segment queued before a home representation switch is still appended', async function () {
            const alternateInit = { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' };
            const homeInit = { representation: { id: 'video_1000k' } };
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns(null);
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(homeInit);

            override._onInitFragmentLoaded({ chunk: alternateInit });

            EventBus(context).getInstance().trigger(MediaPlayerEvents.QUALITY_CHANGE_REQUESTED, { mediaType: 'video' });

            const mediaChunk = { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' };
            await override._onMediaFragmentLoaded({ chunk: mediaChunk, request: {} });

            expect(mockParent.appendToBuffer.callCount).to.equal(3);
            expect(mockParent.appendToBuffer.getCall(1).args[0]).to.equal(mediaChunk);
        });

        it('a cached alternate init stays usable across repeated home representation switches', async function () {
            const alternateInit = { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' };
            const homeInit = { representation: { id: 'video_1000k' } };
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns(null);
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(homeInit);

            override._onInitFragmentLoaded({ chunk: alternateInit });

            const bus = EventBus(context).getInstance();
            bus.trigger(MediaPlayerEvents.QUALITY_CHANGE_REQUESTED, { mediaType: 'video' });
            bus.trigger(MediaPlayerEvents.QUALITY_CHANGE_REQUESTED, { mediaType: 'video' });

            await override._onMediaFragmentLoaded({
                chunk: { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' },
                request: {}
            });

            expect(mockParent.appendToBuffer.callCount).to.equal(3);
        });

        it('reset clears the local cache', async function () {
            const alternateInit = { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' };
            const homeInit = { representation: { id: 'video_1000k' } };
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(homeInit);

            override._onInitFragmentLoaded({ chunk: alternateInit });
            override.reset();

            await override._onMediaFragmentLoaded({
                chunk: { representation: { id: 'video_500k' }, homeRepresentationId: 'video_1000k' },
                request: {}
            });

            expect(mockParent.appendToBuffer.called).to.be.false; // jshint ignore:line
        });
    });

    // Init appends are serialized with media appends

    describe('init append serialization', function () {

        // SourceBufferSink drains its appendQueue in enqueue order, so whichever
        // path enqueues first reaches the SourceBuffer first. Media appends are
        // chained; if init appends are not, an init released while the chain is
        // still draining jumps ahead of media that belongs before it, and that
        // media is then parsed under the wrong initialization segment.
        function recordOrder(order) {
            mockParent.appendToBuffer = function (chunk) {
                order.push('append:' + (chunk.label || chunk.name));
                return new Promise((resolve) => setTimeout(resolve, 0));
            };
            mockParent.changeType = function (representation) {
                order.push('changeType:' + representation.id);
                return Promise.resolve();
            };
            // Tripwire: see recordAppendOrder above.
            mockParent._onMediaFragmentLoaded.callsFake(function (e) {
                order.push('parentMedia:' + e.chunk.name);
            });
            mockParent._onInitFragmentLoaded.callsFake(function (e) {
                order.push('parentInit:' + e.chunk.label);
            });
        }

        const homeRep = { id: 'video_1000k' };
        const altRep = { id: 'video_500k' };

        it('an init released while a media append is in flight lands after it', async function () {
            const order = [];
            recordOrder(order);

            const media = { representation: homeRep, homeRepresentationId: null, name: 'segA' };
            const init = { representation: homeRep, homeRepresentationId: null, label: 'init2' };

            const pMedia = override._onMediaFragmentLoaded({ chunk: media, request: {} });
            const pInit = override._onInitFragmentLoaded({ chunk: init });
            await Promise.all([pMedia, pInit]);

            expect(order.join(' > ')).to.equal('append:segA > parentInit:init2');
        });

        it('an init released mid-sandwich does not land inside it', async function () {
            const order = [];
            recordOrder(order);
            mockParent.getInitChunkFromCache.withArgs('video_500k')
                .returns({ representation: altRep, label: 'altInit' });
            mockParent.getInitChunkFromCache.withArgs('video_1000k')
                .returns({ representation: homeRep, label: 'homeInit' });

            const overrideChunk = { representation: altRep, homeRepresentationId: 'video_1000k', name: 'segA' };
            // A third representation, so the release cannot change which home init
            // the sandwich resolves and the assertion is purely about ordering.
            const init = { representation: { id: 'video_2000k' }, homeRepresentationId: null, label: 'init2' };

            const pMedia = override._onMediaFragmentLoaded({ chunk: overrideChunk, request: {} });
            const pInit = override._onInitFragmentLoaded({ chunk: init });
            await Promise.all([pMedia, pInit]);

            expect(order.join(' > ')).to.equal([
                'changeType:video_500k', 'append:altInit', 'append:segA',
                'changeType:video_1000k', 'append:homeInit',
                'parentInit:init2'
            ].join(' > '));
        });

        it('an init released on an idle chain still appends', async function () {
            const order = [];
            recordOrder(order);

            await override._onInitFragmentLoaded({
                chunk: { representation: homeRep, homeRepresentationId: null, label: 'init1' }
            });

            expect(order.join(' > ')).to.equal('parentInit:init1');
        });

        it('an alternate init is cached without appending, and does not stall the chain', async function () {
            const order = [];
            recordOrder(order);

            override._onInitFragmentLoaded({
                chunk: { representation: altRep, homeRepresentationId: 'video_1000k', label: 'altInit' }
            });
            await override._onMediaFragmentLoaded({
                chunk: { representation: homeRep, homeRepresentationId: null, name: 'segA' },
                request: {}
            });

            expect(order.join(' > ')).to.equal('append:segA');
        });
    });

    // ************************************************************************
    // BUFFERING COMPLETION DURING THE TRAILING PHASE
    // ************************************************************************

    describe('getIsBufferingCompleted', function () {

        // Drive the override the way BufferController._onAppended does: it calls
        // updateBufferLevel() before it calls _checkIfBufferingCompleted(), so a
        // trailing phase that has started has always been observed by then.
        function enterTrailing() {
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
        }

        it('reports the parent answer verbatim when the defense never trails', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            expect(override.getIsBufferingCompleted()).to.be.true; // jshint ignore:line

            mockParent.getIsBufferingCompleted.returns(false);
            expect(override.getIsBufferingCompleted()).to.be.false; // jshint ignore:line
        });

        it('hides the parent completion while the trailing phase is running', function () {
            // The period buffers to its end as soon as the last content segment is
            // appended, so the parent completes while the padding cycles still have
            // to go out. ScheduleController.startScheduleTimer() refuses to arm on a
            // completed buffer, which would end the phase before it started.
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();
            expect(override.getIsBufferingCompleted()).to.be.false; // jshint ignore:line
        });

        it('keeps hiding it after the last trailing cycle is requested, while its response is in flight', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();

            // getIsTrailing() goes false when the last cycle is requested, not when
            // its response lands.
            dashHandler.getIsTrailing.returns(false);
            expect(override.getIsBufferingCompleted()).to.be.false; // jshint ignore:line
        });

        it('reports the parent answer once the final trailing padding has landed', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });

            expect(override.getIsBufferingCompleted()).to.be.true; // jshint ignore:line
        });

        it('the trailing phase reads as open from its start until the stream leaves it', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            expect(override.isTrailingPhaseOpen()).to.be.false; // jshint ignore:line
            enterTrailing();
            expect(override.isTrailingPhaseOpen()).to.be.true; // jshint ignore:line
            dashHandler.getIsTrailing.returns(false); // last cycle requested, response in flight
            expect(override.isTrailingPhaseOpen()).to.be.true; // jshint ignore:line
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            expect(override.isTrailingPhaseOpen()).to.be.true; // jshint ignore:line
        });

        it('reset() closes the trailing phase', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.reset();
            expect(override.isTrailingPhaseOpen()).to.be.false; // jshint ignore:line
        });

        it('a content cycle after the release closes the trailing phase', function () {
            // A seek back into content after the phase completed: gap jumping is
            // vanilla again from here, and the phase reopens when trailing resumes.
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            dashHandler.hasUnrequestedCycles.returns(true); // the seek resumes in content
            override.onBufferCycleLoaded({ representation: { segmentDuration: 4 }, actualDuration: 4 });
            expect(override.isTrailingPhaseOpen()).to.be.false; // jshint ignore:line
        });

        it('a non-trailing padding after the release closes the trailing phase', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({ trail: false, buffer: false, representation: { segmentDuration: 4 } });
            expect(override.isTrailingPhaseOpen()).to.be.false; // jshint ignore:line
        });

        it('a seek out of the phase before the release keeps it open while the deferral stands', function () {
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);
            override.onPaddingLoaded({ trail: false, buffer: false, representation: { segmentDuration: 4 } });
            expect(override.isTrailingPhaseOpen()).to.be.true; // jshint ignore:line
        });

        it('a seek out of the trailing phase does not lift the deferral', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();

            // A seek back into content leaves the trailing phase without finishing
            // the cycles. Reporting completion here would end the stream early.
            dashHandler.getIsTrailing.returns(false);
            override.onPaddingLoaded({ trail: false, buffer: false, representation: { segmentDuration: 4 } });

            expect(override.getIsBufferingCompleted()).to.be.false; // jshint ignore:line
        });

        it('reset() clears the deferral a finished trailing phase left behind', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);
            expect(override.getIsBufferingCompleted()).to.be.false; // jshint ignore:line

            override.reset();

            expect(override.getIsBufferingCompleted()).to.be.true; // jshint ignore:line
        });
    });

    describe('onPaddingLoaded releasing the deferred completion', function () {

        function enterTrailing() {
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
        }

        it('releases the parent completion on the final trailing padding so the stream can end', function () {
            // BufferController._checkIfBufferingCompleted is one-shot on its own
            // private flag, so nothing fires BUFFERING_COMPLETED a second time.
            // Without this release Stream never re-evaluates and the media source
            // is never ended.
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });

            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
        });

        it('does not release on a trailing padding that is not the last one', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });

            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
        });

        it('does not release when the parent never completed buffering', function () {
            mockParent.getIsBufferingCompleted.returns(false);
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });

            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
        });

        it('releases only once even if further trailing padding arrives', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });

            expect(mockParent.setIsBufferingCompleted.calledOnce).to.be.true; // jshint ignore:line
        });

        it('defers again when a second trailing phase begins after the first one finished', function () {
            // A seek backward out of a finished stream replays the cycles, and
            // the defense reaches its trailing padding a second time. The
            // deferral has to arm again or the second phase is the broken case
            // this whole mechanism exists to prevent.
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            expect(override.getIsBufferingCompleted()).to.be.true; // jshint ignore:line

            enterTrailing();
            dashHandler.getIsTrailing.returns(false);

            expect(override.getIsBufferingCompleted()).to.be.false; // jshint ignore:line
        });

        it('releases again at the end of a second trailing phase so the stream can still end', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });

            enterTrailing();
            dashHandler.getIsTrailing.returns(false);
            mockParent.setIsBufferingCompleted.resetHistory();

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });

            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
        });

        it('does not release when the defense never trailed at all', function () {
            mockParent.getIsBufferingCompleted.returns(true);

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });

            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
        });
    });

    describe('completion held while cycles remain unrequested', function () {

        const content = { representation: { segmentDuration: 2 }, actualDuration: 2 };

        it('hides the parent completion while the handler has unrequested cycles', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            dashHandler.hasUnrequestedCycles.returns(true);
            expect(override.getIsBufferingCompleted()).to.be.false; // jshint ignore:line
        });

        it('does not release on a content cycle while cycles still remain', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.getIsBufferingCompleted();

            override.onBufferCycleLoaded(content);

            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
        });

        it('releases the parent completion on the content cycle that arrives after the last request', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.getIsBufferingCompleted();

            dashHandler.hasUnrequestedCycles.returns(false);
            override.onBufferCycleLoaded(content);

            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
            expect(override.getIsBufferingCompleted()).to.be.true; // jshint ignore:line
        });

        it('keeps hiding it after the last request until that response arrives', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.getIsBufferingCompleted();

            dashHandler.hasUnrequestedCycles.returns(false);
            expect(override.getIsBufferingCompleted()).to.be.false; // jshint ignore:line
        });

        it('releases only once', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.getIsBufferingCompleted();
            dashHandler.hasUnrequestedCycles.returns(false);

            override.onBufferCycleLoaded(content);
            override.onBufferCycleLoaded(content);

            expect(mockParent.setIsBufferingCompleted.calledOnce).to.be.true; // jshint ignore:line
        });

        it('does not release when nothing was hidden', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            override.onBufferCycleLoaded(content);
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
        });

        it('releases on a non-trailing padding cycle that arrives after the last request', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.getIsBufferingCompleted();
            dashHandler.hasUnrequestedCycles.returns(false);

            override.onPaddingLoaded({ trail: false, buffer: true, representation: { segmentDuration: 2 } });

            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
        });

        it('does not open the trailing phase, so gap handling stays vanilla', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.getIsBufferingCompleted();
            expect(override.isTrailingPhaseOpen()).to.be.false; // jshint ignore:line

            dashHandler.hasUnrequestedCycles.returns(false);
            override.onBufferCycleLoaded(content);
            expect(override.isTrailingPhaseOpen()).to.be.false; // jshint ignore:line
        });

        it('leaves the completion to the trailing deferral, which releases it once at the final padding', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.getIsBufferingCompleted();

            // The last content segment lands with the trailing block still to go.
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            override.onBufferCycleLoaded(content);
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line

            dashHandler.getIsTrailing.returns(false);
            dashHandler.hasUnrequestedCycles.returns(false);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 2 }
            });

            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
            expect(override.getIsBufferingCompleted()).to.be.true; // jshint ignore:line
        });

        it('reset() clears the hold', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.getIsBufferingCompleted();
            dashHandler.hasUnrequestedCycles.returns(false);

            override.reset();

            expect(override.getIsBufferingCompleted()).to.be.true; // jshint ignore:line
        });
    });

    describe('merged into the real BufferController through FactoryMaker', function () {
        let merged, mergedContext;

        beforeEach(function () {
            mergedContext = createDodgeContext();
            Debug(mergedContext).getInstance();
            mergedContext._dodgeHandler = dodgeHandler;
            FactoryMaker.extend('BufferController', DodgeBufferControllerOverride, true, mergedContext);
            merged = BufferController(mergedContext).create({
                streamInfo: { id: 'DUMMY_STREAM-01' },
                type: 'video',
                dashHandler,
                // The parent's own buffer-level code runs too, so it needs the full mock.
                playbackController: Object.assign(new PlaybackControllerMock(),
                    { getTime: playbackController.getTime }),
                capabilities,
                dashMetrics: new DashMetricsMock(),
                errHandler: new ErrorHandlerMock(),
                streamController: new StreamControllerMock(),
                mediaController: new MediaControllerMock(),
                adapter: new AdapterMock(),
                textController: new TextControllerMock(),
                abrController: new AbrControllerMock(),
                representationController: new RepresentationControllerMock(),
                mediaPlayerModel: new MediaPlayerModelMock(),
                settings: Settings(mergedContext).getInstance(),
            });
        });

        afterEach(function () {
            merged.reset();
        });

        it('every method the override returns is installed on the merged instance', function () {
            for (const name of Object.keys(override)) {
                expect(merged[name], name).to.be.a('function');
            }
        });

        function mergedStates(run) {
            const states = [];
            const listener = {};
            const record = (e) => states.push(e.playheadState === undefined ? e.state : e.playheadState);
            const bus = EventBus(mergedContext).getInstance();
            bus.on(Events.BUFFER_LEVEL_STATE_CHANGED, record, listener);
            try {
                run();
            } finally {
                bus.off(Events.BUFFER_LEVEL_STATE_CHANGED, record, listener);
            }
            return states;
        }

        it('a defended stream\'s playhead stalls when its video runs out, whatever its mock buffer holds outside the trailing phase', function () {
            dashHandler.getIsDefended = sinon.stub().returns(true);
            const states = mergedStates(() => merged.onBufferCycleLoaded({
                representation: { segmentDuration: 2 },
                actualDuration: 0.5
            }));
            expect(states).to.deep.equal([MetricsConstants.BUFFER_EMPTY]);
        });

        it('a defended stream\'s ABR state follows the level the scheduler reads while its playhead stalls on real media', function () {
            dashHandler.getIsDefended = sinon.stub().returns(true);
            const seen = [];
            const listener = {};
            const record = (e) => seen.push([e.state, e.playheadState]);
            const bus = EventBus(mergedContext).getInstance();
            bus.on(Events.BUFFER_LEVEL_STATE_CHANGED, record, listener);
            try {
                merged.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 0.5 });
            } finally {
                bus.off(Events.BUFFER_LEVEL_STATE_CHANGED, record, listener);
            }
            expect(seen).to.deep.equal([[MetricsConstants.BUFFER_LOADED, MetricsConstants.BUFFER_EMPTY]]);
        });

        it('in the trailing phase the padding past the end of the content holds a stall off', function () {
            dashHandler.getIsTrailing.returns(true);
            const states = mergedStates(() => {
                merged.onPaddingLoaded({
                    trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
                });
                merged.updateBufferLevel();
            });
            expect(states).to.deep.equal([MetricsConstants.BUFFER_LOADED]);
        });

        it('the merged instance answers isTrailingPhaseOpen from the override', function () {
            expect(merged.isTrailingPhaseOpen()).to.be.false; // jshint ignore:line
            dashHandler.getIsTrailing.returns(true);
            merged.updateBufferLevel();
            dashHandler.getIsTrailing.returns(false); // last cycle requested, response in flight
            expect(merged.isTrailingPhaseOpen()).to.be.true; // jshint ignore:line
            merged.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            expect(merged.isTrailingPhaseOpen()).to.be.true; // jshint ignore:line
        });
    });
});
