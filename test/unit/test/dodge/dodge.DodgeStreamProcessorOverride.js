import StreamProcessor from '../../../../src/streaming/StreamProcessor.js';
import DodgeStreamProcessorOverride from '../../../../src/dodge/overrides/DodgeStreamProcessorOverride.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Settings from '../../../../src/core/Settings.js';
import Debug from '../../../../src/core/Debug.js';
import { createPlayheadClock } from '../../../../src/dodge/utils/PlayheadClock.js';
import {expect} from 'chai';
import sinon from 'sinon';

/**
 * StreamProcessor with the override merged, as MediaPlayer merges it, and its other collaborators replaced. Each
 * block also plays StreamProcessor alone, which must keep dash.js's behavior whatever the DashHandler reports.
 */
describe('DodgeStreamProcessorOverride', function () {

    // When no request comes back for the time it is buffering at, dash.js takes it
    // for a gap and moves that time. A defended stream whose plan has gone out to
    // the end has nothing left to request and is finished, not in a gap, and
    // moving the time would only loop with the gap controller (SW-6).
    // dash.js keeps the buffer at a switch of the audio track, whatever the track switch mode asks, once the
    // playhead is within the stall threshold of its stream's end. A shorter member of a set stands at the end of its
    // own content while a longer member at the same point of the plan still plays.
    describe('a switch of the track', function () {
        let context, parentStub, override, isDefended;

        beforeEach(function () {
            context = {};
            Settings(context).getInstance().update({ streaming: { trackSwitchMode: { audio: 'alwaysReplace', video: 'neverReplace' } } });
            isDefended = true;
            parentStub = {
                prepareTrackSwitch: sinon.stub().resolves(),
                getDashHandler: () => ({ getIsDefended: () => isDefended }),
                getType: sinon.stub().returns('audio'),
                _appendInitSegmentFromCache: sinon.stub(),
                _getDelayLoadingTime: sinon.stub()
            };
            override = DodgeStreamProcessorOverride.call({ context, parent: parentStub, factory: {} });
        });

        it('a defended stream replaces the buffer as the track switch mode asks, wherever its own stream ends', async function () {
            await override.prepareTrackSwitch({ id: 'old' });
            expect(parentStub.prepareTrackSwitch.calledOnceWith({ id: 'old' }, true)).to.be.true; // jshint ignore:line
        });

        it('a defended stream whose mode keeps the buffer keeps it', async function () {
            parentStub.getType.returns('video');
            await override.prepareTrackSwitch({ id: 'old' });
            expect(parentStub.prepareTrackSwitch.calledOnceWith({ id: 'old' }, false)).to.be.true; // jshint ignore:line
        });

        it('a stream no defense covers is left to dash.js', async function () {
            isDefended = false;
            await override.prepareTrackSwitch({ id: 'old' });
            expect(parentStub.prepareTrackSwitch.calledOnceWith({ id: 'old' }, false)).to.be.true; // jshint ignore:line
        });
    });

    // A seek to where nothing is buffered aborts the requests under way, and dash.js then asks for the init segment
    // again. A defended stream's init segments are its init cycles.
    describe('a seek to where nothing is buffered', function () {
        const REPRESENTATION = { id: 'video_2000k' };
        let parentStub, override, dashHandler, bufferController, dodgeHandler, isBuffered, order;

        beforeEach(function () {
            order = [];
            isBuffered = false;
            dashHandler = {
                getIsDefended: () => true,
                restartInitCycles: sinon.spy(() => order.push('restartInitCycles'))
            };
            dodgeHandler = {
                dropQueued: sinon.spy((streamId, type) => order.push('dropQueued ' + streamId + ' ' + type))
            };
            bufferController = {
                hasBufferAtTime: () => isBuffered,
                playFromKeptTarget: sinon.spy(),
                updateBufferLevel: sinon.spy(() => order.push('updateBufferLevel'))
            };
            parentStub = {
                prepareInnerPeriodPlaybackSeeking: sinon.spy(() => {
                    order.push('prepareInnerPeriodPlaybackSeeking');
                    return Promise.resolve();
                }),
                prepareOuterPeriodPlaybackSeeking: sinon.spy(() => {
                    order.push('prepareOuterPeriodPlaybackSeeking');
                    return Promise.resolve();
                }),
                getDashHandler: () => dashHandler,
                getBufferController: () => bufferController,
                getRepresentation: () => REPRESENTATION,
                getStreamId: () => 'stream-1',
                getType: () => 'video',
                prepareTrackSwitch: sinon.stub(),
                _appendInitSegmentFromCache: sinon.stub(),
                _getDelayLoadingTime: sinon.stub()
            };
            override = DodgeStreamProcessorOverride.call({ context: { _dodgeHandler: dodgeHandler }, parent: parentStub,
                factory: {} });
        });

        // The DashHandler, told the target, drops what the media type had queued before the seek where the plan resumes
        // for it (SW-13).
        it('a defended stream starts its init cycles again, for its representation and the target, before dash.js prepares the seek', async function () {
            await override.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });
            expect(dashHandler.restartInitCycles.calledOnceWithExactly(REPRESENTATION, true, 100))
                .to.be.true; // jshint ignore:line
            expect(order).to.deep.equal(['restartInitCycles', 'prepareInnerPeriodPlaybackSeeking']);
        });

        it('a seek within what is buffered leaves the init cycles where they are', async function () {
            isBuffered = true;
            await override.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });
            expect(dashHandler.restartInitCycles.called).to.be.false; // jshint ignore:line
            expect(parentStub.prepareInnerPeriodPlaybackSeeking.calledOnce).to.be.true; // jshint ignore:line
        });

        // A seek into another period clears every buffer of the period being left (prepareOuterPeriodPlaybackSeeking).
        it('a seek into another period drops what a defended stream had queued, for its stream and media type, before dash.js prepares the seek', async function () {
            await override.prepareOuterPeriodPlaybackSeeking({ seekTime: 300 });
            expect(order).to.deep.equal(['dropQueued stream-1 video', 'prepareOuterPeriodPlaybackSeeking']);
            expect(parentStub.prepareOuterPeriodPlaybackSeeking.calledOnceWithExactly({ seekTime: 300 }))
                .to.be.true; // jshint ignore:line
        });

        it('a seek into another period leaves a stream no defense covers to dash.js', async function () {
            dashHandler.getIsDefended = () => false;
            await override.prepareOuterPeriodPlaybackSeeking({ seekTime: 300 });
            expect(order).to.deep.equal(['prepareOuterPeriodPlaybackSeeking']);
            expect(parentStub.prepareOuterPeriodPlaybackSeeking.calledOnceWithExactly({ seekTime: 300 }))
                .to.be.true; // jshint ignore:line
        });

        // A target the buffer is kept for can lie where this stream has no media (SW-11): the buffer controller puts
        // the element at its next media, where it has none at the target.
        it('a seek within what is buffered has the buffer controller play from the target or the media after it', async function () {
            isBuffered = true;
            await override.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });
            expect(bufferController.playFromKeptTarget.calledOnceWithExactly(100)).to.be.true; // jshint ignore:line
        });

        it('a seek to where nothing is buffered leaves the element to dash.js, which moves it once the media is in', async function () {
            await override.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });
            expect(bufferController.playFromKeptTarget.called).to.be.false; // jshint ignore:line
        });

        // The playhead clock waits at a seek's target until a stream reports media past it (PACE-11). Where the seek
        // keeps the buffer, the media is there already.
        it('a seek within what is buffered reports the stream\'s level at once, after dash.js prepares the seek', async function () {
            isBuffered = true;
            await override.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });
            expect(order).to.deep.equal(['prepareInnerPeriodPlaybackSeeking', 'updateBufferLevel']);
        });

        it('a seek to where nothing is buffered leaves the level to the clear', async function () {
            await override.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });
            expect(bufferController.updateBufferLevel.called).to.be.false; // jshint ignore:line
        });

        // NotFragmentedTextBufferController: every time buffered, and no level kept.
        it('a sidecar text track\'s controller, which keeps no level, is left to dash.js at a seek within what is buffered', async function () {
            const sidecar = { hasBufferAtTime: () => true };
            parentStub.getBufferController = () => sidecar;
            await override.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });
            expect(dashHandler.restartInitCycles.called).to.be.false; // jshint ignore:line
            expect(parentStub.prepareInnerPeriodPlaybackSeeking.calledOnceWith({ seekTime: 100 })).to.be.true; // jshint ignore:line
        });

        it('a stream no defense covers is left to dash.js', async function () {
            dashHandler.getIsDefended = () => false;
            await override.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });
            expect(dashHandler.restartInitCycles.called).to.be.false; // jshint ignore:line
            isBuffered = true;
            await override.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });
            expect(dashHandler.restartInitCycles.called).to.be.false; // jshint ignore:line
            expect(bufferController.playFromKeptTarget.called).to.be.false; // jshint ignore:line
            expect(bufferController.updateBufferLevel.called).to.be.false; // jshint ignore:line
            expect(parentStub.prepareInnerPeriodPlaybackSeeking.calledTwice).to.be.true; // jshint ignore:line
            expect(parentStub.prepareInnerPeriodPlaybackSeeking.alwaysCalledWithExactly({ seekTime: 100 }))
                .to.be.true; // jshint ignore:line
        });
    });

    // The same through StreamProcessor, with the override merged in as MediaPlayer merges it and called on the
    // instance as StreamController calls it: the init cycles start again before dash.js aborts the requests under way,
    // so the init segment dash.js then asks for is the sequence's first cycle.
    describe('a seek to where nothing is buffered, through StreamProcessor', function () {
        const REPRESENTATION = { id: 'video_2000k' };
        let spContext, streamProcessor, dashHandler, isBuffered, order;

        function replace(name, instance) {
            FactoryMaker.extend(name, function () {
                return instance;
            }, false, spContext);
        }

        function setUp(merged) {
            spContext = {
                _dodgeHandler: { dropQueued: (streamId, type) => order.push('dropQueued ' + streamId + ' ' + type) }
            };
            Debug(spContext).getInstance();
            order = [];
            isBuffered = false;
            dashHandler = {
                initialize: () => {},
                reset: () => {},
                getIsDefended: () => true,
                restartInitCycles: sinon.spy(() => order.push('restartInitCycles'))
            };
            replace('DashHandler', dashHandler);
            replace('SegmentsController', {});
            replace('RepresentationController', {
                getCurrentRepresentation: () => REPRESENTATION,
                reset: () => {}
            });
            replace('BufferController', {
                initialize: () => {},
                reset: () => {},
                hasBufferAtTime: () => isBuffered,
                pruneBuffer: () => order.push('pruneBuffer'),
                playFromKeptTarget: (time) => order.push('playFromKeptTarget ' + time),
                updateBufferLevel: () => order.push('updateBufferLevel'),
                getContinuousBufferTimeForTargetTime: () => NaN,
                // The rest of the seek waits for the SourceBuffer, which the test leaves where it is.
                prepareForPlaybackSeek: () => {
                    order.push('prepareForPlaybackSeek');
                    return new Promise(() => {});
                }
            });
            replace('ScheduleController', {
                initialize: () => {},
                startScheduleTimer: () => {},
                clearScheduleTimer: () => {},
                reset: () => {}
            });
            if (merged) {
                FactoryMaker.extend('StreamProcessor', DodgeStreamProcessorOverride, true, spContext);
            }
            streamProcessor = StreamProcessor(spContext).create({
                streamInfo: { id: 'streamId', manifestInfo: { isDynamic: false } },
                type: 'video',
                abrController: { registerStreamType: () => {}, unRegisterStreamType: () => {} },
                mediaPlayerModel: { getScheduleTimeout: () => 500 },
                playbackController: { getIsManifestUpdateInProgress: () => false },
                fragmentModel: { abortRequests: () => order.push('abortRequests') },
                settings: Settings(spContext).getInstance()
            });
            streamProcessor.initialize({}, true, true);
        }

        beforeEach(function () {
            return setUp(true);
        });

        afterEach(function () {
            streamProcessor.reset();
        });

        it('a defended stream starts its init cycles again, for its representation and the target, before the requests under way are aborted', function () {
            streamProcessor.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });

            expect(dashHandler.restartInitCycles.calledOnceWithExactly(REPRESENTATION, true, 100))
                .to.be.true; // jshint ignore:line
            expect(order).to.deep.equal(['restartInitCycles', 'abortRequests', 'prepareForPlaybackSeek']);
        });

        it('a seek into another period drops what a defended stream had queued, before the requests under way are aborted', function () {
            streamProcessor.prepareOuterPeriodPlaybackSeeking({ seekTime: 300 });

            expect(order).to.deep.equal(['dropQueued streamId video', 'abortRequests', 'prepareForPlaybackSeek']);
        });

        it('StreamProcessor alone aborts the requests under way at a seek into another period and drops nothing', function () {
            streamProcessor.reset();
            setUp(false);
            streamProcessor.prepareOuterPeriodPlaybackSeeking({ seekTime: 300 });

            expect(order).to.deep.equal(['abortRequests', 'prepareForPlaybackSeek']);
        });

        it('a seek within what is buffered aborts nothing, leaves the init cycles where they are, plays from the target or the media after it, and reports the level', function () {
            isBuffered = true;
            streamProcessor.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });

            expect(order).to.deep.equal(['playFromKeptTarget 100', 'pruneBuffer', 'updateBufferLevel']);
        });

        // Without the module, StreamProcessor leaves the DashHandler's init cycles to the init request that follows.
        it('StreamProcessor alone aborts the requests under way and does not start the init cycles again', function () {
            streamProcessor.reset();
            setUp(false);
            streamProcessor.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });

            expect(order).to.deep.equal(['abortRequests', 'prepareForPlaybackSeek']);
        });

        it('StreamProcessor alone keeps the buffer at a seek within it and moves nothing', function () {
            streamProcessor.reset();
            setUp(false);
            isBuffered = true;
            streamProcessor.prepareInnerPeriodPlaybackSeeking({ seekTime: 100 });

            expect(order).to.deep.equal(['pruneBuffer']);
        });
    });

    // The playhead clock goes to the target of a seek of the viewer's and waits there until every media type it waits
    // for has reported media past it (PACE-11). At a seek that keeps the buffer, StreamProcessor has each stream's buffer
    // controller prune, and dash.js reports the level at once only where the stream's buffering has not completed and
    // nothing is to be removed (BufferController.pruneBuffer, clearBuffers); otherwise once the removal has ended, or
    // at the element's next timeupdate, after the element's own seek. A shorter member's buffering completes once its
    // content is in, a longer member's later, so the shorter member's clock started later by its element's seek
    // (about 6 ms in Chrome), and every request after it could go out a poll apart from a longer member's.
    describe('a seek that keeps the buffer, and the playhead clock', function () {
        const TARGET_IN_SECONDS = 40;
        const SEEK_AT_IN_SECONDS = 100;
        // Where the element's own seek ends, and dash.js reports the levels at its timeupdate.
        const SEEKED_AT_IN_SECONDS = 100.006;
        let spContext, streamProcessors, bufferControllers, clock, nowInSeconds, isBufferingCompleted;

        function replace(name, instance) {
            FactoryMaker.extend(name, function () {
                return instance;
            }, false, spContext);
        }

        function setUp(merged) {
            spContext = {};
            Debug(spContext).getInstance();
            clock = createPlayheadClock();
            clock.play(90, 30);
            clock.setEnd('video', 80);
            clock.setEnd('audio', 80);
            nowInSeconds = 90;
            isBufferingCompleted = { video: false, audio: false };
            bufferControllers = {};
            // One buffer controller a media type, as StreamProcessor creates them.
            FactoryMaker.extend('BufferController', function (config) {
                const type = config.type;
                const bufferController = {
                    initialize: () => {},
                    reset: () => {},
                    hasBufferAtTime: () => true,
                    playFromKeptTarget: () => {},
                    getContinuousBufferTimeForTargetTime: () => NaN,
                    // dash.js prunes only while the stream's buffering has not completed, and with nothing to remove
                    // reports the level at once.
                    pruneBuffer: () => {
                        if (!isBufferingCompleted[type]) {
                            bufferController.updateBufferLevel();
                        }
                    },
                    // As the override's report does (_reportBufferedEnd): the clock runs up to now on what it knows,
                    // then learns where the stream's media ends.
                    updateBufferLevel: () => {
                        clock.getTime(nowInSeconds);
                        clock.setEnd(type, TARGET_IN_SECONDS + 20);
                    }
                };
                bufferControllers[type] = bufferController;
                return bufferController;
            }, false, spContext);
            replace('DashHandler', {
                initialize: () => {},
                reset: () => {},
                getIsDefended: () => true,
                restartInitCycles: () => {}
            });
            replace('SegmentsController', {});
            replace('RepresentationController', {
                getCurrentRepresentation: () => ({ id: 'representation' }),
                reset: () => {}
            });
            replace('ScheduleController', {
                initialize: () => {},
                startScheduleTimer: () => {},
                clearScheduleTimer: () => {},
                reset: () => {}
            });
            if (merged) {
                FactoryMaker.extend('StreamProcessor', DodgeStreamProcessorOverride, true, spContext);
            }
            streamProcessors = ['video', 'audio'].map((type) => {
                const streamProcessor = StreamProcessor(spContext).create({
                    streamInfo: { id: 'streamId', manifestInfo: { isDynamic: false } },
                    type,
                    abrController: { registerStreamType: () => {}, unRegisterStreamType: () => {} },
                    mediaPlayerModel: { getScheduleTimeout: () => 500 },
                    playbackController: { getIsManifestUpdateInProgress: () => false },
                    fragmentModel: { abortRequests: () => {} },
                    settings: Settings(spContext).getInstance()
                });
                streamProcessor.initialize({}, true, true);
                return streamProcessor;
            });
        }

        // The seek as DodgeHandler and StreamController handle PLAYBACK_SEEKING, the levels dash.js reports at the
        // element's timeupdate when its seek ends, and where the clock stands 10 ms after the seek.
        function keepingSeek() {
            nowInSeconds = SEEK_AT_IN_SECONDS;
            clock.seek(nowInSeconds, TARGET_IN_SECONDS);
            streamProcessors.forEach((streamProcessor) => {
                streamProcessor.prepareInnerPeriodPlaybackSeeking({ seekTime: TARGET_IN_SECONDS });
            });
            nowInSeconds = SEEKED_AT_IN_SECONDS;
            bufferControllers.video.updateBufferLevel();
            bufferControllers.audio.updateBufferLevel();
            return clock.getTime(SEEK_AT_IN_SECONDS + 0.01);
        }

        beforeEach(function () {
            setUp(true);
        });

        afterEach(function () {
            streamProcessors.forEach((streamProcessor) => streamProcessor.reset());
        });

        it('defended streams whose buffering has completed run the clock on from the seek', function () {
            isBufferingCompleted = { video: true, audio: true };
            expect(keepingSeek()).to.be.closeTo(TARGET_IN_SECONDS + 0.01, 1e-9);
        });

        // The clock waits for every media type: one stream reporting at the seek does not start it.
        it('a defended audio stream whose buffering has completed beside a video stream whose has not runs it on from the seek too', function () {
            isBufferingCompleted = { video: false, audio: true };
            expect(keepingSeek()).to.be.closeTo(TARGET_IN_SECONDS + 0.01, 1e-9);
        });

        // dash.js's own report, at once with nothing to prune.
        it('defended streams whose buffering has not completed run it on from the seek, as dash.js already reports there', function () {
            expect(keepingSeek()).to.be.closeTo(TARGET_IN_SECONDS + 0.01, 1e-9);
        });

        it('StreamProcessor alone leaves the clock at the target until the element\'s seek ends, where a stream\'s buffering has completed', function () {
            streamProcessors.forEach((streamProcessor) => streamProcessor.reset());
            setUp(false);
            isBufferingCompleted = { video: false, audio: true };
            expect(keepingSeek()).to.be.closeTo(TARGET_IN_SECONDS + 0.004, 1e-9);
        });
    });

    // Stream ends the media source once every stream reports its buffering completed, and the element's `ended`
    // follows. A shorter member of an anonymity set has sent its whole plan, trailing padding included, a buffer target
    // before a longer member's playhead gets to the end of its media: ended there, a page acting on `ended` acted at a
    // time that showed where the member's content ends. A defended stream reports its buffering completed once its
    // buffer controller no longer holds the end for the end of the plan (END-12).
    describe('the end of the stream', function () {
        let parentStub, override, bufferController;

        beforeEach(function () {
            bufferController = { holdsStreamEnd: sinon.stub().returns(true) };
            parentStub = {
                isBufferingCompleted: sinon.stub().returns(true),
                getBufferController: () => bufferController,
                getDashHandler: () => ({ getIsDefended: () => true }),
                prepareTrackSwitch: sinon.stub(),
                prepareInnerPeriodPlaybackSeeking: sinon.stub(),
                _appendInitSegmentFromCache: sinon.stub(),
                _getDelayLoadingTime: sinon.stub()
            };
            override = DodgeStreamProcessorOverride.call({ context: {}, parent: parentStub, factory: {} });
        });

        it('a stream whose buffer controller holds its end reports its buffering not yet completed', function () {
            expect(override.isBufferingCompleted()).to.be.false; // jshint ignore:line
        });

        it('reports it completed once the buffer controller holds the end no longer', function () {
            bufferController.holdsStreamEnd.returns(false);
            expect(override.isBufferingCompleted()).to.be.true; // jshint ignore:line
        });

        it('a stream whose buffering has not completed reports so, without asking about the end', function () {
            parentStub.isBufferingCompleted.returns(false);
            expect(override.isBufferingCompleted()).to.be.false; // jshint ignore:line
            expect(bufferController.holdsStreamEnd.called).to.be.false; // jshint ignore:line
        });
    });

    // The same through StreamProcessor, with the override merged in as MediaPlayer merges it and asked on the instance
    // as Stream asks it before it ends the media source.
    describe('the end of the stream, through StreamProcessor', function () {
        let spContext, streamProcessor, isCompleted, holds;

        function replace(name, instance) {
            FactoryMaker.extend(name, function () {
                return instance;
            }, false, spContext);
        }

        function setUp(merged) {
            spContext = {};
            Debug(spContext).getInstance();
            isCompleted = true;
            holds = true;
            replace('DashHandler', { initialize: () => {}, reset: () => {}, getIsDefended: () => true });
            replace('SegmentsController', {});
            replace('RepresentationController', { getCurrentRepresentation: () => ({ id: 'video_2000k' }), reset: () => {} });
            replace('BufferController', {
                initialize: () => {},
                reset: () => {},
                getIsBufferingCompleted: () => isCompleted,
                holdsStreamEnd: () => holds
            });
            replace('ScheduleController', {
                initialize: () => {},
                startScheduleTimer: () => {},
                clearScheduleTimer: () => {},
                reset: () => {}
            });
            if (merged) {
                FactoryMaker.extend('StreamProcessor', DodgeStreamProcessorOverride, true, spContext);
            }
            streamProcessor = StreamProcessor(spContext).create({
                streamInfo: { id: 'streamId', manifestInfo: { isDynamic: false } },
                type: 'video',
                abrController: { registerStreamType: () => {}, unRegisterStreamType: () => {} },
                mediaPlayerModel: { getScheduleTimeout: () => 500 },
                playbackController: { getIsManifestUpdateInProgress: () => false },
                fragmentModel: { abortRequests: () => {} },
                settings: Settings(spContext).getInstance()
            });
            streamProcessor.initialize({}, true, true);
        }

        beforeEach(function () {
            setUp(true);
        });

        afterEach(function () {
            streamProcessor.reset();
        });

        it('a defended stream whose end is held reports its buffering not yet completed', function () {
            expect(streamProcessor.isBufferingCompleted()).to.be.false; // jshint ignore:line
            holds = false;
            expect(streamProcessor.isBufferingCompleted()).to.be.true; // jshint ignore:line
        });

        it('StreamProcessor alone reports what its buffer controller does', function () {
            streamProcessor.reset();
            setUp(false);
            expect(streamProcessor.isBufferingCompleted()).to.be.true; // jshint ignore:line
            isCompleted = false;
            expect(streamProcessor.isBufferingCompleted()).to.be.false; // jshint ignore:line
        });
    });

    describe('seeks and a defended stream whose plan has gone out', function () {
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

        function setUp(merged) {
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
            if (merged) {
                FactoryMaker.extend('StreamProcessor', DodgeStreamProcessorOverride, true, spContext);
            }
            streamProcessor = StreamProcessor(spContext).create({
                streamInfo: { id: 'streamId', manifestInfo: { isDynamic: false } },
                type: 'video',
                abrController: { registerStreamType: () => {}, unRegisterStreamType: () => {} },
                mediaPlayerModel: { getScheduleTimeout: () => 500 },
                playbackController,
                settings: Settings(spContext).getInstance()
            });
            streamProcessor.initialize({}, true, true);
        }

        beforeEach(function () {
            return setUp(true);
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

        // Without the module, StreamProcessor asks the DashHandler nothing about a plan and moves the time as dash.js does.
        it('StreamProcessor alone moves the time past what dash.js takes for a gap, whatever the DashHandler reports', function () {
            streamProcessor.reset();
            setUp(false);
            dashHandler.isDefendedPlanFinished.returns(true);
            askForTheNextSegment();

            expect(dashHandler.isDefendedPlanFinished.called).to.be.false; // jshint ignore:line
            expect(playbackController.seek.calledOnceWith(10, false, false)).to.be.true; // jshint ignore:line
        });
    });

    // The wait before a defended stream's next request runs from the response (PACE-13): DodgeHandler re-arms
    // the schedule timer there. An append ends when the member's own segment has gone in, which differs between
    // members of a set, so its end does not re-arm the timer of a defended stream.
    describe('the end of an append', function () {
        let spContext, streamProcessor, dashHandler, scheduleController;

        function replace(name, instance) {
            FactoryMaker.extend(name, function () {
                return instance;
            }, false, spContext);
        }

        function setUp(merged) {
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
            if (merged) {
                FactoryMaker.extend('StreamProcessor', DodgeStreamProcessorOverride, true, spContext);
            }
            streamProcessor = StreamProcessor(spContext).create({
                streamInfo: { id: 'streamId', manifestInfo: { isDynamic: false } },
                type: 'video',
                abrController: { registerStreamType: () => {}, unRegisterStreamType: () => {} },
                mediaPlayerModel: { getScheduleTimeout: () => 500 },
                playbackController: { getIsManifestUpdateInProgress: () => false },
                settings: Settings(spContext).getInstance()
            });
            streamProcessor.initialize({}, true, true);
        }

        beforeEach(function () {
            return setUp(true);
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

        it('StreamProcessor alone restarts the schedule timer at the end of an append, whatever the DashHandler reports', function () {
            streamProcessor.reset();
            setUp(false);
            appended('MediaSegment');

            expect(scheduleController.startScheduleTimer.calledOnceWith(0)).to.be.true; // jshint ignore:line
        });
    });

    // BOLA asks the schedule controller to hold the next request back (setTimeToLoadDelay) when it would overfill
    // the buffer at a lower quality, and HTTPLoader then sends it that much later. A defended stream's requests go
    // out at the wait after the response (PACE-13), and BOLA's state follows each member's own releases.
    describe('BOLA\'s delay before a request', function () {
        const REPRESENTATION = { id: 'video_1000k', range: null };
        let spContext, streamProcessor, dashHandler, scheduleController, fragmentModel;

        function replace(name, instance) {
            FactoryMaker.extend(name, function () {
                return instance;
            }, false, spContext);
        }

        async function setUp(merged) {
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
            if (merged) {
                FactoryMaker.extend('StreamProcessor', DodgeStreamProcessorOverride, true, spContext);
            }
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
        }

        beforeEach(function () {
            return setUp(true);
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

        // The handler serves the plan of the representation it is told about.
        it('tells the DashHandler which representation a request is for before making it', function () {
            dashHandler.updateDefendedStreamInfo = sinon.spy();
            mediaNeeded();

            expect(dashHandler.updateDefendedStreamInfo.calledOnceWith(REPRESENTATION)).to.be.true; // jshint ignore:line
        });

        it('StreamProcessor alone holds a request back as BOLA asks, whatever the DashHandler reports', async function () {
            streamProcessor.reset();
            await setUp(false);
            const before = Date.now();
            const request = mediaNeeded();

            expect(request.delayLoadingTime).to.be.at.least(before + 2000);
        });

        it('StreamProcessor alone tells the DashHandler nothing before a request', async function () {
            streamProcessor.reset();
            await setUp(false);
            dashHandler.updateDefendedStreamInfo = sinon.spy();
            mediaNeeded();

            expect(dashHandler.updateDefendedStreamInfo.called).to.be.false; // jshint ignore:line
        });
    });

    // StreamProcessor makes no request while the buffer is being pruned (_onMediaFragmentNeeded). dash.js prunes the
    // media behind the playhead in the background at moments of each member's own, and holding a tick for it moved that
    // member's next request by a poll; a defended stream waits only for a removal that reaches the playhead or beyond, a
    // seek's or a switch's clear (PACE-14).
    describe('a prune of the buffer', function () {
        const REPRESENTATION = { id: 'video_1000k', range: null };
        let spContext, streamProcessor, dashHandler, bufferController, scheduleController, fragmentModel;

        function replace(name, instance) {
            FactoryMaker.extend(name, function () {
                return instance;
            }, false, spContext);
        }

        async function setUp(merged) {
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
            bufferController = {
                initialize: () => {},
                getIsBufferingCompleted: () => true,
                getIsPruningInProgress: sinon.stub().returns(true),
                getIsPruningBehindPlayhead: sinon.stub().returns(true),
                reset: () => {}
            };
            replace('BufferController', bufferController);
            scheduleController = {
                initialize: () => {},
                startScheduleTimer: sinon.spy(),
                clearScheduleTimer: () => {},
                getTimeToLoadDelay: () => 0,
                setTimeToLoadDelay: () => {},
                reset: () => {}
            };
            replace('ScheduleController', scheduleController);
            fragmentModel = { executeRequest: sinon.spy(), abortRequests: () => {}, reset: () => {} };
            if (merged) {
                FactoryMaker.extend('StreamProcessor', DodgeStreamProcessorOverride, true, spContext);
            }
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
            scheduleController.startScheduleTimer.resetHistory();
        }

        beforeEach(function () {
            return setUp(true);
        });

        afterEach(function () {
            streamProcessor.reset();
        });

        function mediaNeeded() {
            EventBus(spContext).getInstance().trigger(Events.MEDIA_FRAGMENT_NEEDED, {},
                { streamId: 'streamId', mediaType: 'video' });
        }

        it('a defended stream\'s request does not wait for a removal behind the playhead', function () {
            mediaNeeded();

            expect(fragmentModel.executeRequest.calledOnce).to.be.true; // jshint ignore:line
        });

        it('a defended stream\'s request waits for a removal that reaches the playhead', function () {
            bufferController.getIsPruningBehindPlayhead.returns(false);
            mediaNeeded();

            expect(fragmentModel.executeRequest.called).to.be.false; // jshint ignore:line
            expect(scheduleController.startScheduleTimer.calledOnceWith(500)).to.be.true; // jshint ignore:line
        });

        it('a stream no defense covers waits for any removal', function () {
            dashHandler.getIsDefended.returns(false);
            mediaNeeded();

            expect(fragmentModel.executeRequest.called).to.be.false; // jshint ignore:line
        });

        it('StreamProcessor alone waits for any removal, whatever the DashHandler reports', async function () {
            streamProcessor.reset();
            await setUp(false);
            mediaNeeded();

            expect(fragmentModel.executeRequest.called).to.be.false; // jshint ignore:line
        });
    });

    // With streaming.cacheInitSegments on, dash.js appends an init segment it has cached instead of requesting it.
    // A defended stream's init segments reach the wire as its init cycles, which a switch or a seek replays (SW-3,
    // SW-6), so while any are left they are requested whatever dash.js has cached (POL-7).
    describe('an init segment dash.js holds in its cache', function () {
        const REPRESENTATION = { id: 'video_1000k', range: null };
        const MEDIA_INFO = { type: 'video', isText: false, isFragmented: true };
        let spContext, streamProcessor, dashHandler, bufferController, scheduleController, fragmentModel;

        function replace(name, instance) {
            FactoryMaker.extend(name, function () {
                return instance;
            }, false, spContext);
        }

        async function setUp(merged) {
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
            if (merged) {
                FactoryMaker.extend('StreamProcessor', DodgeStreamProcessorOverride, true, spContext);
            }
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
        }

        beforeEach(function () {
            return setUp(true);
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

        it('StreamProcessor alone appends the cached init segment, whatever the DashHandler reports about init cycles', async function () {
            streamProcessor.reset();
            await setUp(false);
            initNeeded();

            expect(bufferController.appendInitSegmentFromCache.calledOnceWith(REPRESENTATION.id)).to.be.true; // jshint ignore:line
            expect(fragmentModel.executeRequest.called).to.be.false; // jshint ignore:line
            expect(scheduleController.startScheduleTimer.called).to.be.false; // jshint ignore:line
        });
    });
});
