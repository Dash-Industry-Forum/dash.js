import GapController from '../../../../src/streaming/controllers/GapController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import Settings from '../../../../src/core/Settings.js';

import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import StreamControllerMock from '../../mocks/StreamControllerMock.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';

import chai from 'chai';
import sinon from 'sinon';

const expect = chai.expect;

const context = {};
const eventBus = EventBus(context).getInstance();

describe('GapController', function () {
    let gapController;
    let settings;
    let playbackControllerMock;
    let streamControllerMock;
    let videoModelMock;

    beforeEach(function () {
        settings = Settings(context).getInstance();
        playbackControllerMock = new PlaybackControllerMock();
        streamControllerMock = new StreamControllerMock();
        videoModelMock = new VideoModelMock();

        gapController = GapController(context).getInstance();
        gapController.setConfig({
            settings: settings,
            playbackController: playbackControllerMock,
            streamController: streamControllerMock,
            videoModel: videoModelMock
        });
    });

    afterEach(function () {
        gapController.reset();
        gapController = null;
        settings.reset();
    });

    describe('Method initialize', function () {
        it('should initialize the controller', function () {
            gapController.initialize();
        });
    });

    describe('Method setConfig', function () {
        it('should update config with provided settings', function () {
            const newSettings = Settings(context).getInstance();
            gapController.setConfig({
                settings: newSettings
            });
        });

        it('should handle null config', function () {
            gapController.setConfig(null);
        });

        it('should handle empty config', function () {
            gapController.setConfig({});
        });
    });

    describe('Method reset', function () {
        it('should reset the controller', function () {
            gapController.initialize();
            gapController.reset();
        });
    });

    describe('Event handling', function () {
        beforeEach(function () {
            gapController.initialize();
        });

        it('should handle WALLCLOCK_TIME_UPDATED event', function () {
            playbackControllerMock.getTime = sinon.stub().returns(10);
            streamControllerMock.getActiveStream = sinon.stub().returns({
                getStartTime: () => 0,
                getDuration: () => 100
            });
            streamControllerMock.getActiveStreamProcessors = sinon.stub().returns([{}]);
            playbackControllerMock.isSeeking = sinon.stub().returns(false);
            playbackControllerMock.isPaused = sinon.stub().returns(false);
            streamControllerMock.getIsStreamSwitchInProgress = sinon.stub().returns(false);
            streamControllerMock.getHasMediaOrInitialisationError = sinon.stub().returns(false);

            eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED);
        });

        it('should handle INITIAL_STREAM_SWITCH event', function () {
            eventBus.trigger(Events.INITIAL_STREAM_SWITCH);
        });

        it('should handle PLAYBACK_SEEKING event', function () {
            eventBus.trigger(Events.PLAYBACK_SEEKING);
        });

        it('should handle BUFFER_REPLACEMENT_STARTED event', function () {
            const streamInfo = { id: 'stream-1' };
            streamControllerMock.getActiveStreamInfo = sinon.stub().returns(streamInfo);

            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, {
                streamId: 'stream-1',
                mediaType: 'video'
            });
        });

        it('should handle TRACK_CHANGE_RENDERED event', function () {
            eventBus.trigger(Events.TRACK_CHANGE_RENDERED, {
                mediaType: 'video'
            });
        });

        it('should ignore BUFFER_REPLACEMENT_STARTED for different stream', function () {
            const streamInfo = { id: 'stream-1' };
            streamControllerMock.getActiveStreamInfo = sinon.stub().returns(streamInfo);

            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, {
                streamId: 'stream-2',
                mediaType: 'video'
            });
        });

        it('should handle TRACK_CHANGE_RENDERED with null event', function () {
            eventBus.trigger(Events.TRACK_CHANGE_RENDERED, null);
        });

        it('should handle TRACK_CHANGE_RENDERED without mediaType', function () {
            eventBus.trigger(Events.TRACK_CHANGE_RENDERED, {});
        });
    });

    describe('Gap detection and jumping', function () {
        beforeEach(function () {
            gapController.initialize();
            settings.update({
                streaming: {
                    gaps: {
                        jumpGaps: true,
                        smallGapLimit: 1.5,
                        threshold: 0.3,
                        enableStallFix: true,
                        stallSeek: 0.1,
                        jumpLargeGaps: false,
                        enableSeekFix: true
                    }
                }
            });
        });

        it('should not check for gaps when no active stream', function () {
            streamControllerMock.getActiveStream = sinon.stub().returns(null);
            const getTimeSpy = sinon.spy(playbackControllerMock, 'getTime');

            // Trigger enough wallclock updates that, if gap checks were enabled,
            // we would reach the THRESHOLD_TO_STALLS branch and call getTime().
            for (let i = 0; i < 15; i++) {
                eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED);
            }

            expect(getTimeSpy.notCalled).to.be.true;
        });

        it('should not check for gaps when paused', function () {
            streamControllerMock.getActiveStream = sinon.stub().returns({
                getStartTime: () => 0,
                getDuration: () => 100
            });
            streamControllerMock.getActiveStreamProcessors = sinon.stub().returns([{}]);
            playbackControllerMock.isPaused = sinon.stub().returns(true);
            const seekSpy = sinon.spy(playbackControllerMock, 'seek');

            for (let i = 0; i < 15; i++) {
                eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED);
            }

            expect(seekSpy.notCalled).to.be.true;
        });

        it('should not check for gaps when seeking', function () {
            streamControllerMock.getActiveStream = sinon.stub().returns({
                getStartTime: () => 0,
                getDuration: () => 100
            });
            streamControllerMock.getActiveStreamProcessors = sinon.stub().returns([{}]);
            playbackControllerMock.isSeeking = sinon.stub().returns(true);
            playbackControllerMock.isPaused = sinon.stub().returns(false);
            const seekSpy = sinon.spy(playbackControllerMock, 'seek');

            for (let i = 0; i < 15; i++) {
                eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED);
            }

            expect(seekSpy.notCalled).to.be.true;
        });

        it('should not check for gaps during stream switch', function () {
            streamControllerMock.getActiveStream = sinon.stub().returns({
                getStartTime: () => 0,
                getDuration: () => 100
            });
            streamControllerMock.getActiveStreamProcessors = sinon.stub().returns([{}]);
            streamControllerMock.getIsStreamSwitchInProgress = sinon.stub().returns(true);
            playbackControllerMock.isSeeking = sinon.stub().returns(false);
            playbackControllerMock.isPaused = sinon.stub().returns(false);
            const seekSpy = sinon.spy(playbackControllerMock, 'seek');

            for (let i = 0; i < 15; i++) {
                eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED);
            }

            expect(seekSpy.notCalled).to.be.true;
        });

        it('should not check for gaps when media error occurred', function () {
            streamControllerMock.getActiveStream = sinon.stub().returns({
                getStartTime: () => 0,
                getDuration: () => 100
            });
            streamControllerMock.getActiveStreamProcessors = sinon.stub().returns([{}]);
            streamControllerMock.getHasMediaOrInitialisationError = sinon.stub().returns(true);
            playbackControllerMock.isSeeking = sinon.stub().returns(false);
            playbackControllerMock.isPaused = sinon.stub().returns(false);
            const seekSpy = sinon.spy(playbackControllerMock, 'seek');

            for (let i = 0; i < 15; i++) {
                eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED);
            }

            expect(seekSpy.notCalled).to.be.true;
        });

        it('should not check for gaps when jumpGaps is disabled', function () {
            settings.update({
                streaming: {
                    gaps: {
                        jumpGaps: false
                    }
                }
            });

            streamControllerMock.getActiveStream = sinon.stub().returns({
                getStartTime: () => 0,
                getDuration: () => 100
            });
            streamControllerMock.getActiveStreamProcessors = sinon.stub().returns([{}]);
            playbackControllerMock.isSeeking = sinon.stub().returns(false);
            playbackControllerMock.isPaused = sinon.stub().returns(false);
            const seekSpy = sinon.spy(playbackControllerMock, 'seek');

            for (let i = 0; i < 15; i++) {
                eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED);
            }

            expect(seekSpy.notCalled).to.be.true;
        });
    });

    // Exposed so DodgeGapControllerOverride can replace it.
    describe('Method _gapJumpWaitMs, which the Dodge gap override replaces', function () {
        it('jumps a static stream\'s gap at once', function () {
            expect(gapController._gapJumpWaitMs({ timeUntilGapEnd: 0.5, isDynamic: false, playbackRate: 1 }))
                .to.equal(0);
        });

        it('waits for a dynamic stream until 0.1 s before the gap end', function () {
            expect(gapController._gapJumpWaitMs({ timeUntilGapEnd: 0.5, isDynamic: true, playbackRate: 1 }))
                .to.be.closeTo(400, 1e-9);
            expect(gapController._gapJumpWaitMs({ timeUntilGapEnd: 0.05, isDynamic: true, playbackRate: 1 }))
                .to.equal(0);
        });
    });
    
    describe('Method _shouldIgnoreSeekingState, which the Dodge gap override replaces', function () {
        let clock;

        beforeEach(function () {
            clock = sinon.useFakeTimers();
            settings.update({
                streaming: {
                    gaps: {
                        jumpGaps: true,
                        jumpLargeGaps: false,
                        smallGapLimit: 1.5,
                        threshold: 0.3,
                        seekOffset: 0,
                        checkInterval: 250,
                        enableStallFix: false,
                        enableSeekFix: true
                    }
                }
            });
            streamControllerMock.getActiveStream = sinon.stub().returns({ getStreamId: () => 'p0', getStartTime: () => 0, getDuration: () => 100, getPreloaded: () => false });
            streamControllerMock.getActiveStreamProcessors = sinon.stub().returns([{}]);
            streamControllerMock.getIsStreamSwitchInProgress = sinon.stub().returns(false);
            streamControllerMock.getHasMediaOrInitialisationError = sinon.stub().returns(false);
            streamControllerMock.getStreamForTime = sinon.stub().returns(null);
            // An element sought right before a hole of 0.1 s, still seeking.
            playbackControllerMock.isSeeking = sinon.stub().returns(true);
            playbackControllerMock.isPaused = sinon.stub().returns(false);
            playbackControllerMock.getIsDynamic = sinon.stub().returns(false);
            playbackControllerMock.getTimeToStreamEnd = sinon.stub().returns(90);
            playbackControllerMock.getStreamEndTime = sinon.stub().returns(100);
            playbackControllerMock.getTime = sinon.stub().returns(9.9);
            playbackControllerMock.seek = sinon.spy();
            const bounds = [[0, 10], [10.1, 20]];
            videoModelMock.getBufferRange = sinon.stub().returns({
                length: 2,
                start: i => bounds[i][0],
                end: i => bounds[i][1]
            });
            videoModelMock.getPlaybackRate = sinon.stub().returns(1);
            gapController.initialize();
            eventBus.trigger(Events.INITIAL_STREAM_SWITCH);
        });

        afterEach(function () {
            clock.restore();
        });

        function tickWallclock(times) {
            for (let i = 0; i < times; i++) {
                eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED, { isDynamic: false, time: new Date() });
            }
        }

        it('dash.js looks at a seeking element only right before the end of its period', function () {
            expect(gapController._shouldIgnoreSeekingState()).to.be.false;
            playbackControllerMock.getTime = sinon.stub().returns(99.8);
            expect(gapController._shouldIgnoreSeekingState()).to.be.true;
        });

        it('a seeking element right before a gap is left where it stands', function () {
            tickWallclock(20);
            clock.tick(1000);
            expect(playbackControllerMock.seek.notCalled).to.be.true;
        });

        it('a seeking element right before a gap has the gap jumped when the hook answers yes', function () {
            gapController._shouldIgnoreSeekingState = () => true;
            tickWallclock(20);
            clock.tick(1);
            expect(playbackControllerMock.seek.calledOnceWith(10.1, true, true)).to.be.true;
        });
    });

    describe('Method _shouldJumpGap, which the Dodge gap override replaces', function () {
        let clock;

        beforeEach(function () {
            clock = sinon.useFakeTimers();
            settings.update({
                streaming: {
                    gaps: {
                        jumpGaps: true,
                        jumpLargeGaps: false,
                        smallGapLimit: 1.5,
                        threshold: 0.3,
                        seekOffset: 0,
                        checkInterval: 250,
                        enableStallFix: false,
                        enableSeekFix: true
                    }
                }
            });
            streamControllerMock.getActiveStream = sinon.stub().returns({ getStreamId: () => 'p0', getStartTime: () => 0, getDuration: () => 100, getPreloaded: () => false });
            streamControllerMock.getActiveStreamProcessors = sinon.stub().returns([{}]);
            streamControllerMock.getIsStreamSwitchInProgress = sinon.stub().returns(false);
            streamControllerMock.getHasMediaOrInitialisationError = sinon.stub().returns(false);
            streamControllerMock.getStreamForTime = sinon.stub().returns(null);
            playbackControllerMock.isSeeking = sinon.stub().returns(false);
            playbackControllerMock.isPaused = sinon.stub().returns(false);
            playbackControllerMock.getIsDynamic = sinon.stub().returns(false);
            playbackControllerMock.getTimeToStreamEnd = sinon.stub().returns(90);
            playbackControllerMock.getStreamEndTime = sinon.stub().returns(100);
            playbackControllerMock.getTime = sinon.stub().returns(9.9);
            playbackControllerMock.seek = sinon.spy();
            // A hole of 0.1 s between two ranges, the playhead 0.1 s before it.
            const bounds = [[0, 10], [10.1, 20]];
            videoModelMock.getBufferRange = sinon.stub().returns({
                length: 2,
                start: i => bounds[i][0],
                end: i => bounds[i][1]
            });
            videoModelMock.getPlaybackRate = sinon.stub().returns(1);
            gapController.initialize();
            eventBus.trigger(Events.INITIAL_STREAM_SWITCH);
        });

        afterEach(function () {
            clock.restore();
        });

        // A quality switch that replaces the buffer (setRepresentationForTypeByIndex with forceReplace) fires
        // BUFFER_REPLACEMENT_STARTED, which turns gap jumping off until the new media is rendered. dash.js turned it back
        // on only at TRACK_CHANGE_RENDERED, which a switch within one adaptation set never brings: the stream stood at
        // its next hole for good.
        it('jumps gaps again once the quality a replacing switch brought is rendered, while a defense is active', function () {
            context._dodgeHandler = { isDodgeActive: () => true };
            streamControllerMock.getActiveStreamInfo = sinon.stub().returns({ id: 'p0' });
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { streamId: 'p0', mediaType: 'video' });
            eventBus.trigger(MediaPlayerEvents.QUALITY_CHANGE_RENDERED, { mediaType: 'video', streamId: 'p0' });
            clock.tick(251);
            delete context._dodgeHandler;
            expect(playbackControllerMock.seek.calledOnceWith(10.1, true, true)).to.be.true;
        });

        // dash.js's own behavior, left alone without a defense: the fault is upstream's.
        it('without a defense, jumps no gap after a replacing quality switch, as dash.js does', function () {
            streamControllerMock.getActiveStreamInfo = sinon.stub().returns({ id: 'p0' });
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { streamId: 'p0', mediaType: 'video' });
            eventBus.trigger(MediaPlayerEvents.QUALITY_CHANGE_RENDERED, { mediaType: 'video', streamId: 'p0' });
            clock.tick(251);
            expect(playbackControllerMock.seek.called).to.be.false;
        });

        it('jumps no gap while a replacing switch\'s media is not rendered yet', function () {
            streamControllerMock.getActiveStreamInfo = sinon.stub().returns({ id: 'p0' });
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { streamId: 'p0', mediaType: 'video' });
            clock.tick(251);
            expect(playbackControllerMock.seek.called).to.be.false;
        });

        it('dash.js jumps every gap', function () {
            expect(gapController._shouldJumpGap({ isToNextRange: true })).to.be.true;
            expect(gapController._shouldJumpGap({ isToNextRange: false })).to.be.true;
        });

        it('a hole ahead is asked about as a jump to the next range, and jumped when it answers yes', function () {
            const ask = sinon.spy(gapController, '_shouldJumpGap');
            clock.tick(251);
            // At the check, and again when the jump's wait ends, each time with where the jump goes.
            expect(ask.calledTwice).to.be.true;
            expect(ask.alwaysCalledWith({ isToNextRange: true, toInSeconds: 10.1, fromInSeconds: 9.9 })).to.be.true;
            expect(playbackControllerMock.seek.calledOnceWith(10.1, true, true)).to.be.true;
            ask.restore();
        });

        it('a jump whose wait ends with the playhead past the gap end seeks a millisecond past the playhead, where playback plays into holes', function () {
            // Dodge's wait lets the playhead play into the hole (DodgeGapControllerOverride._gapJumpWaitMs), and a
            // seek to where it already is would go nowhere.
            const wait = sinon.stub(gapController, '_gapJumpWaitMs').returns(200);
            const crossed = sinon.stub(gapController, '_shouldSeekCrossedGap').returns(true);
            clock.tick(251);
            playbackControllerMock.getTime = sinon.stub().returns(10.104);
            clock.tick(210);
            wait.restore();
            crossed.restore();
            expect(playbackControllerMock.seek.calledOnce).to.be.true;
            expect(playbackControllerMock.seek.firstCall.args[0]).to.be.closeTo(10.105, 1e-9);
        });

        it('dash.js seeks a dynamic stream to the gap end when its wait ends, wherever the playhead is', function () {
            // dash.js waits until 0.1 s before the gap end; at a catch-up rate the playhead can be past it by then.
            playbackControllerMock.getIsDynamic = sinon.stub().returns(true);
            clock.tick(251);
            playbackControllerMock.getTime = sinon.stub().returns(10.104);
            clock.tick(210);
            expect(playbackControllerMock.seek.calledOnceWith(10.1, true, true)).to.be.true;
        });

        // Dodge can end playback while a jump waits; the jump is asked about again when the wait ends.
        it('a jump whose wait ends after the hook has come to answer no is not made', function () {
            const wait = sinon.stub(gapController, '_gapJumpWaitMs').returns(200);
            clock.tick(251);
            const ask = sinon.stub(gapController, '_shouldJumpGap').returns(false);
            clock.tick(210);
            expect(playbackControllerMock.seek.notCalled).to.be.true;
            ask.restore();
            wait.restore();
        });

        it('dash.js leaves a hole playback crossed between two checks', function () {
            expect(gapController._shouldSeekCrossedGap()).to.be.false;
            videoModelMock.getBufferRange = sinon.stub().returns({ length: 1, start: () => 0, end: () => 10 });
            playbackControllerMock.getTime = sinon.stub().returns(9.99);
            clock.tick(251);
            const bounds = [[0, 10], [10.1, 20]];
            videoModelMock.getBufferRange = sinon.stub().returns({
                length: 2,
                start: i => bounds[i][0],
                end: i => bounds[i][1]
            });
            playbackControllerMock.getTime = sinon.stub().returns(10.2);
            clock.tick(250);
            expect(playbackControllerMock.seek.notCalled).to.be.true;
        });

        it('a hole playback crossed between two checks is sought across, a millisecond past the playhead, when the hook answers yes', function () {
            gapController._shouldSeekCrossedGap = () => true;
            videoModelMock.getBufferRange = sinon.stub().returns({ length: 1, start: () => 0, end: () => 10 });
            playbackControllerMock.getTime = sinon.stub().returns(9.99);
            clock.tick(251);
            const bounds = [[0, 10], [10.1, 20]];
            videoModelMock.getBufferRange = sinon.stub().returns({
                length: 2,
                start: i => bounds[i][0],
                end: i => bounds[i][1]
            });
            playbackControllerMock.getTime = sinon.stub().returns(10.2);
            clock.tick(250);
            expect(playbackControllerMock.seek.calledOnce).to.be.true;
            expect(playbackControllerMock.seek.firstCall.args[0]).to.be.closeTo(10.201, 1e-9);
        });

        it('a hole playback crossed between two checks is asked about with where the seek goes', function () {
            gapController._shouldSeekCrossedGap = () => true;
            const ask = sinon.stub(gapController, '_shouldJumpGap').returns(false);
            videoModelMock.getBufferRange = sinon.stub().returns({ length: 1, start: () => 0, end: () => 10 });
            playbackControllerMock.getTime = sinon.stub().returns(9.99);
            clock.tick(251);
            const bounds = [[0, 10], [10.1, 20]];
            videoModelMock.getBufferRange = sinon.stub().returns({
                length: 2,
                start: i => bounds[i][0],
                end: i => bounds[i][1]
            });
            playbackControllerMock.getTime = sinon.stub().returns(10.2);
            clock.tick(250);
            const crossed = ask.getCalls().map((call) => call.args[0]).filter((jump) => jump.toInSeconds > 10.15);
            expect(crossed.length).to.equal(1);
            expect(crossed[0].isToNextRange).to.be.true;
            expect(crossed[0].toInSeconds).to.be.closeTo(10.201, 1e-9);
            expect(crossed[0].fromInSeconds).to.equal(10.2);
            expect(playbackControllerMock.seek.notCalled).to.be.true;
            ask.restore();
        });

        it('a stall short of the stream end is asked about as no jump to the next range, and nothing happens when it answers no', function () {
            videoModelMock.getBufferRange = sinon.stub().returns({ length: 1, start: () => 0, end: () => 99.95 });
            playbackControllerMock.getTime = sinon.stub().returns(99.95);
            playbackControllerMock.getTimeToStreamEnd = sinon.stub().returns(0.05);
            const ask = sinon.stub(gapController, '_shouldJumpGap').returns(false);
            // The stall branch runs off wall-clock ticks once the playhead has not moved for a run of them.
            for (let i = 0; i < 20; i++) {
                eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED);
            }
            expect(ask.called).to.be.true;
            expect(ask.alwaysCalledWithMatch({ isToNextRange: false })).to.be.true;
            expect(playbackControllerMock.seek.notCalled).to.be.true;
            ask.restore();
        });
    });

    describe('Configuration', function () {
        it('should respect gap settings', function () {
            const customSettings = {
                streaming: {
                    gaps: {
                        jumpGaps: false,
                        smallGapLimit: 2.0,
                        threshold: 0.5,
                        enableStallFix: false,
                        stallSeek: 0.2,
                        jumpLargeGaps: true,
                        enableSeekFix: false
                    }
                }
            };

            settings.update(customSettings);
            const currentSettings = settings.get();
            expect(currentSettings.streaming.gaps.jumpGaps).to.equal(false);
            expect(currentSettings.streaming.gaps.smallGapLimit).to.equal(2.0);
            expect(currentSettings.streaming.gaps.threshold).to.equal(0.5);
        });

        it('should use default checkInterval of 250ms', function () {
            const currentSettings = settings.get();
            expect(currentSettings.streaming.gaps.checkInterval).to.equal(250);
        });

        it('should allow overriding checkInterval via settings', function () {
            settings.update({
                streaming: {
                    gaps: {
                        checkInterval: 100
                    }
                }
            });
            const currentSettings = settings.get();
            expect(currentSettings.streaming.gaps.checkInterval).to.equal(100);
        });
    });
});
