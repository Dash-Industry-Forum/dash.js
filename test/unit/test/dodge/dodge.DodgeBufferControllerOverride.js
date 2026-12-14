import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import DodgeBufferControllerOverride from '../../../../src/dodge/overrides/DodgeBufferControllerOverride.js';
import { createPlayheadClock } from '../../../../src/dodge/playback/PlayheadClock.js';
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
import SourceBufferSink from '../../../../src/streaming/SourceBufferSink.js';
import RepresentationControllerMock from '../../mocks/RepresentationControllerMock.js';

import sinon from 'sinon';
import { expect } from 'chai';

// dash.js's getRangeAt over `ranges`, pairs of start and end: the first range that holds `time` or starts within the
// tolerance of it, on either side, so one that ends before `time` too, with the ranges that follow it within the
// tolerance; 0.15 s where the tolerance is NaN.
function rangeAtIn(ranges, time, tolerance) {
    const toleranceInSeconds = !isNaN(tolerance) ? tolerance : 0.15;
    let found = null;
    for (const [start, end] of ranges) {
        if (!found && ((time >= start && time < end) || Math.abs(start - time) <= toleranceInSeconds)) {
            found = { start, end };
        } else if (found && start - found.end <= toleranceInSeconds) {
            found.end = end;
        } else if (found) {
            break;
        }
    }
    return found;
}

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
            _getReportedLevelInSeconds: (levelInSeconds) => levelInSeconds,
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
            prepareForReplacementTrackSwitch: sinon.stub().resolves(),
            prepareForForceReplacementQualitySwitch: sinon.stub().resolves(),
            hasBufferAtTime: sinon.stub().returns(false),
            _getRealBufferLengthInSeconds: sinon.stub().returns(0),
            _handleAppendedError: sinon.stub(),
            getMediaSource: sinon.stub().returns(null),
            getAllRangesWithSafetyFactor: sinon.stub().returns([{ start: 0, end: 1 }]),
            // A BufferController with no SourceBuffer yet.
            getBuffer: sinon.stub().returns(null),
            getRangeAt: sinon.stub().returns(null),
        };

        dashHandler = {
            getIsDefended: sinon.stub().returns(false),
            getIsTrailing: sinon.stub().returns(false),
            hasUnrequestedCycles: sinon.stub().returns(false),
            isPastFinishedPlan: sinon.stub().returns(false),
            isDefendedPlanFinished: sinon.stub().returns(false),
        };

        // The playhead clock runs on the wall clock and the level is measured
        // against the real playhead as well, so tests control both: Date through
        // a fake clock, the playhead through getTime().
        clock = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date'] });
        playbackController = {
            getTime: sinon.stub().returns(100),
            isPaused: sinon.stub().returns(false),
            getPlaybackStalled: sinon.stub().returns(false),
            getPlaybackRate: sinon.stub().returns(1),
            getLowLatencyModeEnabled: sinon.stub().returns(false),
            getStreamController: sinon.stub().returns(null),
        };

        capabilities = {
            supportsChangeType: sinon.stub().returns(true),
        };

        // Reached the way the other Dodge overrides reach it, off the context the
        // player registered it on.
        dodgeHandler = {
            setLastInitializedRepresentation: sinon.stub(),
            // No playhead clock: playback has not started, or no defense covers the source.
            getPlayheadClock: sinon.stub().returns(null),
            getClockStartInSeconds: sinon.stub().returns(NaN),
            getViewerSeekFrom: sinon.stub().returns(NaN),
            isDefendedRepresentation: sinon.stub().returns(false),
            getElementBufferedRanges: sinon.stub().returns(null),
            markPlaybackAtPlanEnd: sinon.stub(),
        };
        context._dodgeHandler = dodgeHandler;

        override = DodgeBufferControllerOverride.call(
            { context, parent: mockParent, factory: {} },
            { dashHandler, playbackController, capabilities, type: 'video', settings: Settings(context).getInstance(),
                streamInfo: { id: 'stream-1' } }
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

    // PACE-6: a stream's first release sets the variance from where its media ends against its nominal end. Nothing
    // of the stream's own lies before it: a period's streams are created afresh where it starts and at a seek of the
    // viewer's into it, and what is buffered before the first segment, if anything, is another period's.
    describe('the first release of a stream', function () {
        // A 4 s segment starting nominally at `startTime`, whose append added `actualDuration` to the buffer.
        const released = (startTime, actualDuration) => ({ representation: { segmentDuration: 4 }, actualDuration,
            request: { startTime, duration: 4, buffer: true } });

        beforeEach(function () {
            mockParent.getRangeAt = sinon.stub().returns(null);
        });

        // A seek back into the first of two periods: the period's streams start afresh at the target, and a member
        // whose first segment there ends a hole late (its media 12.2 to 16.2 s) holds the hole as variance, not as
        // level: counted from the segment's own length it held none, and the member's level stayed 0.2 s high.
        it('sets the variance from its media\'s end against its nominal end', function () {
            mockParent.getRangeAt.withArgs(14).returns({ start: 12.2, end: 16.2 });
            override.onBufferCycleLoaded(released(12, 4));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.2, 1e-9);
        });

        // A period's first segment where the earlier period's media reaches its start, and where it does not (a member
        // whose earlier period is shorter, its padding in place of media): the append grows the buffered time by
        // different amounts, as a gap the gap controller jumps counts as buffered and the frames an append window
        // drops at the period's start do not, but the segment's media ends at the same place.
        it('gives the same variance whether or not media before it reaches its start', function () {
            mockParent.getRangeAt.withArgs(34).returns({ start: 0, end: 36 });
            override.onBufferCycleLoaded(released(32, 4.0107));
            const contiguous = mockParent.setMockBuffer.lastCall.args[0];
            override.reset();
            mockParent.getRangeAt.withArgs(34).returns({ start: 32.0107, end: 36 });
            override.onBufferCycleLoaded(released(32, 3.9893));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(contiguous, 1e-9);
            expect(contiguous).to.be.closeTo(0, 1e-9);
        });

        it('later releases accumulate', function () {
            mockParent.getRangeAt.withArgs(14).returns({ start: 12.2, end: 16.2 });
            override.onBufferCycleLoaded(released(12, 4));
            override.onBufferCycleLoaded(released(16, 3.8));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0, 1e-9);
        });

        // A period's streams are created afresh at a seek of the viewer's into it: one into its last segment requests
        // that segment's last cycle, and with it begins the trailing phase, so its first trailing padding can be
        // credited before that segment's append has ended.
        it('keeps a trailing credit given before it has appended', function () {
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            override.onPaddingLoaded({ trail: true, buffer: true, trailingIndex: 0,
                representation: { segmentDuration: 4 } });
            mockParent.getRangeAt.withArgs(34).returns({ start: 32, end: 35.9 });
            override.onBufferCycleLoaded(released(32, 3.9));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(4.1, 1e-9);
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

        // A release whose append was under way at the seek ends after the clear: its media is what the clear takes
        // out, so it banks nothing and leaves the first release after the seek to set the variance from where its own
        // media ends. Used up there, a member whose segments' pictures begin a frame after their decode time (B-frames
        // reordered) banked that frame after the seek, and its level and the playhead clock's end moved by it.
        it('a release whose append ends after it leaves the first release after it to set the variance', function () {
            const media = (index, startTime) => ({
                chunk: { index, start: startTime, endFragment: true, segmentType: 'MediaSegment', bytes: new ArrayBuffer(8),
                    representation: { id: 'video_1000k', segmentDuration: 4 }, homeRepresentationId: null },
                request: { index, startTime, duration: 4, buffer: true }
            });
            // As BufferController merged with the override calls it, through its instance.
            mockParent.onBufferCycleLoaded = (e) => override.onBufferCycleLoaded(e);
            const before = media(5, 20);
            mockParent.getRangeAt.withArgs(22).returns({ start: 20.0613, end: 24.06 });
            override._onMediaFragmentLoaded(before);
            override.prepareForPlaybackSeek();
            override._onAppendEnded({ chunk: before.chunk, request: before.request, trace: [20.0613, 24.06] });
            const after = media(8, 32);
            mockParent.getRangeAt.withArgs(34).returns({ start: 32.0613, end: 36.06 });
            override._onAppendEnded({ chunk: after.chunk, request: after.request, trace: [32.0613, 36.06] });
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.06, 1e-9);
        });

        it('a release whose media starts late after it banks where its media ends', function () {
            override.prepareForPlaybackSeek();
            mockParent.getRangeAt.withArgs(26).returns({ start: 24.2, end: 28.2 });
            override.onBufferCycleLoaded(released(24, 4));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.2, 1e-9);
        });

        // The level the scheduler and ABR read leaves it out as the end the playhead clock is told does: a resume in
        // trailing padding brings no release of content to set it afresh, and it stayed in a shorter member's level to
        // the end of the period, where a longer member's first release had set its own.
        it('the level leaves out the variance banked for the media it cleared until the first release', function () {
            override.onBufferCycleLoaded(released(24, 4.2));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.2, 1e-9);
            override.prepareForPlaybackSeek();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0, 1e-9);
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

        // The trailing phase begins when the last content cycle is requested, so after a seek into the last segments
        // the first trailing padding can be credited before the last segment's append has ended. The release sets the
        // variance afresh and keeps that credit, whichever comes first: dropped, the trailing index stayed credited and
        // was never counted again, and the member's level and the end of its plan fell a segment short of a
        // set-mate's whose append had ended first.
        it('a trailing credit given before the first release after it has appended stays in the level', function () {
            const padding = (trailingIndex) => ({ trail: true, buffer: true, trailingIndex,
                representation: { segmentDuration: 4 } });
            override.onBufferCycleLoaded(released(24, 4.2));
            override.prepareForPlaybackSeek();
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            override.onPaddingLoaded(padding(0));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(4, 1e-9);
            mockParent.getRangeAt.withArgs(34).returns({ start: 32, end: 35.9 });
            override.onBufferCycleLoaded(released(32, 3.9));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(4.1, 1e-9);
            override.onPaddingLoaded(padding(1));
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(8.1, 1e-9);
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
    // A switch that replaces the buffer clears it, as a seek to where nothing is buffered does, and dash.js asks for
    // media at the playhead: the variance banked describes media the replacement cleared, a release still being
    // appended adds nothing, and the stream leaves a trailing phase.
    ['prepareForReplacementTrackSwitch', 'prepareForForceReplacementQualitySwitch'].forEach((method) => {
        describe(method + ', a switch that replaces the buffer', function () {

            beforeEach(function () {
                mockParent[method] = sinon.stub().resolves();
                override = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video', settings: Settings(context).getInstance() }
                );
            });

            it('delegates to the parent', async function () {
                await override[method]({ id: 'new' }, { id: 'old' });
                expect(mockParent[method].calledOnce).to.be.true; // jshint ignore:line
            });

            it('takes the trailing credit out of the level', function () {
                dashHandler.getIsTrailing.returns(true);
                override.onPaddingLoaded({
                    trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
                });
                override.updateBufferLevel();
                override[method]({ id: 'new' }, { id: 'old' });
                expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(0);
            });

            // It clears the media as a seek of the viewer's to where nothing is buffered does, and resumes at the
            // playhead clock (SW-9). The clock stands from the switch, a moment every member shares, until the media
            // the plan resumed for is in, as a player without holes stalls at the buffer the switch cleared. It ran on
            // while the media the clear removes was still at the element, until a moment each member's own removal set.
            it('stands the playhead clock from the switch until the media the plan resumed for is in', async function () {
                const playheadClock = createPlayheadClock();
                dodgeHandler.getPlayheadClock = () => playheadClock;
                dashHandler.getIsDefended = sinon.stub().returns(true);
                mockParent.getRangeAt = sinon.stub().returns({ start: 0, end: 130 });
                playheadClock.play(Date.now() / 1000, 100);
                override.updateBufferLevel();
                const cleared = override[method]({ id: 'new' }, { id: 'old' });
                override.updateBufferLevel();
                clock.tick(2000);
                expect(playheadClock.getTime(Date.now() / 1000)).to.be.closeTo(100, 1e-6);
                await cleared;
                mockParent.getRangeAt.returns({ start: 100, end: 102 });
                override.updateBufferLevel();
                clock.tick(1000);
                expect(playheadClock.getTime(Date.now() / 1000)).to.be.closeTo(101, 1e-6);
            });

            // The switch resumes at the clock, seconds ahead of the real playhead after stalls, and the level counts
            // the media the plan sends from there, as the end the clock is told does. Nothing is buffered at the real
            // playhead, which stalls until the gap controller takes it to that media, rather than play on with the
            // other media type: the stall level counts what is buffered there.
            it('counts the media at the clock in the level and none in the stall level', function () {
                const playheadClock = createPlayheadClock();
                dodgeHandler.getPlayheadClock = () => playheadClock;
                dashHandler.getIsDefended = sinon.stub().returns(true);
                mockParent.getRangeAt = sinon.stub().returns({ start: 0, end: 130 });
                playheadClock.play(Date.now() / 1000, 100);
                override.updateBufferLevel();
                clock.tick(3000);
                override[method]({ id: 'new' }, { id: 'old' });
                mockParent.getRangeAt.returns(null);
                override.updateBufferLevel();
                expect(override._getRealLengthForLevelInSeconds(100, 1.5, 0)).to.be.closeTo(3, 1e-6);
                expect(override._getRealBufferLengthInSeconds(100, 1.5)).to.equal(0);
            });

            // The plan resumes at the playhead clock (SW-9), which a member's own holes and stalls can have put more
            // than a segment ahead of its real playhead. dash.js moves the element to the new media only where it
            // begins within a segment of the target it is given (BufferController._adjustSeekTarget), the real
            // playhead, and the element stood where nothing is buffered for good.
            describe('the seek target dash.js gives', function () {
                let playheadClock;

                beforeEach(function () {
                    playheadClock = createPlayheadClock();
                    dodgeHandler.getPlayheadClock = () => playheadClock;
                    dashHandler.getIsDefended = sinon.stub().returns(true);
                    // The override keeps dash.js's method from before FactoryMaker's merge, as dash.js registers it.
                    mockParent.setSeekTarget = sinon.stub();
                    mockParent.prepareForPlaybackSeek = sinon.stub().resolves();
                    mockParent.getRangeAt = sinon.stub().returns({ start: 0, end: 130 });
                    override = DodgeBufferControllerOverride.call(
                        { context, parent: mockParent, factory: {} },
                        { dashHandler, playbackController, capabilities, type: 'video', settings: Settings(context).getInstance() }
                    );
                    playheadClock.play(Date.now() / 1000, 100);
                    override.updateBufferLevel();
                });

                it('is the playhead clock where the clock is ahead of the real playhead', function () {
                    clock.tick(3000);
                    override[method]({ id: 'new' }, { id: 'old' });
                    override.setSeekTarget(100.2);
                    expect(mockParent.setSeekTarget.lastCall.args[0]).to.be.closeTo(103, 1e-6);
                });

                it('is the real playhead where the clock is not ahead of it', function () {
                    override[method]({ id: 'new' }, { id: 'old' });
                    override.setSeekTarget(100.2);
                    expect(mockParent.setSeekTarget.lastCall.args[0]).to.equal(100.2);
                });

                it('is a later target as dash.js gives it', function () {
                    clock.tick(3000);
                    override[method]({ id: 'new' }, { id: 'old' });
                    override.setSeekTarget(100.2);
                    override.setSeekTarget(101);
                    expect(mockParent.setSeekTarget.lastCall.args[0]).to.equal(101);
                });

                it('is a seek of the viewer\'s target as dash.js gives it, the seek taking the resume over', function () {
                    clock.tick(3000);
                    override[method]({ id: 'new' }, { id: 'old' });
                    override.prepareForPlaybackSeek();
                    override.setSeekTarget(50);
                    expect(mockParent.setSeekTarget.lastCall.args[0]).to.equal(50);
                });

                it('is the real playhead in a stream with no defense', function () {
                    dashHandler.getIsDefended.returns(false);
                    clock.tick(3000);
                    override[method]({ id: 'new' }, { id: 'old' });
                    override.setSeekTarget(100.2);
                    expect(mockParent.setSeekTarget.lastCall.args[0]).to.equal(100.2);
                });
            });

            it('sets the variance afresh from the next release', function () {
                override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.5 });
                override[method]({ id: 'new' }, { id: 'old' });
                mockParent.getRangeAt = sinon.stub().returns({ start: 8, end: 9.9 });
                override.onBufferCycleLoaded({
                    representation: { segmentDuration: 2 }, actualDuration: 1.9,
                    request: { startTime: 8, duration: 2 }
                });
                expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0.1, 1e-6);
            });
        });
    });

    describe('hasBufferAtTime, where a seek of the viewer\'s lands', function () {
        let smallGapLimit, ranges;

        function bufferedRanges(list) {
            ranges = list;
        }

        beforeEach(function () {
            smallGapLimit = Settings(context).getInstance().get().streaming.gaps.smallGapLimit;
            dashHandler.getIsDefended = sinon.stub().returns(true);
            mockParent.getRangeAt = sinon.stub().returns(null);
            mockParent.getRangeAt.withArgs(12.1, smallGapLimit).returns({ start: 0, end: 30 });
            // Two ranges with a hole at 12 to 12.2, which the gap controller jumps.
            bufferedRanges([[0, 12], [12.2, 30]]);
            mockParent.getBuffer = () => ({
                getBuffer: () => null,
                getAllBufferRanges: () => ({ length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] })
            });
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

        // SW-11: past the end of a plan that has gone out, every member has sent its whole plan and nothing is left to
        // fetch; a target there is buffered in every member, which keeps its media to end with. Taken for unbuffered,
        // the buffer was cleared, and Firefox ends no element one of whose SourceBuffers holds nothing.
        it('a defended stream takes a target past the end of a plan that has gone out for buffered, whatever is buffered there', function () {
            dashHandler.isPastFinishedPlan = sinon.stub().returns(true);
            expect(override.hasBufferAtTime(40)).to.be.true; // jshint ignore:line
            dashHandler.isPastFinishedPlan.returns(false);
            expect(override.hasBufferAtTime(40)).to.be.false; // jshint ignore:line
        });

        it('a stream that is not defended is dash.js\'s past the end of a plan', function () {
            dashHandler.isPastFinishedPlan = sinon.stub().returns(true);
            dashHandler.getIsDefended.returns(false);
            expect(override.hasBufferAtTime(40)).to.be.false; // jshint ignore:line
        });

        // A member's media ends where its own segments' real durations take it, a few tens of milliseconds either
        // side of where the plan's segments end, the same in every member (SW-11).
        describe('a target at the end of the media, decided by where the plan\'s segments end', function () {
            it('one short of the plan\'s end, past a member\'s media that runs short, is buffered', function () {
                bufferedRanges([[0, 29.98]]);
                override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.98 });

                expect(override.hasBufferAtTime(29.99)).to.be.true; // jshint ignore:line
            });

            it('one past the plan\'s end, inside a member\'s media that runs long, is not buffered', function () {
                bufferedRanges([[0, 30.03]]);
                mockParent.hasBufferAtTime.withArgs(30.01).returns(true);
                override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 2.03 });

                expect(override.hasBufferAtTime(30.01)).to.be.false; // jshint ignore:line
            });

            it('a segment released and not yet appended counts at its nominal duration', function () {
                bufferedRanges([[0, 30]]);
                const request = { buffer: true, trail: false };
                override._onMediaFragmentLoaded({
                    chunk: { segmentType: HTTPRequest.MEDIA_SEGMENT_TYPE, representation: { id: 'v', segmentDuration: 2 } },
                    request
                });
                mockParent.appendToBuffer.returns(new Promise(() => {}));

                expect(override.hasBufferAtTime(31.5)).to.be.true; // jshint ignore:line
                expect(override.hasBufferAtTime(32.5)).to.be.false; // jshint ignore:line
            });

            it('one behind the last range is dash.js\'s, holes bridged', function () {
                bufferedRanges([[0, 10], [20, 30]]);
                mockParent.hasBufferAtTime.withArgs(5).returns(true);

                expect(override.hasBufferAtTime(5)).to.be.true; // jshint ignore:line
                expect(override.hasBufferAtTime(15)).to.be.false; // jshint ignore:line
            });

            it('with nothing buffered, nothing is', function () {
                bufferedRanges([]);

                expect(override.hasBufferAtTime(1)).to.be.false; // jshint ignore:line
            });
        });

        // A seek of the viewer's that clears the buffer resumes every member at the segment holding its target, so a
        // later seek finds no media before the earliest segment the first resumed at, whose media starts where the
        // member's own encoding puts it: later than its nominal start where the member has a hole there, or where MSE
        // drops the frames an open-GOP segment opens with. dash.js's gap controller does not jump to the only buffered
        // range ahead of the playhead (_getNextRangeIndex), so a target before all of the media kept the buffer and
        // stood the element there for good; and taken from where each member's media starts, a target just short of
        // a member's media that starts late cleared its buffer where a member whose media starts at the nominal start
        // kept it. A defended stream decides from nominal starts: before all of its media, only within the nominal
        // span of that media's segment; in a hole, which the gap controller jumps, up to smallGapLimit before the
        // nominal start of the next media's segment.
        describe('a target in no buffered range, decided from nominal starts', function () {
            function rangeAt(time, tolerance) {
                return rangeAtIn(ranges, time, tolerance);
            }

            function overrideWith(segmentDuration) {
                return DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1', start: 0 },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration }) } }
                );
            }

            beforeEach(function () {
                mockParent.getRangeAt = rangeAt;
                mockParent.hasBufferAtTime = (time) => ranges.some(([start, end]) => time >= start && time < end);
                override = overrideWith(4);
            });

            it('takes a target before all of the buffered media for unbuffered, however close', function () {
                bufferedRanges([[48.2, 60]]);
                expect(override.hasBufferAtTime(46.6)).to.be.false; // jshint ignore:line
                expect(override.hasBufferAtTime(47.9)).to.be.false; // jshint ignore:line
            });

            it('takes a target within the nominal span of the first media\'s segment for buffered, where its media starts later', function () {
                bufferedRanges([[48.2, 60]]);
                expect(override.hasBufferAtTime(48.1)).to.be.true; // jshint ignore:line
                expect(override.hasBufferAtTime(47.99)).to.be.false; // jshint ignore:line
            });

            // Audio's segments are not two seconds or four: 192,512 samples at 48 kHz.
            it('finds the segment on the representation\'s own durations', function () {
                override = overrideWith(192512 / 48000);
                bufferedRanges([[48.328, 60]]);
                expect(override.hasBufferAtTime(48.2)).to.be.true; // jshint ignore:line
                expect(override.hasBufferAtTime(48.1)).to.be.false; // jshint ignore:line
            });

            // In the first buffered range too: a member's media can start a little before the nominal start, its first
            // audio frame where the frames fall. Taken from where the media starts, a target just short of the nominal
            // start kept that member's buffer and cleared one whose media starts at the nominal start or after it.
            it('takes a target in the first buffered media before that media\'s segment\'s nominal start for unbuffered', function () {
                bufferedRanges([[47.99, 60]]);
                expect(override.hasBufferAtTime(47.995)).to.be.false; // jshint ignore:line
                expect(override.hasBufferAtTime(48)).to.be.true; // jshint ignore:line
                bufferedRanges([[40, 46], [47.99, 60]]);
                expect(override.hasBufferAtTime(47.995)).to.be.true; // jshint ignore:line
            });

            it('takes a target in the first buffered media for buffered from that media\'s segment\'s nominal start on, on the representation\'s own durations', function () {
                override = overrideWith(192512 / 48000);
                bufferedRanges([[48.12, 60]]);
                expect(override.hasBufferAtTime(48.125)).to.be.false; // jshint ignore:line
                expect(override.hasBufferAtTime(48.13)).to.be.true; // jshint ignore:line
                bufferedRanges([[0.021, 60]]);
                expect(override.hasBufferAtTime(0.03)).to.be.true; // jshint ignore:line
            });

            it('in a hole, takes a target up to smallGapLimit before the next media\'s segment\'s nominal start for buffered', function () {
                bufferedRanges([[40, 46], [48.2, 60]]);
                expect(override.hasBufferAtTime(46.6)).to.be.true; // jshint ignore:line
                expect(override.hasBufferAtTime(46.4)).to.be.false; // jshint ignore:line
                // smallGapLimit (1.5 s) before the nominal start at 48, inclusive.
                expect(override.hasBufferAtTime(46.5)).to.be.true; // jshint ignore:line
            });

            it('in a hole, takes none further back where the next media starts earlier', function () {
                bufferedRanges([[40, 46], [47.9, 60]]);
                expect(override.hasBufferAtTime(46.45)).to.be.false; // jshint ignore:line
                expect(override.hasBufferAtTime(46.55)).to.be.true; // jshint ignore:line
            });

            // A gap over smallGapLimit is jumped only with jumpLargeGaps: otherwise the element would wait at it for
            // good.
            it('in a hole, is dash.js\'s where large gaps are not jumped', function () {
                Settings(context).getInstance().update({ streaming: { gaps: { jumpLargeGaps: false } } });
                bufferedRanges([[40, 46], [48.2, 60]]);
                expect(override.hasBufferAtTime(46.6)).to.be.false; // jshint ignore:line
                expect(override.hasBufferAtTime(46.75)).to.be.true; // jshint ignore:line
                bufferedRanges([[48.2, 60]]);
                expect(override.hasBufferAtTime(46.75)).to.be.false; // jshint ignore:line
            });

            it('is dash.js\'s for a stream that is not defended', function () {
                dashHandler.getIsDefended.returns(false);
                bufferedRanges([[48.2, 60]]);
                expect(override.hasBufferAtTime(48.1)).to.be.false; // jshint ignore:line
                expect(override.hasBufferAtTime(50)).to.be.true; // jshint ignore:line
            });
        });

        // A target the buffer is kept for can lie where the stream has no media: in a hole, or before the media of the
        // segment a seek that cleared the buffer resumed at, which a member's own encoding starts a little after the
        // nominal start. The element seeks there and waits where the browser does not take the gap for buffered, and
        // dash.js's gap controller does nothing while the element seeks (GapController._shouldCheckForGaps). It is put
        // at the start of the next media by an internal seek, as dash.js puts it after a seek that cleared the buffer
        // (BufferController._adjustSeekTarget); the playhead clock, which an internal seek does not move, stays at
        // the target, as in a set-mate with media there (SW-11).
        describe('playFromKeptTarget, at a seek of the viewer\'s that keeps the buffer', function () {
            beforeEach(function () {
                mockParent.getRangeAt = (time, tolerance) => rangeAtIn(ranges, time, tolerance);
                // The override keeps dash.js's methods from before FactoryMaker's merge, as dash.js registers it.
                mockParent.setSeekTarget = sinon.stub();
                mockParent.prepareForForceReplacementQualitySwitch = sinon.stub().resolves();
                override = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video', settings: Settings(context).getInstance() }
                );
                playbackController.seek = sinon.stub();
            });

            // FactoryMaker puts the override's methods on dash.js's instance, so a call through `parent` reaches the
            // override's own. The target this hands dash.js is the viewer's: taken for a switch's, it was moved to
            // the playhead clock, and the switch's own target was left unmoved.
            it('hands dash.js the viewer\'s target as it is, while a switch that replaced the buffer waits for its own', function () {
                const dashJsSetSeekTarget = mockParent.setSeekTarget;
                mockParent.setSeekTarget = override.setSeekTarget;
                const playheadClock = createPlayheadClock();
                dodgeHandler.getPlayheadClock = () => playheadClock;
                playheadClock.play(Date.now() / 1000, 35);
                override.prepareForForceReplacementQualitySwitch({ id: 'new' }, { id: 'old' });
                playbackController.getTime.returns(30.1);
                override.playFromKeptTarget(30.1);
                expect(dashJsSetSeekTarget.lastCall.args[0]).to.equal(30.1);
                override.setSeekTarget(30.2);
                expect(dashJsSetSeekTarget.lastCall.args[0]).to.be.closeTo(35, 1e-6);
            });

            it('puts the element at the start of the media after a target in a hole', function () {
                playbackController.getTime.returns(12.1);
                override.playFromKeptTarget(12.1);
                expect(playbackController.seek.calledOnceWithExactly(12.2, false, true)).to.be.true; // jshint ignore:line
            });

            it('puts the element at the start of the media after a target before all of it', function () {
                bufferedRanges([[48.2, 60]]);
                playbackController.getTime.returns(48.15);
                override.playFromKeptTarget(48.15);
                expect(playbackController.seek.calledOnceWithExactly(48.2, false, true)).to.be.true; // jshint ignore:line
            });

            it('moves nothing where there is media at the target, and hands dash.js no target', function () {
                playbackController.getTime.returns(20);
                override.playFromKeptTarget(20);
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
                expect(mockParent.setSeekTarget.args.every(([time]) => isNaN(time))).to.be.true; // jshint ignore:line
            });

            // The other media type's stream, seeking first, can have put it there.
            it('moves nothing where the element is at that media already', function () {
                playbackController.getTime.returns(12.2);
                override.playFromKeptTarget(12.1);
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            });

            // Past the end of the media, within what the releases to come cover: dash.js moves the element once the
            // next media is in, where that media starts after the target (BufferController._adjustSeekTarget).
            it('past the end of the media, leaves the element to dash.js once the next media is in', function () {
                playbackController.getTime.returns(30.1);
                override.playFromKeptTarget(30.1);
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
                expect(mockParent.setSeekTarget.lastCall.args[0]).to.equal(30.1);
            });

            // dash.js keeps a seek target until playback plays, and moves the element from a later seek's target to it
            // at an append where the media there is apart from the media at the element (_adjustSeekTarget): in a
            // member with a hole between the two targets, and not in a set-mate without one.
            it('drops a seek target it handed dash.js at the next seek that keeps the buffer', function () {
                playbackController.getTime.returns(30.1);
                override.playFromKeptTarget(30.1);
                playbackController.getTime.returns(20);
                override.playFromKeptTarget(20);
                expect(mockParent.setSeekTarget.lastCall.args[0]).to.be.NaN; // jshint ignore:line
            });

            it('drops a seek target dash.js set at a seek that cleared the buffer, too', function () {
                override.prepareForPlaybackSeek();
                playbackController.getTime.returns(20);
                override.playFromKeptTarget(20);
                expect(mockParent.setSeekTarget.calledOnce).to.be.true; // jshint ignore:line
                expect(mockParent.setSeekTarget.firstCall.args[0]).to.be.NaN; // jshint ignore:line
            });

            // dash.js moves the element to a seek's target for audio and video only.
            it('moves nothing in a stream of text', function () {
                const text = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'text',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1' } }
                );
                playbackController.getTime.returns(12.1);
                text.playFromKeptTarget(12.1);
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
                expect(mockParent.setSeekTarget.called).to.be.false; // jshint ignore:line
            });

            it('moves nothing in a stream that is not defended', function () {
                dashHandler.getIsDefended.returns(false);
                playbackController.getTime.returns(12.1);
                override.playFromKeptTarget(12.1);
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
                expect(mockParent.setSeekTarget.called).to.be.false; // jshint ignore:line
            });
        });

        // A period other than the last that has sent its plan in full has the next period load ahead, and a seek of the
        // viewer's within it cancels that loading. dash.js loads it again at once only where the media from the target
        // on runs without a hole to the period's end (StreamProcessor._shouldSetBufferingComplete), which a member's
        // own holes and an earlier period shorter than its set's decide (END-13).
        describe('a target within a period other than the last', function () {
            const representation = { id: 'video0', segmentDuration: 4 };

            function overrideFor(streamInfo) {
                return DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo,
                        representationController: { getCurrentRepresentation: () => representation } }
                );
            }

            beforeEach(function () {
                override = overrideFor({ id: 'stream-1', index: 0, isLast: false, start: 0, duration: 32 });
                dashHandler.isDefendedPlanFinished = sinon.stub().returns(true);
            });

            it('is not buffered once the period has sent its plan in full', function () {
                expect(override.hasBufferAtTime(12.1)).to.be.false; // jshint ignore:line
                expect(override.hasBufferAtTime(20)).to.be.false; // jshint ignore:line
                expect(dashHandler.isDefendedPlanFinished.alwaysCalledWith(representation)).to.be.true; // jshint ignore:line
            });

            it('is decided as before while the period\'s plan has cycles left to send', function () {
                dashHandler.isDefendedPlanFinished.returns(false);
                expect(override.hasBufferAtTime(12.1)).to.be.true; // jshint ignore:line
                expect(override.hasBufferAtTime(20)).to.be.true; // jshint ignore:line
            });

            it('is decided as before in the last period', function () {
                override = overrideFor({ id: 'stream-2', index: 1, isLast: true, start: 32, duration: 32 });
                expect(override.hasBufferAtTime(20)).to.be.true; // jshint ignore:line
            });

            it('is dash.js\'s for a stream that is not defended', function () {
                dashHandler.getIsDefended.returns(false);
                mockParent.hasBufferAtTime.withArgs(20).returns(true);
                expect(override.hasBufferAtTime(20)).to.be.true; // jshint ignore:line
            });
        });

        // dash.js prunes the media behind the playhead to bufferToKeep only while a stream's buffering has not
        // completed (BufferController.pruneBuffer), so a shorter member stops pruning once its content is in, tens of
        // seconds before a longer member does, and keeps what the longer member has pruned. Each member's playhead is
        // behind the playhead clock, so the highest the clock has stood at a seek of the viewer's since everything
        // was last cleared sets, in every member, how far back each still has its media: within bufferToKeep of it,
        // and a segment more, since a removal takes video on to the next random access point, it is buffered in all,
        // and further back it is taken for gone in all (SW-12).
        describe('a target further behind where the playhead clock stood than dash.js keeps', function () {

            beforeEach(function () {
                override = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1' },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration: 2 }) } }
                );
                bufferedRanges([[0, 47]]);
                mockParent.hasBufferAtTime.returns(true);
                dodgeHandler.getViewerSeekFrom = sinon.stub().returns(34.6);
            });

            it('is not buffered, whatever is buffered there', function () {
                expect(override.hasBufferAtTime(10)).to.be.false; // jshint ignore:line
                expect(override.hasBufferAtTime(16.5)).to.be.false; // jshint ignore:line
            });

            it('within bufferToKeep and a segment of it is decided as before', function () {
                expect(override.hasBufferAtTime(16.7)).to.be.true; // jshint ignore:line
                expect(override.hasBufferAtTime(30)).to.be.true; // jshint ignore:line
            });

            it('follows bufferToKeep', function () {
                Settings(context).getInstance().update({ streaming: { buffer: { bufferToKeep: 30 } } });
                expect(override.hasBufferAtTime(10)).to.be.true; // jshint ignore:line
                expect(override.hasBufferAtTime(4)).to.be.false; // jshint ignore:line
            });

            // A removal of video media goes on to the next random access point, which a segment starts with.
            it('follows the segment\'s duration', function () {
                override = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1' },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration: 4 }) } }
                );
                expect(override.hasBufferAtTime(18.5)).to.be.false; // jshint ignore:line
                expect(override.hasBufferAtTime(18.7)).to.be.true; // jshint ignore:line
            });

            // "Back 15 s" twice: the first seek finds media in every member, and the second, from where the first
            // put the clock, lands where a longer member pruned before the first and a shorter member did not.
            it('counts from the highest the clock stood at a seek, not from where this seek found it', function () {
                dodgeHandler.getViewerSeekFrom.returns(60);
                expect(override.hasBufferAtTime(45)).to.be.true; // jshint ignore:line
                dodgeHandler.getViewerSeekFrom.returns(48);
                expect(override.hasBufferAtTime(33)).to.be.false; // jshint ignore:line
                expect(override.hasBufferAtTime(43)).to.be.true; // jshint ignore:line
            });

            it('counts again from where everything was cleared', function () {
                dodgeHandler.getViewerSeekFrom.returns(60);
                expect(override.hasBufferAtTime(10)).to.be.false; // jshint ignore:line
                override.getAllRangesWithSafetyFactor(10);
                dodgeHandler.getViewerSeekFrom.returns(40);
                expect(override.hasBufferAtTime(25)).to.be.true; // jshint ignore:line
                expect(override.hasBufferAtTime(21)).to.be.false; // jshint ignore:line
            });

            it('gives one answer however often a seek asks it', function () {
                dodgeHandler.getViewerSeekFrom.returns(60);
                override.hasBufferAtTime(45);
                dodgeHandler.getViewerSeekFrom.returns(48);
                expect(override.hasBufferAtTime(33)).to.be.false; // jshint ignore:line
                expect(override.hasBufferAtTime(33)).to.be.false; // jshint ignore:line
            });

            it('is decided as before where no seek of the viewer\'s has been seen, or playback had not started', function () {
                dodgeHandler.getViewerSeekFrom.returns(NaN);
                expect(override.hasBufferAtTime(10)).to.be.true; // jshint ignore:line
            });

            it('is dash.js\'s for a stream that is not defended', function () {
                dashHandler.getIsDefended.returns(false);
                expect(override.hasBufferAtTime(10)).to.be.true; // jshint ignore:line
            });

            // Clearing for a target it takes for unbuffered, dash.js keeps the media around the target and fetches from
            // where it ends (BufferController.getAllRangesWithSafetyFactor): a member that had kept that media fetched
            // from 12 to 16 s where its set-mate, which had pruned it, fetched from the target, 4 s.
            it('has everything cleared, the media around the target included', function () {
                override.getAllRangesWithSafetyFactor(10);
                expect(mockParent.getAllRangesWithSafetyFactor.calledOnce).to.be.true; // jshint ignore:line
                expect(mockParent.getAllRangesWithSafetyFactor.firstCall.args[0]).to.be.NaN; // jshint ignore:line
            });

            // dash.js keeps bufferToKeep behind any target, where a shorter member may hold media a longer member has
            // pruned; and a seek that comes before the clear does not change what is cleared.
            it('has everything cleared for any target a defended stream takes for unbuffered', function () {
                override.getAllRangesWithSafetyFactor(20);
                expect(mockParent.getAllRangesWithSafetyFactor.firstCall.args[0]).to.be.NaN; // jshint ignore:line
                dodgeHandler.getViewerSeekFrom.returns(80);
                override.getAllRangesWithSafetyFactor(70);
                expect(mockParent.getAllRangesWithSafetyFactor.secondCall.args[0]).to.be.NaN; // jshint ignore:line
            });

            it('has dash.js\'s ranges cleared for a stream that is not defended', function () {
                dashHandler.getIsDefended.returns(false);
                expect(override.getAllRangesWithSafetyFactor(10)).to.deep.equal([{ start: 0, end: 1 }]);
                expect(mockParent.getAllRangesWithSafetyFactor.calledOnceWith(10)).to.be.true; // jshint ignore:line
            });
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

        it('e.trail = false after a seek back out of the trailing phase, resets mockBuffer to 0', function () {
            // Build up trailing state via updateBufferLevel
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel(); // enters the phase
            mockParent.setMockBuffer.reset();

            // A seek back into the content: the handler has content cycles to request again.
            dashHandler.getIsTrailing.returns(false);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.onPaddingLoaded({ trail: false, buffer: false, representation: { segmentDuration: 4 } });
            expect(mockParent.setMockBuffer.calledOnceWith(0)).to.be.true; // jshint ignore:line
        });

        // The new representation's init cycles after a switch in the trailing padding carry no `trail` (an init
        // request has none): an init padding cycle among them is not a seek out of the phase.
        it('a padding response with no trail while the handler still trails leaves the trailing credit as it was', function () {
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({ trail: undefined, buffer: false, trailingIndex: -1,
                representation: { segmentDuration: 4 } });
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(8);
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

        // A switch made after the last content request, before its release, resumes in the content, and the stream
        // leaves the trailing phase with its buffer kept. The trailing credit goes; the duration variance its content's
        // segments banked stays, as it does in a set-mate that never trailed there. With it gone, the level, and where
        // the plan ends, were off by that variance.
        // A seek that clears the buffer leaves the variance of the media it took out in the mock buffer, counted for
        // nothing until the next release sets it afresh. Leaving the trailing phase before that release made it count.
        it('leaving the trailing phase after a seek that cleared the buffer counts nothing of the cleared media\'s variance', function () {
            mockParent.prepareForPlaybackSeek = sinon.stub().resolves();
            override = DodgeBufferControllerOverride.call(
                { context, parent: mockParent, factory: {} },
                { dashHandler, playbackController, capabilities, type: 'video', settings: Settings(context).getInstance() }
            );
            override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.5 });
            override.prepareForPlaybackSeek();
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            dashHandler.getIsTrailing.returns(false);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0, 1e-9);
        });

        it('leaving the trailing phase takes out the trailing credit and keeps the variance', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.5 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 2 }
            });
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(2.5, 1e-6);
            dashHandler.getIsTrailing.returns(false);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0.5, 1e-6);
            override.onBufferCycleLoaded({
                representation: { segmentDuration: 2 }, actualDuration: 1.9,
                request: { startTime: 8, duration: 2 }
            });
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0.6, 1e-6);
        });

        // Leaving the trailing phase (a seek back into content) puts every credit back to
        // nothing; when the plan reaches its trailing padding again, each index is credited anew.
        it('leaving the trailing phase clears the credited indices, so the next phase credits them again', function () {
            dashHandler.getIsTrailing.returns(true);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.updateBufferLevel();
            // A seek back into the content: the handler has content cycles to request again.
            dashHandler.getIsTrailing.returns(false);
            dashHandler.hasUnrequestedCycles.returns(true);
            override.onPaddingLoaded({ trail: false, buffer: false, representation: { segmentDuration: 4 } });
            dashHandler.getIsTrailing.returns(true);
            dashHandler.hasUnrequestedCycles.returns(false);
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

        // END-8: the credit stands for the media a longer member plays past this member's content, and the playhead
        // clock plays through it; the mock buffer itself only grows in the phase.
        it('when trailing, the mock buffer keeps its credit while the playhead stands still', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            mockParent.updateBufferLevel.reset();

            clock.tick(3000);
            override.updateBufferLevel();

            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(8);
            expect(mockParent.updateBufferLevel.calledOnce).to.be.true; // jshint ignore:line
        });

        it('while the playhead advances, the mock buffer holds', function () {
            // Real content is still playing when the phase begins (the last
            // content cycle has been requested but the buffer is not empty).
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();

            clock.tick(3000);
            playbackController.getTime.returns(103);
            override.updateBufferLevel();

            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(8);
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
        // request. The credit stays to the plan's end: the audio scheduler's target reads the video
        // level last reported, and the audio's own trailing cycles may still be to come.
        it('after the last trailing cycle is requested, the credit stays', function () {
            dashHandler.getIsTrailing.returns(true);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.updateBufferLevel();

            dashHandler.getIsTrailing.returns(false);
            clock.tick(1000);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(4);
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

    });

    // PLAY-3: stalls are decided from real media. Outside the trailing phase, the mock buffer
    // holds the duration variance alone, which no media backs; in it, the padding past the
    // end of the content, where the playhead waits at the end.
    describe('the mock buffer and stalls', function () {

        it('outside the trailing phase, none of the mock buffer counts toward a stall', function () {
            expect(override._getMockBufferForStalls(2.1)).to.equal(0);
        });

        it('in the trailing phase, all of it counts while the playhead clock has not played into it', function () {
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

        // dash.js's gap controller jumps a gap wider than smallGapLimit (jumpLargeGaps) only from within
        // gaps.threshold of it: a playhead held a second before it would stand there for good.
        it('a defended stream\'s is dash.js\'s where the media ahead ends at a gap wider than smallGapLimit that more media follows', function () {
            dashHandler.getIsDefended = sinon.stub().returns(true);
            let ranges = [[0, 10], [12, 20]];
            mockParent.getBuffer = () => ({
                getBuffer: () => null,
                getAllBufferRanges: () => ({ length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] })
            });
            playbackController.getTime.returns(9.1);
            expect(override._getPlayheadStallThreshold(0.3)).to.equal(0.3);
            // A hole the gap controller jumps from wherever the playhead stands, or nothing after the media.
            ranges = [[0, 10], [11, 20]];
            expect(override._getPlayheadStallThreshold(0.3)).to.equal(1);
            ranges = [[0, 10]];
            expect(override._getPlayheadStallThreshold(0.3)).to.equal(1);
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

        // DodgeHandler tells a trailing buffer directive whose index is credited as a refetch (SW-10).
        it('says which trailing indices it has credited in the trailing phase', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 3, representation: { segmentDuration: 4 }
            });
            expect(override.isTrailingIndexCredited(3)).to.be.true; // jshint ignore:line
            expect(override.isTrailingIndexCredited(4)).to.be.false; // jshint ignore:line
        });

        it('the trailing phase hands the parent its credit alone', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            sample(0, 100);
            sample(2000, 100);
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(4, 1e-6);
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
            // The clock stands until a media type has said where its media ends.
            playheadClock.setEnd('video', 130);
        });

        // SW-9: a switch that replaces the buffer resumes the plan for the segment that holds the clock, and the element
        // is moved to that media once it is in (setSeekTarget). The media the switch left lies behind the real playhead.
        // A member whose holes and stalls had held its real playhead back, behind the resumed media, told the clock where
        // that old media ends, and its clock stood until its element had been moved, where a set-mate whose real
        // playhead was in the resumed media went on at once.
        describe('a switch that replaced the buffer, the real playhead behind the media the plan resumed for', function () {
            let member, ranges, finishClear;

            // The switch at the clock, the real playhead at `playheadInSeconds`; the clear leaves media up to
            // `backEndInSeconds`, behind it. Resolves once the clear is done, unless `isClearHeld`.
            function replace(playheadInSeconds, backEndInSeconds, isClearHeld) {
                // The override keeps dash.js's methods from before FactoryMaker's merge, as dash.js registers it.
                mockParent.prepareForForceReplacementQualitySwitch = sinon.stub().returns(new Promise((resolve) => {
                    finishClear = () => {
                        ranges = [[0, backEndInSeconds]];
                        resolve();
                    };
                }));
                member = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1', start: 0 },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration: 2 }) } }
                );
                ranges = [[0, 130]];
                mockParent.getBuffer = () => ({
                    getBuffer: () => null,
                    getAllBufferRanges: () => ({ length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] })
                });
                mockParent.getRangeAt = (time, tolerance) => rangeAtIn(ranges, time, tolerance);
                playbackController.getTime.returns(playheadInSeconds);
                member.updateBufferLevel();
                const cleared = member.prepareForForceReplacementQualitySwitch({ id: 'new' }, { id: 'old' });
                if (isClearHeld) {
                    return Promise.resolve();
                }
                finishClear();
                return cleared.then(() => member.updateBufferLevel());
            }

            // Segment 50, at its nominal 100 to 102, appended where the member's own media puts it.
            function appendResumed(offsetInSeconds) {
                ranges = [ranges[0], [100 + offsetInSeconds, 102 + offsetInSeconds]];
                member.onBufferCycleLoaded({
                    representation: { segmentDuration: 2 }, actualDuration: 2, request: { startTime: 100, duration: 2 }
                });
            }

            function toldEnd() {
                const setEnd = sinon.spy(playheadClock, 'setEnd');
                member.updateBufferLevel();
                const endInSeconds = setEnd.lastCall.args[1];
                setEnd.restore();
                return endInSeconds;
            }

            beforeEach(function () {
                clock.tick(470);
            });

            it('tells the clock where the resumed media ends, as a member whose real playhead is in it does', async function () {
                await replace(100.39, 84);
                appendResumed(0);
                const inMediaInSeconds = toldEnd();
                await replace(97.5, 80);
                appendResumed(0.02);
                expect(inMediaInSeconds).to.be.closeTo(102, 1e-6);
                expect(toldEnd()).to.be.closeTo(inMediaInSeconds, 1e-6);
            });

            it('counts the level from the resumed media, as a member whose real playhead is in it does', async function () {
                await replace(97.5, 80);
                appendResumed(0.02);
                member.updateBufferLevel();
                expect(member._getRealLengthForLevelInSeconds(97.5, 1.5, 0)).to.be.closeTo(102.02 - 97.5, 1e-6);
            });

            it('counts from the media at the real playhead once the element is in it', async function () {
                await replace(97.5, 80);
                appendResumed(0.02);
                member.updateBufferLevel();
                playbackController.getTime.returns(100.02);
                member.updateBufferLevel();
                ranges = [[0, 80], [100.02, 102.02], [102.02, 104.02]];
                expect(toldEnd()).to.be.closeTo(104.02 - 0.02, 1e-6);
            });

            // The old media is still at the element until the clear is done, a moment each member's own removal sets:
            // told where that media ends, the clock ran on in one member while it stood in another, whose clear was
            // done, and the wait for the resumed media ended at the first level update.
            it('tells the clock the resumed segment\'s nominal start while the clear is under way', async function () {
                await replace(97.5, 80, true);
                expect(toldEnd()).to.be.closeTo(100, 1e-6);
                finishClear();
                await Promise.resolve();
                appendResumed(0.02);
                expect(toldEnd()).to.be.closeTo(102, 1e-6);
            });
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

        // A defended stream first tells the clock where its buffer ends at its first level update after its first
        // request, a moment no plan sets: until then the clock stands where playback was asked for.
        it('stands where playback started until a stream first says where its buffer ends', function () {
            playheadClock.forget();
            playheadClock.play(now(), 0);
            clock.tick(54);
            mockParent.getRangeAt.returns(null);
            playbackController.getTime.returns(0);
            override.updateBufferLevel();
            expect(playheadClock.getTime(now())).to.be.closeTo(0, 1e-6);
        });

        // Under strictMode false an earlier period no plan covers plays before any defended stream reports, while the
        // next period's streams, loading ahead, are measured against the clock.
        it('no lag before a stream first says where its buffer ends, the real playhead moving on', function () {
            playheadClock.forget();
            playheadClock.play(now(), 0);
            clock.tick(50000);
            playbackController.getTime.returns(50);
            expect(override._getPlayheadLag()).to.be.closeTo(0, 1e-6);
        });

        it('no lag before playback starts', function () {
            playheadClock.forget();
            clock.tick(1000);
            expect(override._getPlayheadLag()).to.equal(0);
        });

        // With a start level, dash.js starts playback once the level reaches it, and before that it has moved the
        // element to the member's own first frame (0.08 s where a member's segments begin there). Measured from the
        // element, the level read 2.92 s in that member and 3 s in a set-mate whose segments begin at 0, and with
        // 1 s segments and a 3 s start level the first member started playback a segment later. Before playback the
        // level is measured from where the clock will start, as the clock then starts there (PACE-11).
        it('before playback, measures from where the clock will start, not where dash.js put the element', function () {
            playheadClock.forget();
            dodgeHandler.getClockStartInSeconds = () => 0;
            playbackController.getTime.returns(0.08);
            expect(override._getPlayheadLag()).to.be.closeTo(-0.08, 1e-9);
        });

        // A defended stream's level is nominal, but each member reaches it through sums over its own media's positions,
        // whose floating-point error differs: with a 3 s start level and 1 s segments, three segments read
        // 2.9999999999999996 in a member whose segments begin 0.04 s late and 3 in a set-mate, and dash.js's start
        // check (`initialBufferLevel <= level`) started only the set-mate. Reported to the microsecond, it is the same.
        it('reports a defended stream\'s level to the microsecond', function () {
            expect(override._getReportedLevelInSeconds(2.9999999999999996)).to.equal(3);
            expect(override._getReportedLevelInSeconds(1.2345674)).to.equal(1.234567);
        });

        it('reports a level unchanged for a stream that is not defended', function () {
            dashHandler.getIsDefended.returns(false);
            expect(override._getReportedLevelInSeconds(2.9999999999999996)).to.equal(2.9999999999999996);
        });

        // preload(): no element yet, so no time; the parent measures from the seek target then.
        it('before playback, no lag where there is no element yet', function () {
            playheadClock.forget();
            dodgeHandler.getClockStartInSeconds = () => 5;
            playbackController.getTime.returns(null);
            expect(override._getPlayheadLag()).to.equal(0);
        });

        it('before playback, measures from the element where the start is not known', function () {
            playheadClock.forget();
            dodgeHandler.getClockStartInSeconds = () => NaN;
            playbackController.getTime.returns(0.08);
            expect(override._getPlayheadLag()).to.equal(0);
        });

        it('no lag for a stream that is not defended', function () {
            dashHandler.getIsDefended.returns(false);
            clock.tick(1000);
            expect(override._getPlayheadLag()).to.equal(0);
        });

        // A stream that starts during playback, the next period's, can report a level before its first request,
        // which is when its handler learns its plan.
        describe('a stream that has made no request yet', function () {
            const representation = { id: 'video_1000k', adaptation: { period: { index: 1 } } };

            function overrideWithRepresentation() {
                return DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-2' },
                        representationController: { getCurrentRepresentation: () => representation } }
                );
            }

            beforeEach(function () {
                dashHandler.getIsDefended.returns(false);
                // The real playhead stood 0.15 s at a gap seek the clock did not follow.
                clock.tick(1150);
                playbackController.getTime.returns(101);
            });

            it('is measured against the clock when the extended manifest defends its representation', function () {
                dodgeHandler.isDefendedRepresentation = sinon.stub().returns(false);
                dodgeHandler.isDefendedRepresentation.withArgs(representation).returns(true);
                expect(overrideWithRepresentation()._getPlayheadLag()).to.be.closeTo(0.15, 1e-6);
            });

            it('is measured against the real playhead when it does not', function () {
                dodgeHandler.isDefendedRepresentation = sinon.stub().returns(false);
                expect(overrideWithRepresentation()._getPlayheadLag()).to.equal(0);
            });

            // Before its buffer exists it could report only the real playhead, which the clock, never running back,
            // would stand at, spending the time a member's own holes put between the two.
            it('tells the clock nothing about where its buffer ends', function () {
                dodgeHandler.isDefendedRepresentation = sinon.stub().returns(true);
                mockParent.getRangeAt.returns(null);
                overrideWithRepresentation().updateBufferLevel();
                clock.tick(1000);
                expect(playheadClock.getTime(now())).to.be.closeTo(102.15, 1e-6);
            });

            it('gives ABR the buffer state of the level measured against the clock', function () {
                dodgeHandler.isDefendedRepresentation = sinon.stub().returns(true);
                expect(overrideWithRepresentation()._getLevelForBufferState(0.1, 7)).to.equal(7);
            });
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

        // END-13: in a member whose earlier period is shorter than its set's, declared at the set's length, a seek into
        // that period's trailing padding resumes the plan there, and no release of content comes before the period's
        // end: only the padding's credit.
        it('after a seek to where nothing is buffered that resumes in the trailing padding, it runs on the credit the padding brings', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.5 });
            playbackController.getTime.returns(140);
            mockParent.getRangeAt.returns(null);
            playheadClock.seek(now(), 140);
            override.prepareForPlaybackSeek();
            override.updateBufferLevel();
            dashHandler.getIsTrailing.returns(true);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 2 }
            });
            clock.tick(5000);
            expect(playheadClock.getTime(now())).to.be.closeTo(142, 1e-6);
        });

        // END-13: a seek into the trailing padding resumes for the trailing index that holds the target, which begins at
        // its nominal start, before a target off a segment's start, as a longer member's resumed segment does.
        describe('a seek into the trailing padding off a segment\'s start', function () {
            let resumed;

            beforeEach(function () {
                resumed = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1', start: 0 },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration: 2 }) } }
                );
                playbackController.getTime.returns(141);
                mockParent.getRangeAt.returns(null);
                playheadClock.seek(now(), 141);
                resumed.prepareForPlaybackSeek();
                resumed.updateBufferLevel();
                dashHandler.getIsTrailing.returns(true);
                resumed.onPaddingLoaded({
                    trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 2 }
                });
            });

            it('runs the clock to the end of the trailing index, not a segment past the target', function () {
                clock.tick(5000);
                expect(playheadClock.getTime(now())).to.be.closeTo(142, 1e-6);
            });

            // A second seek within that stretch: a longer member keeps its media there.
            it('takes a target within what the credit covers for buffered', function () {
                expect(resumed.hasBufferAtTime(141.5)).to.be.true; // jshint ignore:line
                expect(resumed.hasBufferAtTime(142.5)).to.be.false; // jshint ignore:line
            });

            // A target before it is not, as a longer member, with nothing buffered before the segment it resumed at,
            // takes a target before that segment for unbuffered.
            it('takes a target before the trailing index for unbuffered, as a member whose media starts there does', function () {
                expect(resumed.hasBufferAtTime(139.5)).to.be.false; // jshint ignore:line
                expect(resumed.hasBufferAtTime(140.5)).to.be.true; // jshint ignore:line
            });

            // The level the scheduler and ABR read is the real buffered length from the real playhead, plus the mock
            // buffer, less the clock's lead (BufferController._updateBufferLevel). With no media in the period, the
            // real length was 0 wherever the element stood, and the level was off by the element's distance from the
            // trailing index's nominal start, where the clock's end counts from and a longer member's media begins:
            // with the element at the target, past that start, a second high; after a second seek back before it,
            // a second low. Measured from that start, the level is the end the clock is told less the clock.
            it('measures the level\'s real length from the trailing index\'s nominal start', function () {
                expect(resumed._getRealLengthForLevelInSeconds(141, 1.5, 0)).to.be.closeTo(-1, 1e-9);
                expect(resumed._getRealLengthForLevelInSeconds(139.5, 1.5, 0)).to.be.closeTo(0.5, 1e-9);
            });

            it('measures it from the media once there is media at the element', function () {
                mockParent.getRangeAt.returns({ start: 140, end: 142 });
                resumed.updateBufferLevel();
                expect(resumed._getRealLengthForLevelInSeconds(141, 1.5, 1)).to.equal(1);
            });

            // Whether the real playhead stalls is decided from what is buffered at it, which is nothing.
            it('leaves the real buffered length the stall level counts at the media\'s', function () {
                expect(resumed._getRealBufferLengthInSeconds(141, 1.5)).to.equal(0);
            });

            // ABR can switch a stream to a representation the plan does not defend, where the strict mode lets it: from
            // then on its level is dash.js's.
            it('leaves a stream that is no longer defended dash.js\'s length', function () {
                dashHandler.getIsDefended = sinon.stub().returns(false);
                expect(resumed._getRealLengthForLevelInSeconds(141, 1.5, 0)).to.equal(0);
                expect(resumed._getRealBufferLengthInSeconds(141, 1.5)).to.equal(0);
            });

            it('takes none before the trailing index for buffered where gaps are not jumped', function () {
                Settings(context).getInstance().update({ streaming: { gaps: { jumpGaps: false } } });
                expect(resumed.hasBufferAtTime(139.5)).to.be.false; // jshint ignore:line
                expect(resumed.hasBufferAtTime(140.5)).to.be.true; // jshint ignore:line
            });
        });

        // END-13: a seek past the end of the media of a segment, within its nominal span (a member whose last segment
        // runs short, its media source's duration a quarter of a second past its media, or a shorter earlier period
        // declared at the set's length), resumes for that segment, whose media then ends before the element, further
        // back than smallGapLimit from the segment's start: the clock's end counts from the end of that media, and the
        // level too. Measured from the segment's nominal start, it read the media's length short of a longer member's.
        describe('a seek past the end of the media of the segment it resumes for', function () {
            let resumed;

            beforeEach(function () {
                resumed = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1', start: 0 },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration: 2 }) } }
                );
                let ranges = [];
                mockParent.getBuffer = () => ({
                    getBuffer: () => null,
                    getAllBufferRanges: () => ({ length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] })
                });
                playbackController.getTime.returns(141.7);
                mockParent.getRangeAt.returns(null);
                playheadClock.seek(now(), 141.7);
                resumed.prepareForPlaybackSeek();
                resumed.updateBufferLevel();
                ranges = [[140, 141.6]];
                resumed.updateBufferLevel();
            });

            it('measures the level\'s real length from the end of that media', function () {
                expect(resumed._getRealLengthForLevelInSeconds(141.7, 1.5, 0)).to.be.closeTo(-0.1, 1e-9);
            });

            it('leaves the real buffered length the stall level counts at the media\'s, none at the element', function () {
                expect(resumed._getRealBufferLengthInSeconds(141.7, 1.5)).to.equal(0);
            });
        });

        // dash.js's getRangeAt takes a range whose start lies within the tolerance of the time for the range at it, also
        // where that range ends before the time: the media of a short last segment, its start within smallGapLimit of
        // an element a seek put a quarter of a second past its end (END-14). That media ends before the element, as
        // longer media does, and the end the clock is told and the level count from its end: counted from the element,
        // the member read the distance from its media's end above a set-mate with media there (END-13).
        describe('a seek past the end of a short segment\'s media, that media starting within smallGapLimit of the target', function () {
            let resumed, ranges;

            beforeEach(function () {
                resumed = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1', start: 0 },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration: 2 }) } }
                );
                ranges = [];
                mockParent.getBuffer = () => ({
                    getBuffer: () => null,
                    getAllBufferRanges: () => ({ length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] })
                });
                mockParent.getRangeAt = (time, tolerance) => rangeAtIn(ranges, time, tolerance);
                playbackController.getTime.returns(140.55);
                playheadClock.seek(now(), 140.55);
                resumed.prepareForPlaybackSeek();
                resumed.updateBufferLevel();
                ranges = [[140, 140.3]];
            });

            it('measures the level\'s real length from the end of that media', function () {
                expect(resumed._getRealLengthForLevelInSeconds(140.55, 1.5, 0)).to.be.closeTo(-0.25, 1e-9);
            });

            it('tells the clock where that media ends', function () {
                const setEnd = sinon.spy(playheadClock, 'setEnd');
                resumed.updateBufferLevel();
                expect(setEnd.lastCall.args[1]).to.be.closeTo(140.3, 1e-9);
            });
        });

        // A release's credit gives way as its append adds to the media the level counts (PACE-13). After a seek that
        // cleared the buffer, the SourceBuffer holds nothing as the first release's append begins, and the media the
        // level counts runs from the nominal start the plan resumed for (_reportBufferedEnd). Measured from no end at
        // all, the credit fell by the whole of the media's position once the append's first frames were in, and the
        // clock, told an end of a few seconds, stood until the append had ended, which each member's own bytes time.
        describe('the first release after a seek that cleared the buffer, while its append goes in', function () {
            let resumed, ranges;

            beforeEach(function () {
                resumed = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1', start: 0 },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration: 2 }) } }
                );
                ranges = [];
                mockParent.getBuffer = () => ({
                    getBuffer: () => null,
                    getAllBufferRanges: () => ({ length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] })
                });
                mockParent.getRangeAt = (time, tolerance) => rangeAtIn(ranges, time, tolerance);
                playbackController.getTime.returns(140.7);
                playheadClock.seek(now(), 140.7);
                resumed.prepareForPlaybackSeek();
                resumed.updateBufferLevel();
            });

            it('tells the clock the nominal start plus the segment\'s nominal duration until the append has ended', async function () {
                const setEnd = sinon.spy(playheadClock, 'setEnd');
                mockParent.appendToBuffer.returns(new Promise(() => {}));
                resumed._onMediaFragmentLoaded({
                    chunk: { segmentType: HTTPRequest.MEDIA_SEGMENT_TYPE, representation: { id: 'v', segmentDuration: 2 } },
                    request: { buffer: true, trail: false }
                });
                for (let i = 0; i < 10; i++) {
                    await Promise.resolve();
                }
                expect(mockParent.appendToBuffer.called).to.be.true; // jshint ignore:line
                expect(setEnd.lastCall.args[1]).to.be.closeTo(142, 1e-9);
                ranges = [[140.2, 141]];
                resumed.updateBufferLevel();
                expect(setEnd.lastCall.args[1]).to.be.closeTo(142, 1e-9);
                ranges = [[140.2, 142.1]];
                resumed.updateBufferLevel();
                expect(setEnd.lastCall.args[1]).to.be.closeTo(142, 1e-9);
            });
        });

        // SW-11, END-13: a seek of the viewer's that clears the buffer to just past a segment's nominal start resumes
        // the plan for the segment before (getSeekResumeIndex), whose media ends about where the target's segment
        // starts, before the target. The level and the end the clock is told count from the nominal start of the
        // segment the plan resumed for, and the clock waits at the target until the release of the target's segment,
        // in every member. Counted from the target's segment, the first release told the clock a segment past the
        // target: it ran until that release's append had ended, which each member's own bytes time, and stood from
        // there to the next release.
        describe('a seek that resumed for the segment before the target\'s', function () {
            let resumed, ranges, setEnd, duration;
            const first = { buffer: true, trail: false, startTime: 138, duration: 2 };
            const second = { buffer: true, trail: false, startTime: 140, duration: 2 };

            function release(request, index) {
                resumed._onMediaFragmentLoaded({
                    chunk: { segmentType: HTTPRequest.MEDIA_SEGMENT_TYPE, index,
                        representation: { id: 'v', segmentDuration: 2 } },
                    request
                });
            }

            function seekTo(timeInSeconds) {
                resumed = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1', start: 0 },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration: duration,
                            fragmentDuration: duration }) } }
                );
                playbackController.getTime.returns(timeInSeconds);
                playheadClock.seek(now(), timeInSeconds);
                resumed.prepareForPlaybackSeek();
                resumed.updateBufferLevel();
            }

            beforeEach(function () {
                duration = 2;
                ranges = [];
                mockParent.getBuffer = () => ({
                    getBuffer: () => null,
                    getAllBufferRanges: () => ({ length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] })
                });
                mockParent.getRangeAt = (time, tolerance) => rangeAtIn(ranges, time, tolerance);
                mockParent.appendToBuffer.returns(new Promise(() => {}));
                setEnd = sinon.spy(playheadClock, 'setEnd');
            });

            it('tells the clock the nominal start of the segment it resumed for', function () {
                seekTo(140.3);
                expect(setEnd.lastCall.args[1]).to.be.closeTo(138, 1e-9);
            });

            it('stands at the target until the release of the target\'s segment', function () {
                seekTo(140.3);
                release(first, 69);
                clock.tick(500);
                ranges = [[138.02, 140.01]];
                resumed.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.99,
                    request: first });
                clock.tick(500);
                expect(playheadClock.getTime(now())).to.be.closeTo(140.3, 1e-6);
                release(second, 70);
                clock.tick(1000);
                expect(playheadClock.getTime(now())).to.be.closeTo(141.3, 1e-6);
            });

            // A second seek of the viewer's, back within the segment the plan resumed for, keeps the buffer once that
            // segment's release has come, as a set-mate whose append has ended keeps its media there.
            it('takes a target within the segment it resumed for for buffered once its release has come', function () {
                seekTo(140.3);
                release(first, 69);
                expect(resumed.hasBufferAtTime(139)).to.be.true; // jshint ignore:line
                ranges = [[138.02, 140.01]];
                resumed.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.99,
                    request: first });
                expect(resumed.hasBufferAtTime(139)).to.be.true; // jshint ignore:line
            });

            it('counts from the segment before where the target lies at a segment\'s nominal start', function () {
                seekTo(140);
                expect(setEnd.lastCall.args[1]).to.be.closeTo(138, 1e-9);
            });

            it('counts from the target\'s segment where the target lies further into it', function () {
                seekTo(140.7);
                expect(setEnd.lastCall.args[1]).to.be.closeTo(140, 1e-9);
            });

            // Audio's segments run a little longer than video's, so its grid can resume a segment back where video's
            // does not.
            it('reads the grid of the representation\'s own segment duration', function () {
                duration = 4.010667;
                seekTo(44.55);
                expect(setEnd.lastCall.args[1]).to.be.closeTo(10 * 4.010667, 1e-9);
            });

            // A seek that comes after a switch that replaced the buffer, before the switch's resume, takes it over: the
            // DashHandler resumes as a seek does (SW-9, SW-11).
            it('counts from where a seek resumes, the seek after a switch that replaced the buffer', function () {
                resumed = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1', start: 0 },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration: 2 }) } }
                );
                playbackController.getTime.returns(141.5);
                resumed.prepareForReplacementTrackSwitch({}, {});
                resumed.updateBufferLevel();
                playbackController.getTime.returns(140.3);
                playheadClock.seek(now(), 140.3);
                resumed.prepareForPlaybackSeek();
                resumed.updateBufferLevel();
                expect(setEnd.lastCall.args[1]).to.be.closeTo(138, 1e-9);
            });

            // A switch that replaces the buffer resumes at the segment that holds the playhead clock (SW-9).
            it('counts from the clock\'s segment after a switch that replaced the buffer', function () {
                resumed = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1', start: 0 },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration: 2 }) } }
                );
                playbackController.getTime.returns(140.3);
                playheadClock.seek(now(), 140.3);
                resumed.prepareForReplacementTrackSwitch({}, {});
                resumed.updateBufferLevel();
                expect(setEnd.lastCall.args[1]).to.be.closeTo(140, 1e-9);
            });
        });

        // SW-12: a defended stream clears all of its buffer at such a seek, and until the clear has gone through, the
        // SourceBuffer still holds media at the target, which the element can play: Firefox played 40 ms of it.
        describe('media the seek clears, still there at the target', function () {
            beforeEach(function () {
                playbackController.getTime.returns(140);
                mockParent.getRangeAt.returns({ start: 120, end: 150 });
                playheadClock.seek(now(), 140);
                override.prepareForPlaybackSeek();
                override.updateBufferLevel();
                playheadClock.play(now(), 140);
                clock.tick(40);
                playbackController.getTime.returns(140.04);
                override.updateBufferLevel();
            });

            it('does not move it', function () {
                clock.tick(2000);
                expect(playheadClock.getTime(now())).to.be.closeTo(140, 1e-6);
            });

            it('it runs from the target once the first release after the seek has come', function () {
                mockParent.getRangeAt.returns(null);
                mockParent.appendToBuffer.returns(new Promise(() => {}));
                override._onMediaFragmentLoaded({
                    chunk: { segmentType: 'MediaSegment', index: 70,
                        representation: { id: 'video_1000k', segmentDuration: 2 } },
                    request: { buffer: true, trail: false }
                });
                clock.tick(1000);
                expect(playheadClock.getTime(now())).to.be.closeTo(141, 1e-6);
            });
        });

        // END-8: the trailing credit stands for the media a longer member of the set plays past this member's
        // content, and the clock plays through it as that member's playhead plays through its media.
        it('in the trailing phase it stops at the end of the real media plus the variance and the credit', function () {
            mockParent.getRangeAt.returns({ start: 0, end: 101 });
            override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.5 });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            clock.tick(10000);
            expect(override._getPlayheadLag()).to.be.closeTo(5.5, 1e-6);
        });

        // Some browsers (e.g., Chrome) play on with the sound after the video runs out, and in the trailing phase the
        // credit holds a stall off, so a shorter member's real playhead can pass the end of a media type's media. That
        // type's media still ends where it ends: reported at the playhead, its end ran on with the sound, and the
        // clock past where a longer member's waits.
        it('in the trailing phase, a media type the real playhead has run past reports the end of its media plus the credit', function () {
            mockParent.getRangeAt.returns(null);
            mockParent.getBuffer = () => ({
                getBuffer: () => null,
                getAllBufferRanges: () => ({ length: 1, start: () => 0, end: () => 101 })
            });
            playbackController.getTime.returns(102);
            dashHandler.getIsTrailing.returns(true);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            clock.tick(20000);
            override.updateBufferLevel();
            expect(playheadClock.getTime(now())).to.be.closeTo(105, 1e-6);
        });

        // A credit that comes after the clock has waited where the last one ran out lets it run on from when it
        // came: at the end of the credit a longer member's playhead would stand at the end of its own buffer too.
        it('in the trailing phase, a clock that waited where the credit ran out runs on from the next credit', function () {
            mockParent.getRangeAt.returns({ start: 0, end: 100 });
            dashHandler.getIsTrailing.returns(true);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            clock.tick(10000);
            expect(override._getPlayheadLag()).to.be.closeTo(4, 1e-6);

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            clock.tick(1000);
            expect(override._getPlayheadLag()).to.be.closeTo(5, 1e-6);
        });

        it('in the trailing phase, the credit counts toward a stall as far as the clock has not played into it', function () {
            mockParent.getRangeAt.returns({ start: 0, end: 100 });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            clock.tick(3000);
            expect(override._getMockBufferForStalls(8)).to.be.closeTo(5, 1e-6);
            clock.tick(10000);
            expect(override._getMockBufferForStalls(8)).to.equal(0);
        });

        // A wait for media still to come, where a longer member's playhead waits too: one media type is in its
        // trailing phase with only the variance its segments banked, the other has content still on the network.
        // The clock waits at the end of the media still to come, and nothing is taken from the trailing type's
        // level meanwhile; drained there, the variance moved its next request by the whole wait.
        it('in the trailing phase, a wait for another media type\'s media leaves the level alone', function () {
            const audioParent = Object.assign({}, mockParent, { setMockBuffer: sinon.stub(),
                getRangeAt: sinon.stub().returns({ start: 0, end: 108 }) });
            const audioOverride = DodgeBufferControllerOverride.call(
                { context, parent: audioParent, factory: {} },
                { dashHandler: { getIsTrailing: sinon.stub().returns(true), hasUnrequestedCycles: sinon.stub().returns(true),
                    getIsDefended: sinon.stub().returns(true) },
                playbackController, capabilities, type: 'audio', settings: Settings(context).getInstance() }
            );
            audioOverride.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.92 });
            audioOverride.updateBufferLevel();
            mockParent.getRangeAt.returns({ start: 0, end: 102 });
            override.updateBufferLevel();

            clock.tick(8000);
            audioOverride.updateBufferLevel();
            override.updateBufferLevel();
            expect(playheadClock.getTime(now())).to.be.closeTo(102, 1e-6);
            expect(audioParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(0.08, 1e-6);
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
        // A shorter member in its trailing padding does the same, as its clock plays the credit.
        it('in the trailing phase the clock plays through the credit, stands while the viewer pauses, and goes on when playback does', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            mockParent.getRangeAt.returns({ start: 0, end: 100 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();

            clock.tick(2000);
            expect(override._getPlayheadLag()).to.be.closeTo(2, 1e-6);

            playheadClock.pause(now());
            clock.tick(5000);
            expect(override._getPlayheadLag()).to.be.closeTo(2, 1e-6);

            playheadClock.play(now(), 100);
            clock.tick(1000);
            expect(override._getPlayheadLag()).to.be.closeTo(3, 1e-6);
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(8);
        });

        it('in the trailing phase the clock plays through the credit at the playback rate', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            mockParent.getRangeAt.returns({ start: 0, end: 100 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();

            playheadClock.setRate(now(), 2);
            clock.tick(1500);
            expect(override._getPlayheadLag()).to.be.closeTo(3, 1e-6);
        });

        it('in the trailing phase the clock plays the real media and then the credit, wherever the real playhead stands', function () {
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            mockParent.getRangeAt.returns({ start: 0, end: 103 });
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();

            // The real playhead stands at 100 throughout; the clock plays on to the end of the real media at 103,
            // through the credit, and waits where it runs out.
            clock.tick(3000);
            expect(override._getPlayheadLag()).to.be.closeTo(3, 1e-6);
            clock.tick(20000);
            expect(override._getPlayheadLag()).to.be.closeTo(11, 1e-6);
        });

        // A longer member that seeks back within its buffer has that much more media ahead and plays it again; the
        // shorter member's clock goes to the target as the longer member's does, and plays the real media and the
        // credit again from there, which the seek leaves where it was.
        it('a seek of the viewer\'s back within the buffer in the trailing phase keeps the credit, which the clock plays again from the target', function () {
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
            expect(playheadClock.getTime(now())).to.be.closeTo(104, 1e-6);

            playheadClock.seek(now(), 90);
            playbackController.getTime.returns(90);
            override.updateBufferLevel();
            clock.tick(13000);
            expect(playheadClock.getTime(now())).to.be.closeTo(103, 1e-6);
            clock.tick(20000);
            expect(playheadClock.getTime(now())).to.be.closeTo(111, 1e-6);
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.equal(8);
        });

        it('a seek of the viewer\'s forward within the buffer in the trailing phase plays the credit from the target', function () {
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

            playheadClock.seek(now(), 106);
            playbackController.getTime.returns(106);
            override.updateBufferLevel();
            clock.tick(6000);
            expect(playheadClock.getTime(now())).to.be.closeTo(112, 1e-6);
            clock.tick(20000);
            expect(playheadClock.getTime(now())).to.be.closeTo(118, 1e-6);
        });
    });

    // END-12. A defended stream's end, and with it the element's `ended`, waits until the playhead clock gets to the end
    // of the plan: where the stream's media and its mock buffer end. A shorter member of an anonymity set sends its last
    // trailing padding a buffer target before a longer member's playhead gets to the end of its media, and a longer
    // member's media can end short of the plan's last segment.
    describe('the end of the stream', function () {
        let playheadClock, mediaSource;

        function now() {
            return Date.now() / 1000;
        }

        // A SourceBuffer that holds media from 0 to `endInSeconds`.
        function sourceBuffer(endInSeconds) {
            return { updating: false, buffered: { length: 1, start: () => 0, end: () => endInSeconds } };
        }

        beforeEach(function () {
            clock.restore();
            clock = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
            playheadClock = createPlayheadClock();
            dodgeHandler.getPlayheadClock = () => playheadClock;
            dashHandler.getIsDefended = sinon.stub().returns(true);
            // The real playhead stands at the end of the member's content, at 100.
            mockParent.getRangeAt = sinon.stub().returns({ start: 0, end: 100 });
            mediaSource = { readyState: 'open', duration: 120, sourceBuffers: [sourceBuffer(100), sourceBuffer(99.98)] };
            mockParent.getMediaSource = () => mediaSource;
            playbackController.seek = sinon.stub();
            dodgeHandler.markPlaybackAtPlanEnd = sinon.stub();
            playheadClock.play(now(), 90);
            // Where the media ends, as the stream has reported it while it played.
            playheadClock.setEnd('video', 100);
        });

        // Stream at the completion fired again: it asks whether the end still waits, and once no stream's does it
        // fires STREAM_BUFFERING_COMPLETED, at which DodgeHandler has the buffer controllers put the element at the
        // end of the plan and StreamController then ends the media source, all in the same task.
        function endMediaSourceAtCompletion() {
            mockParent.setIsBufferingCompleted.callsFake(() => {
                if (!override.holdsStreamEnd()) {
                    override.playToTheEnd();
                    mediaSource.readyState = 'ended';
                    mediaSource.duration = 100;
                }
            });
        }

        // Two trailing buffer directives of 4 s each, the last response in: the parent's completion is handed back.
        function finishTrailingPadding() {
            mockParent.getIsBufferingCompleted.returns(true);
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            dashHandler.getIsTrailing.returns(false);
            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 1, representation: { segmentDuration: 4 }
            });
            override.updateBufferLevel();
            mockParent.setIsBufferingCompleted.resetHistory();
        }

        it('a shorter member\'s end waits until the clock has played through the trailing credit, and the completion fires again there', function () {
            finishTrailingPadding();
            expect(override.getIsBufferingCompleted()).to.be.true; // jshint ignore:line
            expect(override.holdsStreamEnd()).to.be.true; // jshint ignore:line

            clock.tick(17900);
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
            clock.tick(100);
            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
            expect(override.holdsStreamEnd()).to.be.false; // jshint ignore:line
        });

        // A member's real playhead runs behind the clock by what its own seeks across holes and stalls cost it, so the
        // element, left to end where the real playhead gets to the end of the media, would end after the clock gets
        // to the end of the plan, by the member's own amount. An internal seek puts it at the end of its media there,
        // and it ends at once. The seek comes while the media source is open, and the media source ends in the same
        // task: WebKitGTK's media backend took a seek after the end of the media source for a new start.
        it('puts the element at the end of its media by an internal seek at the end of the plan, before the media source ends', function () {
            finishTrailingPadding();
            endMediaSourceAtCompletion();
            playbackController.getTime.returns(99.7);
            let readyStateAtSeek = null;
            playbackController.seek = sinon.spy(() => {
                readyStateAtSeek = mediaSource.readyState;
            });
            override.holdsStreamEnd();
            clock.tick(17900);
            expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            clock.tick(100);
            expect(playbackController.seek.calledOnceWith(100.001, false, true)).to.be.true; // jshint ignore:line
            expect(readyStateAtSeek).to.equal('open');
            expect(mediaSource.readyState).to.equal('ended');
            expect(dodgeHandler.markPlaybackAtPlanEnd.calledOnce).to.be.true; // jshint ignore:line
            expect(dodgeHandler.markPlaybackAtPlanEnd.calledBefore(playbackController.seek)).to.be.true; // jshint ignore:line
        });

        // MediaSource.endOfStream() sets the duration to the largest end of what the SourceBuffers hold, where the
        // element ends. It is put a millisecond past that end before, past every media type's media: Firefox, put at
        // the very end of an audio that ends after the video, played it out through its audio output before it
        // ended, 0.25 s later than a millisecond past it (plain MSE, a corpus title's last segments, with sound).
        it('puts the element a millisecond past the largest end of what the SourceBuffers hold, past every media type\'s media', function () {
            finishTrailingPadding();
            clock.tick(18000);
            mediaSource.sourceBuffers = [sourceBuffer(99.98), sourceBuffer(100.02)];
            playbackController.getTime.returns(99.7);
            override.playToTheEnd();
            expect(playbackController.seek.calledOnceWith(100.021, false, true)).to.be.true; // jshint ignore:line
        });

        // MediaSourceController.signalEndOfStream ends nothing while a SourceBuffer updates; moved, the element would
        // wait at the end of an open media source. The last append's stream comes here again once it has ended.
        it('moves nothing while a SourceBuffer updates', function () {
            finishTrailingPadding();
            clock.tick(18000);
            playbackController.getTime.returns(99.7);
            mediaSource.sourceBuffers[1].updating = true;
            override.playToTheEnd();
            mediaSource.sourceBuffers[0] = { updating: false, buffered: { length: 0 } };
            override.playToTheEnd();
            expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            expect(dodgeHandler.markPlaybackAtPlanEnd.called).to.be.false; // jshint ignore:line
        });

        // A seek of the viewer's past the end of a member's own content clears its buffer and resumes the plan in its
        // trailing padding, which appends nothing: MediaSourceController.signalEndOfStream ends no media source while
        // a SourceBuffer holds nothing. The media source is ended at the end of the plan here, and the element put at
        // the end of the media first, as where every SourceBuffer holds media: the end of the media source brings the
        // duration back to the end of the media, and a duration below the element's position moves the element there,
        // a seek dash.js takes for the viewer's unless an internal seek is under way
        // (PlaybackController._onPlaybackSeeking).
        it('where a SourceBuffer holds nothing, puts the element a millisecond past the end of the media and then ends the media source', function () {
            finishTrailingPadding();
            clock.tick(18000);
            playbackController.getTime.returns(100.05);
            mediaSource.sourceBuffers = [{ updating: false, buffered: { length: 0 } }, sourceBuffer(100.02)];
            mediaSource.endOfStream = sinon.spy(() => {
                mediaSource.readyState = 'ended';
                mediaSource.duration = 100.02;
            });
            override.playToTheEnd();
            expect(playbackController.seek.calledOnceWith(100.021, false, true)).to.be.true; // jshint ignore:line
            expect(mediaSource.endOfStream.calledOnce).to.be.true; // jshint ignore:line
            expect(playbackController.seek.calledBefore(mediaSource.endOfStream)).to.be.true; // jshint ignore:line
            expect(dodgeHandler.markPlaybackAtPlanEnd.calledOnce).to.be.true; // jshint ignore:line
        });

        it('where every SourceBuffer holds nothing, puts the element at the media source\'s duration and then ends it', function () {
            finishTrailingPadding();
            clock.tick(18000);
            playbackController.getTime.returns(100.2);
            mediaSource.sourceBuffers = [{ updating: false, buffered: { length: 0 } }, { updating: false, buffered: { length: 0 } }];
            mediaSource.endOfStream = sinon.spy(() => {
                mediaSource.readyState = 'ended';
            });
            override.playToTheEnd();
            expect(playbackController.seek.calledOnceWith(120, false, true)).to.be.true; // jshint ignore:line
            expect(mediaSource.endOfStream.calledOnce).to.be.true; // jshint ignore:line
            expect(playbackController.seek.calledBefore(mediaSource.endOfStream)).to.be.true; // jshint ignore:line
        });

        // A seek past the end of the seek bar leaves the element at the duration, and dash.js seeks nowhere for the
        // element's own position (PlaybackController.seek), so no internal seek would be under way when the end of
        // the media source moves the element: Firefox, where no SourceBuffer holds anything, sets the duration to 0.
        it('where every SourceBuffer holds nothing and the element stands at the duration, puts it a millisecond short of it and then ends the media source', function () {
            finishTrailingPadding();
            clock.tick(18000);
            playbackController.getTime.returns(120);
            mediaSource.sourceBuffers = [{ updating: false, buffered: { length: 0 } }, { updating: false, buffered: { length: 0 } }];
            mediaSource.endOfStream = sinon.spy(() => {
                mediaSource.readyState = 'ended';
            });
            override.playToTheEnd();
            expect(playbackController.seek.calledOnceWith(119.999, false, true)).to.be.true; // jshint ignore:line
            expect(playbackController.seek.calledBefore(mediaSource.endOfStream)).to.be.true; // jshint ignore:line
        });

        it('ends no media source where a SourceBuffer holds nothing and the clock is not at the end of the plan', function () {
            finishTrailingPadding();
            clock.tick(18000);
            playheadClock.seek(now(), 50);
            mediaSource.sourceBuffers = [{ updating: false, buffered: { length: 0 } }, sourceBuffer(100.13)];
            mediaSource.endOfStream = sinon.spy();
            override.playToTheEnd();
            expect(mediaSource.endOfStream.called).to.be.false; // jshint ignore:line
            expect(playbackController.seek.called).to.be.false; // jshint ignore:line
        });

        // A seek of the viewer's back within what is buffered once the media source has ended leaves it ended; the
        // clock gets to the end of the plan again, and the element is put at the media source's duration.
        it('where the media source has ended already, puts the element at its duration', function () {
            finishTrailingPadding();
            clock.tick(18000);
            mediaSource.readyState = 'ended';
            mediaSource.duration = 100;
            playbackController.getTime.returns(99.7);
            override.playToTheEnd();
            expect(playbackController.seek.calledOnceWith(100, false, true)).to.be.true; // jshint ignore:line
        });

        // Left to play out what it is short of the end, the element would end that much after a set-mate's moved one.
        it('puts the element past the end where its real playhead waits a microsecond short of it', function () {
            finishTrailingPadding();
            clock.tick(18000);
            playbackController.getTime.returns(99.999999);
            override.playToTheEnd();
            expect(playbackController.seek.calledOnceWith(100.001, false, true)).to.be.true; // jshint ignore:line
        });

        // At the very end of the media is where Firefox's audio output still had something to do.
        it('puts the element past the end where its real playhead is at the end of its media already', async function () {
            finishTrailingPadding();
            endMediaSourceAtCompletion();
            override.holdsStreamEnd();
            await clock.tickAsync(18000);
            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
            expect(playbackController.seek.calledOnceWith(100.001, false, true)).to.be.true; // jshint ignore:line
            expect(dodgeHandler.markPlaybackAtPlanEnd.calledOnce).to.be.true; // jshint ignore:line
        });

        // A seek of the viewer's has moved the clock off the end of the plan, and the element stays where the viewer
        // put it.
        it('moves nothing where the clock is not at the end of the plan', function () {
            finishTrailingPadding();
            clock.tick(18000);
            playbackController.getTime.returns(50);
            playheadClock.seek(now(), 50);
            override.playToTheEnd();
            expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            expect(dodgeHandler.markPlaybackAtPlanEnd.called).to.be.false; // jshint ignore:line
        });

        // dash.js's own completion (BufferController._checkIfBufferingCompleted) does not come through the override:
        // where it comes with the clock at the end of the plan already, Stream fires STREAM_BUFFERING_COMPLETED at
        // once, and the element is put at the end all the same.
        it('puts the element at the end where the clock is at the end of the plan when Stream asks', function () {
            finishTrailingPadding();
            clock.tick(18000);
            playbackController.getTime.returns(99.7);
            expect(override.holdsStreamEnd()).to.be.false; // jshint ignore:line
            override.playToTheEnd();
            expect(playbackController.seek.calledOnceWith(100.001, false, true)).to.be.true; // jshint ignore:line
        });

        // The asking alone moves nothing: DodgeHandler and the gap controller ask too, and no end of the media
        // source follows their asking.
        it('holdsStreamEnd moves nothing by itself, the media source ended or not', async function () {
            finishTrailingPadding();
            clock.tick(18000);
            playbackController.getTime.returns(99.7);
            expect(override.holdsStreamEnd()).to.be.false; // jshint ignore:line
            mediaSource.readyState = 'ended';
            expect(override.holdsStreamEnd()).to.be.false; // jshint ignore:line
            await Promise.resolve();
            expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            expect(dodgeHandler.markPlaybackAtPlanEnd.called).to.be.false; // jshint ignore:line
        });

        // A period before the last ends where dash.js goes on to the next; holding it would hold the next period's
        // preloading back.
        it('does not hold the end of a period other than the last', function () {
            const settings = Settings(context).getInstance();
            const ofPeriod = (isLast) => DodgeBufferControllerOverride.call(
                { context, parent: mockParent, factory: {} },
                { dashHandler, playbackController, capabilities, type: 'video', settings, streamInfo: { isLast } });
            const last = ofPeriod(true);
            const earlier = ofPeriod(false);
            [last, earlier].forEach((o) => o.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.5 }));
            mockParent.getIsBufferingCompleted.returns(true);
            [last, earlier].forEach((o) => o.updateBufferLevel());
            expect(last.holdsStreamEnd()).to.be.true; // jshint ignore:line
            expect(earlier.holdsStreamEnd()).to.be.false; // jshint ignore:line
            last.reset();
            earlier.reset();
        });

        // The longest member's media ends a fraction short of the plan's last segment; the clock gets to the plan's end
        // with the duration variance (PACE-6), where a shorter member's does.
        it('a member that does not trail waits until the clock gets to the end of its media and the duration variance', function () {
            override.onBufferCycleLoaded({ representation: { segmentDuration: 2 }, actualDuration: 1.5 });
            mockParent.getIsBufferingCompleted.returns(true);
            override.updateBufferLevel();
            expect(override.holdsStreamEnd()).to.be.true; // jshint ignore:line

            clock.tick(10400);
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
            clock.tick(100);
            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
        });

        it('fires the completion once, however often the end is asked about', function () {
            finishTrailingPadding();
            override.holdsStreamEnd();
            clock.tick(5000);
            override.holdsStreamEnd();
            override.holdsStreamEnd();
            clock.tick(20000);
            expect(mockParent.setIsBufferingCompleted.callCount).to.equal(1);
        });

        it('waits through a pause of the viewer\'s, and fires once the clock gets there after playback resumes', function () {
            finishTrailingPadding();
            override.holdsStreamEnd();
            clock.tick(10000);
            playheadClock.pause(now());
            clock.tick(30000);
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
            playheadClock.play(now(), 100);
            clock.tick(7900);
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
            clock.tick(300);
            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
        });

        // The clock waits at the lowest end any media type reports; a stream whose own end lies past it ends there.
        it('ends where the clock stops for want of another media type\'s media, short of this stream\'s own end', function () {
            finishTrailingPadding();
            playheadClock.setEnd('audio', 104);
            override.holdsStreamEnd();
            clock.tick(14100);
            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
        });

        it('is not held while buffering has not completed, the trailing padding still going out', function () {
            mockParent.getIsBufferingCompleted.returns(true);
            dashHandler.getIsTrailing.returns(true);
            override.updateBufferLevel();
            expect(override.holdsStreamEnd()).to.be.false; // jshint ignore:line
            mockParent.getIsBufferingCompleted.returns(false);
            dashHandler.getIsTrailing.returns(false);
            override.reset();
            override.updateBufferLevel();
            expect(override.holdsStreamEnd()).to.be.false; // jshint ignore:line
        });

        it('is not held for a stream no defense covers', function () {
            finishTrailingPadding();
            dashHandler.getIsDefended.returns(false);
            expect(override.holdsStreamEnd()).to.be.false; // jshint ignore:line
        });

        // A plan buffered whole before playback starts, at a page that starts playback later, say: ended then, the
        // media source would have ended before the element is put at the end of the plan, and WebKitGTK takes a seek
        // after the end of the media source for a new start. The end waits, and is looked at again until the clock
        // runs.
        it('is held while playback has not started, and ends once the clock gets to the end of the plan', function () {
            finishTrailingPadding();
            playheadClock.forget();
            // Where the plan's media ends, reported while playback has not started.
            override.updateBufferLevel();
            expect(override.holdsStreamEnd()).to.be.true; // jshint ignore:line
            clock.tick(5000);
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
            playheadClock.play(now(), 90);
            clock.tick(17900);
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
            clock.tick(300);
            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
        });

        // A seek of the viewer's to where nothing is buffered takes the completion away (dash.js resets it); the stream
        // ends at the end of the plan when its buffering has completed again.
        it('fires nothing once the completion has gone', function () {
            finishTrailingPadding();
            override.holdsStreamEnd();
            mockParent.getIsBufferingCompleted.returns(false);
            clock.tick(30000);
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
        });

        it('reset() stops the watch', function () {
            finishTrailingPadding();
            override.holdsStreamEnd();
            override.reset();
            clock.tick(30000);
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
        });

        // StreamController's own end of playback looks every 200 ms, and the end waits on a look of its own (every
        // 250 ms, and when the clock is due at the end). A rate change between two looks brings the clock to the end
        // before the next: answered no there, StreamController's look could end playback first, at an element its real
        // playhead has taken to the period's end, as Firefox's and WebKit's can, and the element then ended twice.
        it('holds the end where the clock gets to the end of the plan between two looks, until the next hands it over', function () {
            finishTrailingPadding();
            override.holdsStreamEnd();
            clock.tick(17750);
            playheadClock.setRate(now(), 2);
            clock.tick(150);
            expect(playheadClock.getSecondsToStop(108, now())).to.equal(0);
            expect(override.holdsStreamEnd()).to.be.true; // jshint ignore:line
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
            clock.tick(100);
            expect(mockParent.setIsBufferingCompleted.calledOnceWith(true)).to.be.true; // jshint ignore:line
            expect(override.holdsStreamEnd()).to.be.false; // jshint ignore:line
        });

        // A seek of the viewer's into the media source's duration past the media (see below) leaves the element past
        // the end of its media. MediaSource.endOfStream() would bring the duration back under it, and the element
        // would seek there after the media source has ended, which WebKitGTK's media backend takes for a new start.
        it('puts back just past the end of its media an element a seek of the viewer\'s has left further past it', function () {
            finishTrailingPadding();
            clock.tick(18000);
            playbackController.getTime.returns(100.1);
            override.playToTheEnd();
            expect(playbackController.seek.calledOnceWith(100.001, false, true)).to.be.true; // jshint ignore:line
            expect(dodgeHandler.markPlaybackAtPlanEnd.calledOnce).to.be.true; // jshint ignore:line
        });

        // WebKit's element ends where its playhead gets to the media source's duration, the media source open or not
        // (HTMLMediaElement's ended playback; Safari's media backend pauses there), where Chrome's and Firefox's wait
        // for the end of the stream. dash.js sets the duration the MPD gives, where a member's media ends: a shorter
        // member's element ended at the end of its own content, its trailing padding still to go out (END-14).
        describe('the media source\'s duration', function () {

            beforeEach(function () {
                mediaSource.duration = 100;
            });

            it('is put past the end of the media at a level update', function () {
                override.updateBufferLevel();
                expect(mediaSource.duration).to.equal(100.25);
            });

            // Each assignment can fire `durationchange` at the element, at a moment of the member's own level updates.
            it('is not set again while it stands where it would be put', function () {
                let sets = 0;
                let durationInSeconds = 100;
                Object.defineProperty(mediaSource, 'duration', {
                    get: () => durationInSeconds,
                    set: (value) => {
                        sets++;
                        durationInSeconds = value;
                    },
                    configurable: true
                });
                override.updateBufferLevel();
                override.updateBufferLevel();
                expect(durationInSeconds).to.equal(100.25);
                expect(sets).to.equal(1);
            });

            it('is put past the largest end of the media, of whichever media type', function () {
                mediaSource.sourceBuffers = [sourceBuffer(99.98), sourceBuffer(100.02)];
                mediaSource.duration = 100.02;
                override.updateBufferLevel();
                expect(mediaSource.duration).to.be.closeTo(100.27, 1e-9);
            });

            // Every member of a set has its duration put past its own at startup, not where an append brings its own
            // media to its end, a moment its content's length sets.
            it('is put past the declared duration at the first level update, before any media is in', function () {
                const declared = DodgeBufferControllerOverride.call({ context, parent: mockParent, factory: {} }, {
                    dashHandler, playbackController, capabilities, type: 'video',
                    settings: Settings(context).getInstance(),
                    streamInfo: { id: 'stream-1', manifestInfo: { duration: 100, isDynamic: false } }
                });
                mediaSource.sourceBuffers = [{ updating: false, buffered: { length: 0 } }];
                declared.updateBufferLevel();
                expect(mediaSource.duration).to.equal(100.25);
                mediaSource.sourceBuffers = [sourceBuffer(99.97)];
                declared.updateBufferLevel();
                expect(mediaSource.duration).to.equal(100.25);
                declared.reset();
            });

            // A member's last audio frame often ends a few milliseconds past the declared duration. The duration
            // stays where startup put it: moved to follow it, it changed (and the element fired `durationchange`) where
            // an append brought that member's own media to its end.
            it('is not moved where the media ends a little past the declared duration', function () {
                const declared = DodgeBufferControllerOverride.call({ context, parent: mockParent, factory: {} }, {
                    dashHandler, playbackController, capabilities, type: 'audio',
                    settings: Settings(context).getInstance(),
                    streamInfo: { id: 'stream-1', manifestInfo: { duration: 100, isDynamic: false } }
                });
                mediaSource.sourceBuffers = [{ updating: false, buffered: { length: 0 } }];
                declared.updateBufferLevel();
                expect(mediaSource.duration).to.equal(100.25);
                mediaSource.sourceBuffers = [sourceBuffer(99.97), sourceBuffer(100.021)];
                declared.updateBufferLevel();
                expect(mediaSource.duration).to.equal(100.25);
                declared.reset();
            });

            // The element is put a millisecond past the end of its media at the end of the plan, within the duration.
            it('is put past media that ends further past the declared duration than it is held', function () {
                const declared = DodgeBufferControllerOverride.call({ context, parent: mockParent, factory: {} }, {
                    dashHandler, playbackController, capabilities, type: 'audio',
                    settings: Settings(context).getInstance(),
                    streamInfo: { id: 'stream-1', manifestInfo: { duration: 100, isDynamic: false } }
                });
                mediaSource.sourceBuffers = [sourceBuffer(99.97), sourceBuffer(100.2495)];
                declared.updateBufferLevel();
                expect(mediaSource.duration).to.be.closeTo(100.4995, 1e-9);
                declared.reset();
            });

            it('is left where it lies far enough past the media already', function () {
                mediaSource.duration = 120;
                override.updateBufferLevel();
                expect(mediaSource.duration).to.equal(120);
            });

            it('is left for a stream no defense covers', function () {
                dashHandler.getIsDefended.returns(false);
                override.updateBufferLevel();
                expect(mediaSource.duration).to.equal(100);
            });

            // endOfStream() has brought the duration back to the end of the media at the end of the plan.
            it('is left once the media source has ended', function () {
                mediaSource.readyState = 'ended';
                override.updateBufferLevel();
                expect(mediaSource.duration).to.equal(100);
            });

            // MediaSource refuses a duration set while a SourceBuffer updates, a background pruning's removal say,
            // which ends with no append after it: the next level update, at the element's next timeupdate if no
            // sooner, sets it.
            it('waits while a SourceBuffer updates, and is moved at the next level update', function () {
                mediaSource.sourceBuffers[1].updating = true;
                override.updateBufferLevel();
                expect(mediaSource.duration).to.equal(100);
                mediaSource.sourceBuffers[1].updating = false;
                override.updateBufferLevel();
                expect(mediaSource.duration).to.equal(100.25);
            });

            // An append after the media source has ended (a seek of the viewer's back) opens it again, with the
            // duration endOfStream() gave it at the end of the media.
            it('is put past the media again once an append opens an ended media source', function () {
                override.updateBufferLevel();
                mediaSource.readyState = 'ended';
                mediaSource.duration = 100;
                mediaSource.readyState = 'open';
                override.updateBufferLevel();
                expect(mediaSource.duration).to.equal(100.25);
            });
        });
    });

    // PLAY-2. A defended video segment that would start after the buffer's end
    // has its first frame moved back to that end before it is appended, so the
    // buffer is continuous and the decoder plays across without a seek.
    // END-13: a source of several periods. The member's first period's media ends at 20 s, short of the period's
    // declared end at 24 s, and the second period's media runs from 24 s to 30 s.
    describe('a source of several periods', function () {
        let playheadClock, ranges, elementRanges, activeId, periodOverride;

        function now() {
            return Date.now() / 1000;
        }

        // BufferController.getRangeAt over `ranges`: the range holding `time`, or starting within the tolerance of it,
        // joined to the ranges after it across gaps within the tolerance.
        function rangeAt(time, tolerance) {
            const toler = !isNaN(tolerance) ? tolerance : 0.15;
            let first = -1;
            for (let i = 0; i < ranges.length && first < 0; i++) {
                if ((time >= ranges[i][0] && time < ranges[i][1]) || Math.abs(ranges[i][0] - time) <= toler) {
                    first = i;
                }
            }
            if (first < 0) {
                return null;
            }
            let end = ranges[first][1];
            for (let i = first + 1; i < ranges.length && ranges[i][0] - end <= toler; i++) {
                end = ranges[i][1];
            }
            return { start: ranges[first][0], end };
        }

        function createPeriodOverride(index = 1, start = 24) {
            return DodgeBufferControllerOverride.call(
                { context, parent: mockParent, factory: {} },
                { dashHandler, playbackController, capabilities, type: 'video', settings: Settings(context).getInstance(),
                    streamInfo: { id: 'p' + index, index, start, duration: 24 } });
        }

        beforeEach(function () {
            clock.restore();
            clock = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
            playheadClock = createPlayheadClock();
            dodgeHandler.getPlayheadClock = () => playheadClock;
            dashHandler.getIsDefended = sinon.stub().returns(true);
            ranges = [[0, 20], [24, 30]];
            mockParent.getRangeAt = rangeAt;
            mockParent.getBuffer = () => ({
                getBuffer: () => null,
                getAllBufferRanges: () => ({
                    length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1]
                })
            });
            // What the element can play, where every media type has media: this stream's own unless a test says
            // otherwise.
            elementRanges = null;
            dodgeHandler.getElementBufferedRanges = () => {
                const played = elementRanges || ranges;
                return { length: played.length, start: (i) => played[i][0], end: (i) => played[i][1] };
            };
            playbackController.seek = sinon.stub();
            playbackController.getTime.returns(18);
            // As in the player: StreamProcessor gives BufferController no stream controller, and PlaybackController
            // has the player's.
            playbackController.getStreamController = () => ({ getActiveStreamInfo: () => ({ id: activeId }) });
            activeId = 'p1';
            periodOverride = createPeriodOverride();
            playheadClock.play(now(), 18);
        });

        // A last period short enough to be buffered whole while the one before it plays: its stream tells the clock
        // nothing until its period plays, and its end waits until then too, so that the media source does not end
        // before the element is put at the end of the plan.
        it('holds the end of the last period\'s stream while the one before it plays', function () {
            activeId = 'p0';
            periodOverride.onBufferCycleLoaded({ representation: { segmentDuration: 6 }, actualDuration: 6 });
            mockParent.getIsBufferingCompleted.returns(true);
            periodOverride.updateBufferLevel();
            expect(periodOverride.holdsStreamEnd()).to.be.true; // jshint ignore:line
            periodOverride.reset();
        });

        it('tells the playhead clock nothing while its period is not the one that plays', function () {
            activeId = 'p0';
            playheadClock.setEnd('video', 22);
            periodOverride.updateBufferLevel();
            expect(playheadClock.getSecondsToStop(100, now())).to.be.closeTo(4, 1e-9);
        });

        it('tells the clock where its own media ends, from its start, while the element is short of it', function () {
            periodOverride.onBufferCycleLoaded({ representation: { segmentDuration: 6 }, actualDuration: 6 });
            playheadClock.setEnd('video', 20);
            periodOverride.updateBufferLevel();
            expect(playheadClock.getSecondsToStop(100, now())).to.be.closeTo(12, 1e-9);
        });

        // A period other than the last ends where the clock gets to its end. A member whose media runs without a hole
        // into the next period's, loaded ahead, had the clock go past the period's end; a member whose period is shorter
        // than its set's, its trailing padding carrying it to the period's end and a hole after its media, had it stand
        // there until the switch, the switch's own time apart. The end of the media from the period's end on is told in
        // both (END-13).
        describe('the end it tells the clock at the end of a period other than the last', function () {
            let first;

            beforeEach(function () {
                activeId = 'p0';
                first = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(),
                        streamInfo: { id: 'p0', index: 0, start: 0, duration: 24, isLast: false } });
            });

            afterEach(function () {
                first.reset();
            });

            it('is the next period\'s media where its own runs on into it', function () {
                ranges = [[0, 30]];
                first.updateBufferLevel();
                expect(playheadClock.getSecondsToStop(100, now())).to.be.closeTo(12, 1e-9);
            });

            it('is the next period\'s media where its own ends short of the period\'s end and its trailing padding carries it there', function () {
                dashHandler.getIsTrailing.returns(true);
                first.onPaddingLoaded({ trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 } });
                first.updateBufferLevel();
                expect(playheadClock.getSecondsToStop(100, now())).to.be.closeTo(12, 1e-9);
            });

            it('is the period\'s end where the next period has no media there yet', function () {
                ranges = [[0, 20]];
                dashHandler.getIsTrailing.returns(true);
                first.onPaddingLoaded({ trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 } });
                first.updateBufferLevel();
                expect(playheadClock.getSecondsToStop(100, now())).to.be.closeTo(6, 1e-9);
            });

            it('is its own where its media and credit end short of the period\'s end', function () {
                first.updateBufferLevel();
                expect(playheadClock.getSecondsToStop(100, now())).to.be.closeTo(2, 1e-9);
            });

            it('is the period\'s end where its media ends a millisecond short of it', function () {
                ranges = [[0, 24 - 0.001]];
                first.updateBufferLevel();
                expect(playheadClock.getSecondsToStop(100, now())).to.be.closeTo(6, 1e-9);
            });
        });

        // A release's credit gives way as its append adds to the media the level counts, and a period ahead of the
        // playhead counts its own media from its start, none before its first segment has gone in. Measured against
        // the SourceBuffer's end, the credit gave way while its own media counted nothing, and by the hole after the
        // earlier period's media too: the level dipped by the segment in a member whose append was under way at a
        // tick, where a set-mate's had ended (PACE-13, END-13).
        it('counts a release at its nominal duration while its append goes in, its first included', async function () {
            const level = () => periodOverride._getRealBufferLengthInSeconds(18, 1.5) +
                mockParent.setMockBuffer.lastCall.args[0];
            ranges = [[0, 20]];
            mockParent.appendToBuffer.returns(new Promise(() => {}));
            periodOverride._onMediaFragmentLoaded({
                chunk: { segmentType: HTTPRequest.MEDIA_SEGMENT_TYPE, representation: { id: 'v', segmentDuration: 6 } },
                request: { buffer: true, trail: false }
            });
            for (let i = 0; i < 10; i++) {
                await Promise.resolve();
            }
            expect(mockParent.appendToBuffer.called).to.be.true; // jshint ignore:line
            expect(level()).to.be.closeTo(12, 1e-9);
            ranges = [[0, 20], [24, 27]];
            periodOverride.updateBufferLevel();
            expect(level()).to.be.closeTo(12, 1e-9);
            ranges = [[0, 20], [24, 30]];
            periodOverride.updateBufferLevel();
            expect(level()).to.be.closeTo(12, 1e-9);
        });

        it('measures the real media ahead from its start while the element is short of it', function () {
            periodOverride.onBufferCycleLoaded({ representation: { segmentDuration: 6 }, actualDuration: 6 });
            expect(periodOverride._getRealBufferLengthInSeconds(18, 1.5)).to.be.closeTo(12, 1e-9);
            activeId = 'p0';
            expect(periodOverride._getRealBufferLengthInSeconds(18, 1.5)).to.be.closeTo(12, 1e-9);
        });

        // What is buffered at a period's start before its first release is the earlier period's media: its last audio
        // frame can end a few milliseconds past the start, where the append window lets it, and a member whose earlier
        // period is shorter than its set's has none there. Counted, the period's level before its first segment read
        // about 10 ms apart in audio between such a member and the others.
        it('before its first release counts none of what is buffered at its start, the earlier period\'s', function () {
            ranges = [[0, 24.0107]];
            expect(periodOverride._getRealBufferLengthInSeconds(18, 1.5)).to.be.closeTo(6, 1e-9);
            ranges = [[0, 30]];
            periodOverride.onBufferCycleLoaded({ representation: { segmentDuration: 6 }, actualDuration: 6 });
            expect(periodOverride._getRealBufferLengthInSeconds(18, 1.5)).to.be.closeTo(12, 1e-9);
        });

        it('measures it as dash.js does once the element is in the period, and in the first period', function () {
            mockParent._getRealBufferLengthInSeconds.returns(5);
            expect(periodOverride._getRealBufferLengthInSeconds(25, 1.5)).to.equal(5);
            expect(createPeriodOverride(0, 0)._getRealBufferLengthInSeconds(18, 1.5)).to.equal(5);
            // A first period that starts later than 0, the element before it after a seek there.
            expect(createPeriodOverride(0, 24)._getRealBufferLengthInSeconds(18, 1.5)).to.equal(5);
        });

        describe('playFromPeriodStart', function () {

            it('puts an element standing at the end of its media short of the period at the period\'s start', function () {
                playbackController.getTime.returns(20);
                expect(periodOverride.playFromPeriodStart()).to.be.true; // jshint ignore:line
                expect(playbackController.seek.calledOnceWith(24, false, true)).to.be.true; // jshint ignore:line
            });

            it('puts it at the period\'s first media where that begins shortly after the start', function () {
                ranges = [[0, 20], [24.04, 30]];
                playbackController.getTime.returns(20);
                periodOverride.playFromPeriodStart();
                expect(playbackController.seek.calledOnceWith(24.04, false, true)).to.be.true; // jshint ignore:line
            });

            it('puts it at the period\'s start where the period\'s media begins later than smallGapLimit after it', function () {
                ranges = [[0, 20], [26, 30]];
                playbackController.getTime.returns(20);
                periodOverride.playFromPeriodStart();
                expect(playbackController.seek.calledOnceWith(24, false, true)).to.be.true; // jshint ignore:line
            });

            it('waits for the media the element has left before the hole to play', function () {
                playbackController.getTime.returns(19);
                expect(periodOverride.playFromPeriodStart()).to.be.true; // jshint ignore:line
                clock.tick(999);
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
                playbackController.getTime.returns(20);
                clock.tick(2);
                expect(playbackController.seek.calledOnceWith(24, false, true)).to.be.true; // jshint ignore:line
            });

            // Firefox's buffered ranges joined a member's last audio frames to the end of its video, 52 ms on, where
            // its playhead stood, the audio having run out: waited for, that media never played, and the element stood
            // at the end of the earlier period for good (a source of two periods in Firefox, four rounds of six).
            it('puts it at the period\'s start where it stands short of the end of its ranges and does not play on', function () {
                elementRanges = [[0, 20], [24, 30]];
                playbackController.getTime.returns(19.948);
                expect(periodOverride.playFromPeriodStart()).to.be.true; // jshint ignore:line
                clock.tick(40);
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
                clock.tick(20);
                expect(playbackController.seek.calledOnceWith(24, false, true)).to.be.true; // jshint ignore:line
            });

            it('leaves an element whose media runs on into the period alone', function () {
                ranges = [[0, 30]];
                playbackController.getTime.returns(23.86);
                expect(periodOverride.playFromPeriodStart()).to.be.false; // jshint ignore:line
                clock.tick(1000);
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            });

            // Media that reaches the period's start leaves the element nothing short of the period: a hole after it is
            // the period's own, the gap controller's.
            it('leaves an element whose media reaches the period\'s start alone', function () {
                ranges = [[0, 24], [24.02, 30]];
                playbackController.getTime.returns(23.97);
                expect(periodOverride.playFromPeriodStart()).to.be.false; // jshint ignore:line
                clock.tick(1000);
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            });

            // The element stands where the first of its media types runs out: a hole in another media type's media
            // before the period's start holds it there as one in this stream's would.
            it('puts it at the period\'s start where another media type\'s media ends short of it, this one\'s not', function () {
                ranges = [[0, 30]];
                elementRanges = [[0, 23.9], [24, 30]];
                playbackController.getTime.returns(23.9);
                expect(periodOverride.playFromPeriodStart()).to.be.true; // jshint ignore:line
                expect(playbackController.seek.calledOnceWith(24, false, true)).to.be.true; // jshint ignore:line
            });

            it('does not wait for media of this stream\'s own that the element cannot play', function () {
                ranges = [[0, 23.97], [24, 30]];
                elementRanges = [[0, 23.9], [24, 30]];
                playbackController.getTime.returns(23.9);
                periodOverride.playFromPeriodStart();
                expect(playbackController.seek.calledOnceWith(24, false, true)).to.be.true; // jshint ignore:line
            });

            it('leaves an element in the period alone', function () {
                playbackController.getTime.returns(24.5);
                expect(periodOverride.playFromPeriodStart()).to.be.false; // jshint ignore:line
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            });

            it('leaves the first period, a period that does not play, and a stream no defense covers to dash.js', function () {
                playbackController.getTime.returns(20);
                expect(createPeriodOverride(0, 0).playFromPeriodStart()).to.be.false; // jshint ignore:line
                activeId = 'p0';
                expect(periodOverride.playFromPeriodStart()).to.be.false; // jshint ignore:line
                activeId = 'p1';
                dashHandler.getIsDefended.returns(false);
                expect(periodOverride.playFromPeriodStart()).to.be.false; // jshint ignore:line
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            });

            it('reset() stops the wait', function () {
                playbackController.getTime.returns(19);
                periodOverride.playFromPeriodStart();
                periodOverride.reset();
                playbackController.getTime.returns(20);
                clock.tick(2000);
                expect(playbackController.seek.called).to.be.false; // jshint ignore:line
            });
        });
    });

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

        // While playback stalls the stream reads its whole buffer, which then holds up to the stall threshold: with a
        // page's threshold above two seconds, an overlap that far ahead may already have been read.
        it('moves an overlap within a page\'s stall threshold of the playhead, above two seconds', async function () {
            Settings(context).getInstance().update({ streaming: { buffer: { stallThreshold: 3 } } });
            playbackController.getTime.returns(10.0);
            const chunk = segmentAt(mid, 6, 185856);
            expect(await append(chunk)).to.not.equal(chunk);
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
            mockParent.getBuffer = () => ({ append: sinkAppend, getBuffer: () => null, getAllBufferRanges: () => null });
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

        // The buffered range at the playhead ends at `before` until the copy's append ends, and at `after` from then on.
        function bufferEndsMove(before, after, start = 0) {
            let endInSeconds = before;
            mockParent.getRangeAt = () => ({ start, end: endInSeconds });
            sinkAppend.callsFake(() => {
                endInSeconds = after;
                return Promise.resolve({});
            });
        }

        it('takes out of the mock buffer what a better copy adds to where the buffer the level reads ends, so the level stays where it was', async function () {
            // The copy goes in without an append event, so the mock buffer would not
            // hear of it; where it ends later than the copy it replaces, the level
            // would rise with it, by however each member's holes held its upgrades.
            bufferEndsMove(10.0, 10.133);
            mockParent.setMockBuffer.resetHistory();
            mockParent.updateBufferLevel.resetHistory();
            expect(await override.appendUpgrade(media(high))).to.be.true; // jshint ignore:line
            expect(mockParent.setMockBuffer.lastCall.args[0]).to.be.closeTo(-0.133, 1e-9);
            expect(mockParent.updateBufferLevel.calledAfter(mockParent.setMockBuffer)).to.be.true; // jshint ignore:line
        });

        it('leaves the mock buffer alone where a better copy moves nothing of where that buffer ends', async function () {
            bufferEndsMove(10.0, 10.0);
            mockParent.setMockBuffer.resetHistory();
            expect(await override.appendUpgrade(media(high))).to.be.true; // jshint ignore:line
            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
        });

        // A member whose first segment's first frame lies a little past the presentation's start has its element moved
        // there before playback; a better copy that starts earlier fills the time before the playhead. It added that to
        // the buffered time, and taken out of the mock buffer, it moved where the member's plan ends by as much against
        // a set-mate whose copy did not start earlier.
        it('leaves the mock buffer alone where a better copy adds time before the playhead', async function () {
            playbackController.getTime.returns(0.02);
            bufferEndsMove(2.02, 2.02, 0.02);
            sinkAppend.callsFake(() => {
                mockParent.getRangeAt = () => ({ start: 0, end: 2.02 });
                return Promise.resolve({ trace: [2.0, 2.02] });
            });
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

        // Dropped, not kept: a viewer's seek back would otherwise bring in a copy one member held and another had not.
        it('drops a held copy the playhead passed for good, so a seek back to it does not bring it in', async function () {
            await override._onMediaFragmentLoaded({ chunk: media(low, 1), request: {} });
            await override.appendUpgrade(media(high, 0));
            playheadClock.play(Date.now() / 1000, 0);
            playbackController.getTime.returns(2.5);
            // Any later upgrade looks over the held copies first.
            await override.appendUpgrade(media(high, 7));
            playheadClock.seek(Date.now() / 1000, 0);
            playbackController.getTime.returns(0);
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

    // dash.js answers a QuotaExceededError by lowering its buffer targets for good, stopping the scheduler and
    // resuming from the segment that did not fit; when it comes depends on the member's own bytes, so the members of
    // a set would schedule apart from then on. A defended stream keeps its targets and its plan's timing, clears the
    // media behind the playhead and appends the segment again once there is room (REL-11).
    describe('an append the SourceBuffer has no room for', function () {
        const QUOTA = { code: 22, message: 'QuotaExceededError' };
        let failures, ranges, buffered;

        beforeEach(function () {
            clock.restore();
            clock = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
            dashHandler.getIsDefended = sinon.stub().returns(true);
            // The playhead is at 100 s: all but a second behind it is cleared.
            ranges = [{ start: 0, end: 99 }];
            // What the SourceBuffer holds: media behind the playhead and ahead of it.
            buffered = [[0, 104]];
            mockParent.getBuffer = () => ({
                getBuffer: () => null,
                getAllBufferRanges: () => ({
                    length: buffered.length, start: (i) => buffered[i][0], end: (i) => buffered[i][1]
                })
            });
            mockParent.clearBuffers = sinon.stub().resolves();
            failures = new Map();
            // SourceBufferSink drops a chunk's bytes when its append fails.
            mockParent.appendToBuffer.callsFake((chunk) => {
                const left = failures.get(chunk) || 0;
                if (left > 0) {
                    failures.set(chunk, left - 1);
                    delete chunk.bytes;
                    override._handleAppendedError({ chunk, error: QUOTA });
                }
                return Promise.resolve();
            });
        });

        function release(index) {
            return {
                chunk: { index, bytes: new ArrayBuffer(8), representation: { id: 'video_1000k' }, homeRepresentationId: null },
                request: { index }
            };
        }

        it('is appended again once the media behind the playhead is cleared', async function () {
            const e = release(4);
            failures.set(e.chunk, 1);
            await override._onMediaFragmentLoaded(e);

            expect(mockParent.appendToBuffer.callCount).to.equal(2);
            expect(mockParent.appendToBuffer.secondCall.args[0]).to.equal(e.chunk);
            expect(mockParent.appendToBuffer.secondCall.args[1]).to.equal(e.request);
            expect(mockParent.clearBuffers.calledOnce).to.be.true; // jshint ignore:line
            expect(mockParent.clearBuffers.firstCall.args[0]).to.deep.equal(ranges);
            expect(mockParent.clearBuffers.firstCall.calledAfter(mockParent.appendToBuffer.firstCall) &&
                mockParent.clearBuffers.firstCall.calledBefore(mockParent.appendToBuffer.secondCall)).to.be.true; // jshint ignore:line
        });

        // MSE's removal runs on to the next keyframe after the end of the range it is given, so a clear ending inside
        // the segment the playhead plays takes out that segment's frames up to its end. The clear keeps the segment at
        // the playhead, as dash.js's own does (BufferController.getClearRanges), and ends half a segment before its
        // nominal start, where the next keyframe is its own wherever its first frame sits within half a segment of it.
        describe('with a declared segment duration', function () {
            function overrideWith(segmentDuration) {
                return DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1', start: 0 },
                        representationController: { getCurrentRepresentation: () => ({ segmentDuration }) } }
                );
            }

            async function clearedFor(segmentDuration, playheadInSeconds) {
                override = overrideWith(segmentDuration);
                playbackController.getTime.returns(playheadInSeconds);
                const e = release(60);
                failures.set(e.chunk, 1);
                await override._onMediaFragmentLoaded(e);
                return mockParent.clearBuffers.firstCall.args[0];
            }

            it('keeps the segment at the playhead when the playhead is more than a second into it', async function () {
                expect(await clearedFor(2, 101.5)).to.deep.equal([{ start: 0, end: 99 }]);
            });

            // Just past a segment's nominal start, before its first frame where its frames begin a little late, the
            // playhead plays the segment before: that one is kept too.
            it('keeps the segment before where the playhead is just past a nominal start', async function () {
                expect(await clearedFor(2, 100.05)).to.deep.equal([{ start: 0, end: 97 }]);
            });

            it('keeps a long segment at the playhead whole', async function () {
                expect(await clearedFor(6, 100.5)).to.deep.equal([{ start: 0, end: 93 }]);
            });

            it('keeps a second behind the playhead where that reaches back further', async function () {
                expect(await clearedFor(0.5, 100.2)).to.deep.equal([{ start: 0, end: 99.2 }]);
            });
        });

        it('leaves the buffer targets as they are, and dash.js\'s quota handling does not run', async function () {
            const settings = Settings(context).getInstance();
            const before = JSON.stringify(settings.get().streaming.buffer);
            const e = release(4);
            failures.set(e.chunk, 1);
            await override._onMediaFragmentLoaded(e);

            expect(mockParent._handleAppendedError.called).to.be.false; // jshint ignore:line
            expect(JSON.stringify(settings.get().streaming.buffer)).to.equal(before);
        });

        it('holds the releases behind it until it is in', async function () {
            const first = release(4);
            const second = release(5);
            failures.set(first.chunk, 1);
            override._onMediaFragmentLoaded(first);
            await override._onMediaFragmentLoaded(second);

            expect(mockParent.appendToBuffer.getCalls().map((c) => c.args[0].index)).to.deep.equal([4, 4, 5]);
        });

        it('while there is still no room, tries again a second later', async function () {
            const e = release(4);
            failures.set(e.chunk, 2);
            const done = override._onMediaFragmentLoaded(e);
            await clock.tickAsync(0);
            expect(mockParent.appendToBuffer.callCount).to.equal(2);

            await clock.tickAsync(999);
            expect(mockParent.appendToBuffer.callCount).to.equal(2);
            await clock.tickAsync(1);
            await done;
            expect(mockParent.appendToBuffer.callCount).to.equal(3);
            expect(mockParent.clearBuffers.callCount).to.equal(2);
        });

        it('a seek that clears the buffer ends the tries', async function () {
            const e = release(4);
            failures.set(e.chunk, Infinity);
            override._onMediaFragmentLoaded(e);
            await clock.tickAsync(0);
            const calls = mockParent.appendToBuffer.callCount;

            await override.prepareForPlaybackSeek();
            await clock.tickAsync(5000);
            expect(mockParent.appendToBuffer.callCount).to.equal(calls);
        });

        it('its bytes are put back at once, so a seek that ends the tries leaves the chunk whole', async function () {
            const e = release(4);
            const bytes = e.chunk.bytes;
            failures.set(e.chunk, Infinity);
            override._onMediaFragmentLoaded(e);
            await clock.tickAsync(0);

            await override.prepareForPlaybackSeek();
            await clock.tickAsync(5000);
            expect(e.chunk.bytes).to.equal(bytes);
        });

        it('with nothing behind the playhead to clear, it waits for the playhead and clears nothing', async function () {
            buffered = [[99.5, 110]];
            const e = release(4);
            failures.set(e.chunk, 1);
            const done = override._onMediaFragmentLoaded(e);
            await clock.tickAsync(0);
            expect(mockParent.clearBuffers.called).to.be.false; // jshint ignore:line
            expect(mockParent.appendToBuffer.callCount).to.equal(2);
            await done;
        });

        // dash.js's BufferController leaves a clear it is asked for in a SourceBuffer that holds nothing unsettled, and
        // dash.js's own answer would lower its buffer targets for good, at a moment of this member's own: the chain
        // holds the segment and tries again while the plan goes on, asking for no clear, until a seek or a switch.
        it('in a SourceBuffer with nothing to clear and nothing ahead of the playhead, it holds and tries again', async function () {
            buffered = [];
            const e = release(4);
            failures.set(e.chunk, Infinity);
            override._onMediaFragmentLoaded(e);
            override._onMediaFragmentLoaded(release(5));
            await clock.tickAsync(5000);

            expect(mockParent.clearBuffers.called).to.be.false; // jshint ignore:line
            expect(mockParent._handleAppendedError.called).to.be.false; // jshint ignore:line
            expect(mockParent.appendToBuffer.callCount).to.be.above(4);
            expect(mockParent.appendToBuffer.getCalls().every((c) => c.args[0] === e.chunk)).to.be.true; // jshint ignore:line
            expect(e.chunk.bytes).to.be.an.instanceof(ArrayBuffer);

            await override.prepareForPlaybackSeek();
            const calls = mockParent.appendToBuffer.callCount;
            await clock.tickAsync(5000);
            expect(mockParent.appendToBuffer.callCount).to.equal(calls);
        });

        // An init segment's chunk is kept and appended again as the same object, so a second hand-over can begin
        // before the first has settled.
        it('a chunk handed over again before its earlier append settles stays the chain\'s until the last does', async function () {
            const e = release(4);
            const settles = [];
            mockParent.appendToBuffer.callsFake(() => new Promise((resolve) => settles.push(resolve)));
            override._onMediaFragmentLoaded(e);
            await clock.tickAsync(0);
            await override.prepareForPlaybackSeek();
            override._onMediaFragmentLoaded(e);
            await clock.tickAsync(0);
            expect(settles.length).to.equal(2);

            settles[0]();
            await clock.tickAsync(0);
            override._handleAppendedError({ chunk: e.chunk, error: QUOTA });

            expect(mockParent._handleAppendedError.called).to.be.false; // jshint ignore:line
        });

        // A reset tears the chain down: an append that settles after it is no longer the chain's.
        it('a chunk whose append was under way at a reset is dash.js\'s again', async function () {
            const e = release(4);
            mockParent.appendToBuffer.callsFake(() => new Promise(() => {}));
            override._onMediaFragmentLoaded(e);
            await clock.tickAsync(0);
            override.reset();
            override._handleAppendedError({ chunk: e.chunk, error: QUOTA });

            expect(mockParent._handleAppendedError.calledOnce).to.be.true; // jshint ignore:line
        });

        it('says once, naming the segment, that it holds a segment with no room and nothing around the playhead', async function () {
            const loggerSpy = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
            };
            const getLogger = sinon.stub(Debug(context).getInstance(), 'getLogger').returns(loggerSpy);
            try {
                override = DodgeBufferControllerOverride.call(
                    { context, parent: mockParent, factory: {} },
                    { dashHandler, playbackController, capabilities, type: 'video',
                        settings: Settings(context).getInstance(), streamInfo: { id: 'stream-1' } }
                );
            } finally {
                getLogger.restore();
            }
            buffered = [];
            const e = release(4);
            failures.set(e.chunk, Infinity);
            override._onMediaFragmentLoaded(e);
            await clock.tickAsync(5000);

            const held = loggerSpy.error.getCalls().filter((c) => c.args.join(' ').includes('no room for video segment 4'));
            expect(held.length).to.equal(1);
            await override.prepareForPlaybackSeek();
        });

        // Only what the module's own chain hands over is appended again, dash.js's init append from its cache, say,
        // is not.
        it('a QuotaExceededError of a chunk the chain did not hand over is dash.js\'s', function () {
            const e = { chunk: release(4).chunk, error: QUOTA };
            override._handleAppendedError(e);

            expect(mockParent._handleAppendedError.calledOnceWith(e)).to.be.true; // jshint ignore:line
        });

        it('an append error other than a QuotaExceededError is dash.js\'s', function () {
            const e = { chunk: release(4).chunk, error: { code: 9, message: 'other' } };
            override._handleAppendedError(e);

            expect(mockParent._handleAppendedError.calledOnceWith(e)).to.be.true; // jshint ignore:line
        });

        it('a QuotaExceededError of a stream no defense covers is dash.js\'s', function () {
            dashHandler.getIsDefended.returns(false);
            const e = { chunk: release(4).chunk, error: QUOTA };
            override._handleAppendedError(e);

            expect(mockParent._handleAppendedError.calledOnceWith(e)).to.be.true; // jshint ignore:line
        });
    });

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

        // A malformed MPD's representation can declare no segment duration: a credit of nothing would hold the level at
        // the end before the append.
        it('credits nothing for a release whose representation declares no segment duration', function () {
            dashHandler.getIsDefended = sinon.stub().returns(true);
            mockParent.appendToBuffer.returns(new Promise(() => {}));
            override._onMediaFragmentLoaded({
                chunk: { segmentType: HTTPRequest.MEDIA_SEGMENT_TYPE, representation: { id: 'v', segmentDuration: 0 } },
                request: { buffer: true, trail: false }
            });
            expect(mockParent.setMockBuffer.called).to.be.false; // jshint ignore:line
            expect(mockParent.updateBufferLevel.called).to.be.false; // jshint ignore:line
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

            // Its own stream's: a period loading while an earlier one plays has a SourceBuffer of its own.
            expect(dodgeHandler.setLastInitializedRepresentation.calledOnceWith('video', 'video_1000k', 'stream-1')).to.be.true; // jshint ignore:line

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

        // SourceBufferSink.abort() (a seek, a switch) drops the appends queued behind the one in progress without
        // settling them: a release queued behind an init append the chain did not wait for never ended, and every
        // release after it waited behind it, the picture frozen while the plan went on.
        it('a release after an init waits until the init\'s append has ended', async function () {
            const order = [];
            recordOrder(order);
            let endInit;
            mockParent._onInitFragmentLoaded.callsFake(function (e) {
                order.push('parentInit:' + e.chunk.label);
                return new Promise((resolve) => {
                    endInit = () => {
                        order.push('initEnded');
                        resolve();
                    };
                });
            });

            const pInit = override._onInitFragmentLoaded({
                chunk: { representation: homeRep, homeRepresentationId: null, label: 'init1' }
            });
            const pMedia = override._onMediaFragmentLoaded({
                chunk: { representation: homeRep, homeRepresentationId: null, name: 'segA' }, request: {}
            });
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(order.join(' > ')).to.equal('parentInit:init1');
            endInit();
            await Promise.all([pInit, pMedia]);

            expect(order.join(' > ')).to.equal('parentInit:init1 > initEnded > append:segA');
        });

        // A seek to where nothing is buffered and a switch that replaces the buffer clear it. What was chained
        // before belongs to the media cleared: appended after the clear, it lands where the new media does not
        // continue it, and its duration would set the variance afresh (PACE-6) from the outgoing media, each
        // member's own. And SourceBufferSink.abort() drops the appends queued behind the one in progress
        // without settling them, so a release after the clear must not wait for what was chained before.
        ['prepareForPlaybackSeek', 'prepareForReplacementTrackSwitch'].forEach((clear) => {
            it('a release chained before ' + clear + ' is not appended after it', async function () {
                const order = [];
                recordOrder(order);
                let endFirst;
                mockParent.appendToBuffer = function (chunk) {
                    order.push('append:' + chunk.name);
                    return chunk.name === 'segA' ? new Promise((resolve) => {
                        endFirst = resolve;
                    }) : Promise.resolve();
                };
                const pA = override._onMediaFragmentLoaded({ chunk: { representation: homeRep, name: 'segA' }, request: {} });
                const pB = override._onMediaFragmentLoaded({ chunk: { representation: homeRep, name: 'segB' }, request: {} });
                await new Promise((resolve) => setTimeout(resolve, 0));
                override[clear]({ id: 'new' }, { id: 'old' });
                endFirst();
                await Promise.all([pA, pB]);

                expect(order.join(' > ')).to.equal('append:segA');
            });

            it('a release after ' + clear + ' does not wait for an append chained before it', async function () {
                const order = [];
                recordOrder(order);
                mockParent.appendToBuffer = function (chunk) {
                    order.push('append:' + chunk.name);
                    // The first append is one the sink dropped at its abort: it never settles.
                    return chunk.name === 'segA' ? new Promise(() => {}) : Promise.resolve();
                };
                override._onMediaFragmentLoaded({ chunk: { representation: homeRep, name: 'segA' }, request: {} });
                await new Promise((resolve) => setTimeout(resolve, 0));
                override[clear]({ id: 'new' }, { id: 'old' });
                const outcome = await Promise.race([
                    override._onMediaFragmentLoaded({ chunk: { representation: homeRep, name: 'segC' }, request: {} })
                        .then(() => 'appended'),
                    new Promise((resolve) => setTimeout(() => resolve('still waiting'), 100))
                ]);

                expect(outcome).to.equal('appended');
                expect(order.join(' > ')).to.equal('append:segA > append:segC');
            });
        });

        it('a quality override cut by a clear of the buffer appends nothing more of it', async function () {
            const order = [];
            recordOrder(order);
            mockParent.getInitChunkFromCache.withArgs('video_500k')
                .returns({ representation: altRep, label: 'altInit' });
            mockParent.getInitChunkFromCache.withArgs('video_1000k')
                .returns({ representation: homeRep, label: 'homeInit' });
            let endAltInit;
            mockParent.appendToBuffer = function (chunk) {
                order.push('append:' + (chunk.label || chunk.name));
                return chunk.label === 'altInit' ? new Promise((resolve) => {
                    endAltInit = resolve;
                }) : Promise.resolve();
            };
            const p = override._onMediaFragmentLoaded({
                chunk: { representation: altRep, homeRepresentationId: 'video_1000k', name: 'segA' }, request: {}
            });
            await new Promise((resolve) => setTimeout(resolve, 0));
            override.prepareForPlaybackSeek();
            endAltInit();
            await p;

            expect(order.join(' > ')).to.equal('changeType:video_500k > append:altInit');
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

    // dash.js's pruning removes media from the SourceBuffer every bufferPruningInterval. An append handed to the
    // SourceBufferSink while a remove is under way waits in the sink's queue, and SourceBufferSink.abort(), which every
    // quality switch calls, empties that queue without settling what it drops: the chain, which waits for each append it
    // hands over, waited for good, and every release after it with it. Through a real SourceBufferSink.
    describe('appends while dash.js removes media', function () {
        let sink, sourceBuffer, playheadClock;

        const low = { id: 'video_1000k', bandwidth: 1000000 };
        const high = { id: 'video_4000k', bandwidth: 4000000 };

        // A SourceBuffer whose operations end when the test ends them.
        function fakeSourceBuffer() {
            const listeners = [];
            return {
                updating: false,
                appended: [],
                buffered: { length: 0 },
                timestampOffset: 0,
                addEventListener(name, listener) {
                    if (name === 'updateend') {
                        listeners.push(listener);
                    }
                },
                removeEventListener(name, listener) {
                    const i = listeners.indexOf(listener);
                    if (i >= 0) {
                        listeners.splice(i, 1);
                    }
                },
                appendBuffer(bytes) {
                    this.updating = true;
                    this.appended.push(bytes.label);
                },
                remove() {
                    this.updating = true;
                },
                abort() {
                },
                end() {
                    this.updating = false;
                    listeners.slice().forEach((listener) => listener({}));
                }
            };
        }

        function bytes(label) {
            return { byteLength: 8, label };
        }

        function media(name, rep = low, index = 0) {
            return { representation: rep, homeRepresentationId: null, segmentType: 'MediaSegment', index, start: 2 * index,
                end: 2 * index + 2, bytes: bytes(name) };
        }

        function tick() {
            return new Promise((resolve) => setTimeout(resolve, 0));
        }

        function settledWithin(promise, ms) {
            return Promise.race([
                promise.then(() => 'settled'),
                new Promise((resolve) => setTimeout(() => resolve('still waiting'), ms))
            ]);
        }

        beforeEach(async function () {
            sourceBuffer = fakeSourceBuffer();
            sink = SourceBufferSink(context).create({
                mediaSource: { readyState: 'open', duration: 600, addSourceBuffer: () => sourceBuffer, removeSourceBuffer() {} },
                textController: new TextControllerMock()
            });
            await sink.initializeForFirstUse({ type: 'video', codec: 'video/mp4;codecs="avc1.640028"',
                streamInfo: { id: '1', start: 0, duration: 600 } });
            mockParent.getBuffer = () => sink;
            mockParent.appendToBuffer = (chunk, request) => sink.append(chunk, request);
            mockParent._onInitFragmentLoaded.callsFake((e) => sink.append(e.chunk));
            playheadClock = createPlayheadClock();
            dodgeHandler.getPlayheadClock = () => playheadClock;
            dashHandler.getIsDefended = sinon.stub().returns(true);
            playbackController.getTime.returns(0);
        });

        afterEach(function () {
            sink.reset();
        });

        it('a release handed over during a remove is appended after a quality switch\'s abort, and the releases after it follow', async function () {
            sink.remove({ start: 0, end: 10 });
            const first = override._onMediaFragmentLoaded({ chunk: media('segA'), request: {} });
            await tick();
            sink.abort();
            sourceBuffer.end(); // the remove
            await tick();
            sourceBuffer.end(); // segA, if it went in
            const second = override._onMediaFragmentLoaded({ chunk: media('segB', low, 1), request: {} });
            await tick();
            sourceBuffer.end();

            expect(await settledWithin(Promise.all([first, second]), 100)).to.equal('settled');
            expect(sourceBuffer.appended).to.deep.equal(['segA', 'segB']);
        });

        it('an init handed over during a remove is appended after a quality switch\'s abort', async function () {
            sink.remove({ start: 0, end: 10 });
            const init = override._onInitFragmentLoaded({
                chunk: { representation: low, homeRepresentationId: null, segmentType: 'InitializationSegment',
                    bytes: bytes('init') }
            });
            await tick();
            sink.abort();
            sourceBuffer.end();
            await tick();
            sourceBuffer.end();

            expect(await settledWithin(init, 100)).to.equal('settled');
            expect(sourceBuffer.appended).to.deep.equal(['init']);
        });

        it('a quality override whose media is handed over during a remove completes after a quality switch\'s abort', async function () {
            // Hole closing, for a defended stream, would read these inits' bytes, which are not MP4.
            dashHandler.getIsDefended.returns(false);
            const alternate = { id: 'video_500k', bandwidth: 500000 };
            mockParent.getInitChunkFromCache.withArgs('video_500k').returns(
                { representation: alternate, segmentType: 'InitializationSegment', bytes: bytes('altInit') });
            mockParent.getInitChunkFromCache.withArgs('video_1000k').returns(
                { representation: low, segmentType: 'InitializationSegment', bytes: bytes('homeInit') });
            const chunk = Object.assign(media('segA', alternate), { homeRepresentationId: 'video_1000k' });
            const sandwich = override._onMediaFragmentLoaded({ chunk, request: {} });
            await tick();
            sourceBuffer.end(); // the alternate init
            sink.remove({ start: 0, end: 10 }); // the pruning begins before the media is handed over
            await tick();
            sink.abort();
            sourceBuffer.end(); // the remove
            await tick();
            sourceBuffer.end(); // segA, if it went in
            await tick();
            sourceBuffer.end(); // the home init

            expect(await settledWithin(sandwich, 100)).to.equal('settled');
            expect(sourceBuffer.appended).to.deep.equal(['altInit', 'segA', 'homeInit']);
        });

        it('a better copy handed over during a remove is appended after a quality switch\'s abort', async function () {
            const buffered = override._onMediaFragmentLoaded({ chunk: media('low0'), request: {} });
            await tick();
            sourceBuffer.end();
            await buffered;
            sink.remove({ start: 0, end: 10 });
            const upgrade = override.appendUpgrade(media('high0', high));
            await tick();
            sink.abort();
            sourceBuffer.end();
            await tick();
            sourceBuffer.end();

            expect(await settledWithin(upgrade, 100)).to.equal('settled');
            expect(sourceBuffer.appended).to.deep.equal(['low0', 'high0']);
        });

        it('a release waits out a remove the sink begins as the one before it ends', async function () {
            sink.remove({ start: 0, end: 10 });
            sink.remove({ start: 20, end: 30 });
            const release = override._onMediaFragmentLoaded({ chunk: media('segA'), request: {} });
            await tick();
            sourceBuffer.end(); // the first remove; the sink begins the second on this updateend
            await tick();
            const appendedDuringSecond = sourceBuffer.appended.slice();
            sink.abort();
            sourceBuffer.end(); // the second remove
            await tick();
            sourceBuffer.end(); // segA, if it went in

            expect(appendedDuringSecond).to.deep.equal([]);
            expect(await settledWithin(release, 100)).to.equal('settled');
            expect(sourceBuffer.appended).to.deep.equal(['segA']);
        });

        // A release that waits for a remove belongs to the media a seek then clears: it is not appended, and the chain
        // goes on with what comes after the seek.
        it('a release waiting for a remove is not appended after a seek clears the buffer, and the next release is', async function () {
            mockParent.prepareForPlaybackSeek.callsFake(() => sink.abort());
            sink.remove({ start: 0, end: 10 });
            const cleared = override._onMediaFragmentLoaded({ chunk: media('segA'), request: {} });
            await tick();
            const seek = override.prepareForPlaybackSeek();
            sourceBuffer.end(); // the remove; the abort follows it
            await seek;
            await tick();
            const next = override._onMediaFragmentLoaded({ chunk: media('segB', low, 1), request: {} });
            await tick();
            sourceBuffer.end(); // segB

            expect(await settledWithin(Promise.all([cleared, next]), 100)).to.equal('settled');
            expect(sourceBuffer.appended).to.deep.equal(['segB']);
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
            dashHandler.hasUnrequestedCycles.returns(true); // the seek resumes in content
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

        // Which padding trails at the end of the plan is the representation's: a member's own segment can be the
        // last request of the final cycle group at one representation and not at another. A deferral the plan of the
        // representation left set and a seek left in place would wait for its trailing padding for good after a
        // switch to a representation whose plan has none, the member's playback never ending.
        it('a switch outside the trailing phase lifts the deferral the representation left had set', async function () {
            mockParent.getIsBufferingCompleted.returns(true);
            await override._onInitFragmentLoaded({ chunk: { representation: { id: 'v1' }, homeRepresentationId: null } });
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);
            expect(override.getIsBufferingCompleted()).to.be.false; // jshint ignore:line
            // A seek replays the same representation's init: the deferral stands.
            await override._onInitFragmentLoaded({ chunk: { representation: { id: 'v1' }, homeRepresentationId: null } });
            expect(override.getIsBufferingCompleted()).to.be.false; // jshint ignore:line
            await override._onInitFragmentLoaded({ chunk: { representation: { id: 'v2' }, homeRepresentationId: null } });
            expect(override.getIsBufferingCompleted()).to.be.true; // jshint ignore:line
        });

        it('a switch in the trailing phase keeps the deferral', async function () {
            mockParent.getIsBufferingCompleted.returns(true);
            await override._onInitFragmentLoaded({ chunk: { representation: { id: 'v1' }, homeRepresentationId: null } });
            enterTrailing();
            await override._onInitFragmentLoaded({ chunk: { representation: { id: 'v2' }, homeRepresentationId: null } });
            dashHandler.getIsTrailing.returns(false);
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

        // END-13: a member that trails makes no append, and dash.js looks whether the period is buffered at an append
        // and where the scheduler next finds no request; the look is made at the last trailing response instead.
        it('has the parent look whether the period is buffered at the last trailing response, once the appends under way have ended', async function () {
            mockParent.getIsBufferingCompleted.returns(false);
            mockParent.segmentRequestingCompleted = sinon.stub();
            dashHandler.getCurrentIndex = () => 11;
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            expect(mockParent.segmentRequestingCompleted.called).to.be.false; // jshint ignore:line
            await Promise.resolve();

            expect(mockParent.segmentRequestingCompleted.calledOnceWith(11)).to.be.true; // jshint ignore:line
            expect(mockParent.setIsBufferingCompleted.called).to.be.false; // jshint ignore:line
        });

        it('does not have the parent look once the stream has been reset meanwhile', async function () {
            mockParent.getIsBufferingCompleted.returns(false);
            mockParent.segmentRequestingCompleted = sinon.stub();
            dashHandler.getCurrentIndex = () => 11;
            enterTrailing();
            dashHandler.getIsTrailing.returns(false);

            override.onPaddingLoaded({
                trail: true, buffer: true, trailingIndex: 0, representation: { segmentDuration: 4 }
            });
            override.reset();
            await Promise.resolve();

            expect(mockParent.segmentRequestingCompleted.called).to.be.false; // jshint ignore:line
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
            // deferral has to arm again or the second phase is the broken
            // case this whole mechanism exists to prevent.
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
