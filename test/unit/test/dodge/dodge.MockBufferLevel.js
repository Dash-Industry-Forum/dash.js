import BufferController from '../../../../src/streaming/controllers/BufferController.js';
import DodgeBufferControllerOverride from '../../../../src/dodge/overrides/DodgeBufferControllerOverride.js';
import Settings from '../../../../src/core/Settings.js';
import Debug from '../../../../src/core/Debug.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import { createDodgeContext, releaseDodgeContexts } from '../../helpers/DodgeContexts.js';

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

// ************************************************************************
// TESTS
// ************************************************************************

/**
 * The mock buffer is a signed correction: onBufferCycleLoaded adds
 * `segmentDuration - actualDuration` per buffered cycle, which is negative
 * whenever a segment runs longer than the MPD says (PACE-6 pins that). The
 * correction stays signed so it accumulates across cycles, but the level the
 * player reports is a duration: dash.js already clamps the real part, and
 * every consumer of getBufferLevel() treats it as non-negative.
 */
describe('Dodge mock buffer reporting', function () {

    const context = {};
    const settings = Settings(context).getInstance();
    const eventBus = EventBus(context).getInstance();

    let bufferController;
    let playbackController;

    beforeEach(function () {
        playbackController = new PlaybackControllerMock();
        bufferController = BufferController(context).create({
            streamInfo: { id: 'stream-1' },
            type: 'video',
            dashMetrics: new DashMetricsMock(),
            errHandler: new ErrorHandlerMock(),
            streamController: new StreamControllerMock(),
            mediaController: new MediaControllerMock(),
            adapter: new AdapterMock(),
            textController: new TextControllerMock(),
            abrController: new AbrControllerMock(),
            representationController: new RepresentationControllerMock(),
            playbackController,
            mediaPlayerModel: new MediaPlayerModelMock(),
            settings
        });
    });

    afterEach(function () {
        bufferController.reset();
        bufferController = null;
        settings.reset();
    });
    
    it('never reports a negative level for a negative correction', function () {
        bufferController.setMockBuffer(-0.5);
        bufferController.updateBufferLevel();

        expect(bufferController.getBufferLevel()).to.be.at.least(0);
    });

    it('never reports a negative level for a large negative correction', function () {
        bufferController.setMockBuffer(-30);
        bufferController.updateBufferLevel();

        expect(bufferController.getBufferLevel()).to.be.at.least(0);
    });

    it('still adds a positive correction to the reported level', function () {
        bufferController.setMockBuffer(2.5);
        bufferController.updateBufferLevel();

        expect(bufferController.getBufferLevel()).to.equal(2.5);
    });

    it('reports zero when no correction is set', function () {
        bufferController.updateBufferLevel();

        expect(bufferController.getBufferLevel()).to.equal(0);
    });

    // DodgeBufferControllerOverride reports a defended stream's level to the microsecond (PACE-6).
    it('reports the level unchanged unless overridden', function () {
        expect(bufferController._getReportedLevelInSeconds(2.9999999999999996)).to.equal(2.9999999999999996);
    });

    it('reports the level the hook gives', function () {
        bufferController._getReportedLevelInSeconds = (levelInSeconds) => levelInSeconds + 1;
        bufferController.setMockBuffer(0.5);
        bufferController.updateBufferLevel();

        expect(bufferController.getBufferLevel()).to.equal(1.5);
    });

    // A defended stream measures its level against the playhead a player without
    // holes would have, which DodgeBufferControllerOverride answers for.
    // While a better copy of a buffered segment goes in (SW-7),
    // DodgeBufferControllerOverride bridges the hole the
    // append leaves inside that segment.
    it('takes the real buffered length from the buffered ranges unless overridden', function () {
        expect(bufferController._getRealBufferLengthInSeconds(10, NaN)).to.equal(0);
    });

    it('adds the real buffered length the hook gives to the level', function () {
        bufferController._getRealBufferLengthInSeconds = () => 3;
        bufferController.setMockBuffer(0.5);
        bufferController.updateBufferLevel();

        expect(bufferController.getBufferLevel()).to.be.closeTo(3.5, 1e-9);
    });

    it('never counts a real buffered length below zero', function () {
        bufferController._getRealBufferLengthInSeconds = () => -1;
        bufferController.setMockBuffer(12);
        bufferController.updateBufferLevel();

        expect(bufferController.getBufferLevel()).to.be.closeTo(12, 1e-9);
    });

    // A defended stream's level is the end of its media the playhead clock is told less the clock, and where there is
    // no media at the real playhead that end lies elsewhere: at the end of the media before it, or where the media a
    // seek of the viewer's resumed for counts from (DodgeBufferControllerOverride). The level counts the real length
    // from the real playhead to that end, below zero behind it; the stall level what is buffered ahead of the real
    // playhead.
    it('takes the level\'s real length from the real buffered length unless overridden', function () {
        expect(bufferController._getRealLengthForLevelInSeconds(10, NaN, 2)).to.equal(2);
    });

    it('adds the real length the hook gives the level, below zero too', function () {
        bufferController._getRealBufferLengthInSeconds = () => 0;
        bufferController._getRealLengthForLevelInSeconds = () => -1;
        bufferController.setMockBuffer(12);
        bufferController.updateBufferLevel();

        expect(bufferController.getBufferLevel()).to.be.closeTo(11, 1e-9);
    });

    it('hands the hook the time and tolerance it measures at and the real buffered length, at least zero', function () {
        const seen = [];
        playbackController.setTime(10);
        bufferController._getRealBufferLengthInSeconds = () => -1;
        bufferController._getRealLengthForLevelInSeconds = (...args) => {
            seen.push(args);
            return args[2];
        };
        bufferController.updateBufferLevel();

        expect(seen).to.deep.equal([[10, settings.get().streaming.gaps.smallGapLimit, 0]]);
    });

    it('measures against the real playhead unless overridden', function () {
        expect(bufferController._getPlayheadLag()).to.equal(0);
    });

    it('subtracts the lag of the playhead the level is measured against', function () {
        bufferController._getPlayheadLag = () => 0.5;
        bufferController.setMockBuffer(2.5);
        bufferController.updateBufferLevel();

        expect(bufferController.getBufferLevel()).to.be.closeTo(2, 1e-9);
    });

    it('never reports a negative level for a lag larger than the level', function () {
        bufferController._getPlayheadLag = () => 3;
        bufferController.setMockBuffer(2.5);
        bufferController.updateBufferLevel();

        expect(bufferController.getBufferLevel()).to.equal(0);
    });

    // PACE-11: dash.js decides a stream's buffering completed where the time to the period's end less the level is
    // none (_checkIfBufferingCompleted), and the time to the end is measured from the playhead the level is: a member's
    // real playhead, behind the clock by its seeks across holes, otherwise left its period unfinished until its
    // scheduler next looked, which moved when the next period of a source began to load.
    function completesWith(realAheadInSeconds, lagInSeconds) {
        playbackController.setTime(10);
        playbackController.getTimeToStreamEnd = () => 24 - playbackController.getTime();
        bufferController._getRealBufferLengthInSeconds = () => realAheadInSeconds;
        bufferController._getPlayheadLag = () => lagInSeconds;
        bufferController.updateBufferLevel();
        // An index past the last appended, so that only the buffered time can decide.
        bufferController.segmentRequestingCompleted(100);
        return bufferController.getIsBufferingCompleted();
    }

    it('decides the period buffered against the playhead the level is measured against', function () {
        expect(completesWith(14, 0.14)).to.be.true; // jshint ignore:line
    });

    it('does not decide it buffered while media is missing before the period\'s end', function () {
        expect(completesWith(13, 0.14)).to.be.false; // jshint ignore:line
    });

    it('decides it as before where the level is measured against the real playhead', function () {
        expect(completesWith(14, 0)).to.be.true; // jshint ignore:line
    });

    // PLAY-3: whether the stream stalls is decided from what is buffered ahead of the real playhead.
    function bufferStates(run) {
        const states = [];
        const listener = {};
        const record = (e) => states.push(e.state);
        eventBus.on(Events.BUFFER_LEVEL_STATE_CHANGED, record, listener);
        try {
            run();
        } finally {
            eventBus.off(Events.BUFFER_LEVEL_STATE_CHANGED, record, listener);
        }
        return states;
    }

    it('decides a stall from what is buffered ahead of the real playhead, not from the level against the clock', function () {
        playbackController.setTime(17.956);
        bufferController._getPlayheadLag = () => 2;
        bufferController.setMockBuffer(2.1);
        const states = bufferStates(() => bufferController.updateBufferLevel());

        expect(bufferController.getBufferLevel()).to.be.closeTo(0.1, 1e-9);
        expect(states).to.deep.equal([MetricsConstants.BUFFER_LOADED]);
    });

    it('stalls when nothing to speak of is buffered ahead of the real playhead', function () {
        playbackController.setTime(10);
        bufferController.setMockBuffer(0.2);
        const states = bufferStates(() => bufferController.updateBufferLevel());

        expect(states).to.deep.equal([MetricsConstants.BUFFER_EMPTY]);
    });

    // After a switch that replaces the buffer, a defended stream resumes at the playhead clock, which can run seconds
    // ahead of the real playhead, and the level counts from the start of the segment there: nothing is buffered at
    // the real playhead, which stalls until the gap controller takes it to the media, rather than playing on with
    // the other media type.
    it('decides a stall from the real buffered length, not the level\'s', function () {
        playbackController.setTime(10);
        bufferController._getRealBufferLengthInSeconds = () => 0;
        bufferController._getRealLengthForLevelInSeconds = () => 3;
        const states = bufferStates(() => bufferController.updateBufferLevel());

        expect(bufferController.getBufferLevel()).to.be.closeTo(3, 1e-9);
        expect(states).to.deep.equal([MetricsConstants.BUFFER_EMPTY]);
    });

    it('counts the mock buffer toward a stall unless overridden', function () {
        expect(bufferController._getMockBufferForStalls(2.1)).to.equal(2.1);
    });

    it('decides a stall from the real buffer and the part of the mock buffer the hook counts', function () {
        playbackController.setTime(10);
        bufferController._getMockBufferForStalls = () => 0;
        bufferController.setMockBuffer(2.1);
        const states = bufferStates(() => bufferController.updateBufferLevel());

        expect(states).to.deep.equal([MetricsConstants.BUFFER_EMPTY]);
        expect(bufferController.getBufferLevel()).to.be.closeTo(2.1, 1e-9);
    });

    // PLAY-3: the playhead stalls on what is buffered ahead of the real playhead; ABR's buffer
    // state, and the events dash.js's rules read, follow the level _getLevelForBufferState gives.
    function stateEvents(run) {
        const seen = [];
        const listener = {};
        const onState = (e) => seen.push({
            state: e.state,
            playheadState: e.playheadState,
            isStateChanged: e.isStateChanged,
            isPlayheadStateChanged: e.isPlayheadStateChanged
        });
        const onEmpty = () => seen.push('BUFFER_EMPTY');
        const onLoaded = () => seen.push('BUFFER_LOADED');
        eventBus.on(Events.BUFFER_LEVEL_STATE_CHANGED, onState, listener);
        eventBus.on(Events.BUFFER_EMPTY, onEmpty, listener);
        eventBus.on(Events.BUFFER_LOADED, onLoaded, listener);
        try {
            run();
        } finally {
            eventBus.off(Events.BUFFER_LEVEL_STATE_CHANGED, onState, listener);
            eventBus.off(Events.BUFFER_EMPTY, onEmpty, listener);
            eventBus.off(Events.BUFFER_LOADED, onLoaded, listener);
        }
        return seen;
    }

    it('takes ABR\'s buffer state from the stall level unless overridden', function () {
        expect(bufferController._getLevelForBufferState(0.1, 7)).to.equal(0.1);
    });

    it('gives ABR the level the hook answers and the playhead the stall level', function () {
        playbackController.setTime(10);
        bufferController._getLevelForBufferState = () => 5;
        const seen = stateEvents(() => bufferController.updateBufferLevel());

        expect(seen).to.deep.equal([
            { state: MetricsConstants.BUFFER_LOADED, playheadState: MetricsConstants.BUFFER_EMPTY,
                isStateChanged: true, isPlayheadStateChanged: true },
            'BUFFER_LOADED'
        ]);
    });

    // ABR's buffer state is decided with the completion the instance reports, which Dodge holds back while a
    // defended stream has cycles or trailing padding left (END-4, END-6): dash.js's own flag is set at a member's
    // own last segment, so a member in its trailing padding could never run empty where a longer member at the
    // same level does. The playhead's stall is decided with dash.js's flag, so playback ends where media does.
    it('decides ABR\'s buffer state with the completion the instance reports, the playhead\'s with dash.js\'s', function () {
        playbackController.setTime(10);
        bufferController.setIsBufferingCompleted(true);
        bufferController.getIsBufferingCompleted = () => false;
        const seen = stateEvents(() => bufferController.updateBufferLevel());

        expect(seen[0]).to.include({ state: MetricsConstants.BUFFER_EMPTY, playheadState: MetricsConstants.BUFFER_LOADED });
    });

    it('a stream dash.js has finished buffering is not empty for ABR or the playhead unless overridden', function () {
        playbackController.setTime(10);
        bufferController.setIsBufferingCompleted(true);
        const seen = stateEvents(() => bufferController.updateBufferLevel());

        expect(seen[0]).to.include({ state: MetricsConstants.BUFFER_LOADED, playheadState: MetricsConstants.BUFFER_LOADED });
    });

    it('stalls the playhead against the stall threshold unless overridden', function () {
        expect(bufferController._getPlayheadStallThreshold(0.3)).to.equal(0.3);
    });

    it('stalls the playhead against the threshold the hook answers, ABR\'s state against dash.js\'s', function () {
        playbackController.setTime(10);
        bufferController._getPlayheadStallThreshold = () => 1;
        bufferController.setMockBuffer(0.8);
        const seen = stateEvents(() => bufferController.updateBufferLevel());

        expect(seen).to.deep.equal([
            { state: MetricsConstants.BUFFER_LOADED, playheadState: MetricsConstants.BUFFER_EMPTY,
                isStateChanged: true, isPlayheadStateChanged: true },
            'BUFFER_LOADED'
        ]);
    });

    it('a change of the playhead\'s state alone fires the state event, and neither BUFFER_EMPTY nor BUFFER_LOADED', function () {
        playbackController.setTime(10);
        bufferController._getLevelForBufferState = () => 5;
        bufferController.setMockBuffer(2);
        bufferController.updateBufferLevel();
        bufferController.setMockBuffer(0);
        const seen = stateEvents(() => bufferController.updateBufferLevel());

        expect(seen).to.deep.equal([
            { state: MetricsConstants.BUFFER_LOADED, playheadState: MetricsConstants.BUFFER_EMPTY,
                isStateChanged: false, isPlayheadStateChanged: true }
        ]);
    });

    it('announces the same non-negative level on BUFFER_LEVEL_UPDATED', function () {
        const seen = [];
        const listener = {};
        const record = (e) => seen.push(e.bufferLevel);
        eventBus.on(Events.BUFFER_LEVEL_UPDATED, record, listener);

        try {
            bufferController.setMockBuffer(-0.5);
            bufferController.updateBufferLevel();
        } finally {
            eventBus.off(Events.BUFFER_LEVEL_UPDATED, record, listener);
        }

        expect(seen).to.have.lengthOf(1);
        expect(seen[0]).to.be.at.least(0);
    });
});

/**
 * A SourceBuffer whose operations change the buffered ranges as each test
 * scripts them, one entry per operation, and end with an updateend event as a
 * browser's do. SourceBufferSink records the buffered time at every updateend,
 * and BufferController reads a segment's real duration off that record.
 */
class ScriptedSourceBuffer {
    constructor() {
        this.ranges = [];
        this.updating = false;
        this.listeners = {};
        // What each coming operation adds to the buffered ranges: [start, end], or null for nothing.
        this.script = [];
        this.timestampOffset = 0;
        this.appendWindowStart = 0;
        this.appendWindowEnd = Infinity;
    }

    get buffered() {
        const ranges = this.ranges;
        return { length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] };
    }

    addEventListener(name, fn) {
        (this.listeners[name] = this.listeners[name] || []).push(fn);
    }

    removeEventListener(name, fn) {
        this.listeners[name] = (this.listeners[name] || []).filter((f) => f !== fn);
    }

    appendBuffer() {
        if (this.quotaLeft > 0) {
            this.quotaLeft -= 1;
            throw new DOMException('The SourceBuffer is full', 'QuotaExceededError');
        }
        this.operate();
    }

    remove(start, end) {
        this.updating = true;
        setTimeout(() => {
            this.ranges = this.ranges.flatMap(([a, b]) => [[a, Math.min(b, start)], [Math.max(a, end), b]])
                .filter(([a, b]) => b > a);
            this.updating = false;
            (this.listeners.updateend || []).forEach((fn) => fn());
        }, 0);
    }

    abort() {
    }

    // Also stands for an operation other than the sink's own appends finishing
    // while an append waits for it, as when media goes in elsewhere at a seek.
    operate() {
        this.updating = true;
        const step = this.script.shift();
        setTimeout(() => {
            if (step) {
                this.ranges.push(step);
                this.ranges.sort((x, y) => x[0] - y[0]);
            }
            this.updating = false;
            (this.listeners.updateend || []).forEach((fn) => fn());
        }, 0);
    }
}

function scriptedMediaSource(sourceBuffer) {
    return {
        readyState: 'open',
        duration: 100,
        sourceBuffers: [sourceBuffer],
        addSourceBuffer: () => sourceBuffer
    };
}

const MEDIA_INFO = { codec: 'video/mp4; codecs="avc1.64001f"', type: 'video', streamInfo: { id: 'stream-1' } };

function makeBufferController(bufferContext) {
    return BufferController(bufferContext).create({
        streamInfo: { id: 'stream-1' },
        type: 'video',
        dashMetrics: new DashMetricsMock(),
        errHandler: new ErrorHandlerMock(),
        streamController: new StreamControllerMock(),
        mediaController: new MediaControllerMock(),
        adapter: new AdapterMock(),
        textController: new TextControllerMock(),
        abrController: new AbrControllerMock(),
        representationController: new RepresentationControllerMock(),
        playbackController: new PlaybackControllerMock(),
        mediaPlayerModel: new MediaPlayerModelMock(),
        settings: Settings(bufferContext).getInstance()
    });
}

function mediaChunk(index, overrides) {
    return Object.assign({
        segmentType: HTTPRequest.MEDIA_SEGMENT_TYPE,
        endFragment: true,
        index,
        start: 2 * index,
        end: 2 * index + 2,
        bytes: new ArrayBuffer(16),
        representation: { id: 'video_1000k', segmentDuration: 2, mediaInfo: { type: 'video' } }
    }, overrides || {});
}

/**
 * The step that measures a released segment's real duration: the first growth of
 * the buffered time, under twice the nominal duration, from just before the append
 * was queued to its end. It is what the mock buffer corrects every member's level
 * by (PACE-6). The override takes it at the end of each append (BufferController's
 * _onAppendEnded), so it is driven here through the real controller with the
 * override merged, and its real SourceBufferSink.
 */
describe('Dodge mock buffer: the real duration of an appended segment', function () {
    let bufferContext, bufferController, sourceBuffer, cycleLoaded;

    beforeEach(function () {
        bufferContext = createDodgeContext();
        Debug(bufferContext).getInstance();
        bufferContext._dodgeHandler = { getPlayheadClock: () => null, setLastInitializedRepresentation: () => {},
            isDefendedRepresentation: () => false };
        FactoryMaker.extend('BufferController', DodgeBufferControllerOverride, true, bufferContext);
        bufferController = makeBufferController(bufferContext);
        sourceBuffer = new ScriptedSourceBuffer();
        bufferController.initialize(scriptedMediaSource(sourceBuffer));
        cycleLoaded = sinon.spy();
        bufferController.onBufferCycleLoaded = cycleLoaded;
        return bufferController.createBufferSink(MEDIA_INFO);
    });

    afterEach(function () {
        bufferController.reset();
        releaseDodgeContexts();
    });

    function append(chunk, request) {
        return bufferController.appendToBuffer(chunk, request);
    }

    it('hands the buffer controller the growth of the buffered time the append produced', async function () {
        sourceBuffer.script.push([0, 1.96]);
        const chunk = mediaChunk(0);
        await append(chunk, { buffer: true, trail: false });

        expect(cycleLoaded.calledOnce).to.be.true; // jshint ignore:line
        expect(cycleLoaded.firstCall.args[0].actualDuration).to.be.closeTo(1.96, 1e-9);
        expect(cycleLoaded.firstCall.args[0].representation).to.equal(chunk.representation);
    });

    it('a hole the gap controller jumps counts as buffered', async function () {
        sourceBuffer.script.push([0, 2], [2.1, 4.1]);
        await append(mediaChunk(0), { buffer: true, trail: false });
        await append(mediaChunk(1), { buffer: true, trail: false });

        expect(cycleLoaded.secondCall.args[0].actualDuration).to.be.closeTo(2.1, 1e-9);
    });

    // An operation that finishes while the append waits records a step of its
    // own. A step of nothing, one that shrinks the buffer, or one of two nominal
    // durations or more (media appended elsewhere, as at a seek) is not this segment.
    it('skips a step of two nominal durations or more and takes the first one under it', async function () {
        sourceBuffer.script.push([10, 15], [15, 16.9]);
        sourceBuffer.operate();
        await append(mediaChunk(0), { buffer: true, trail: false });

        expect(cycleLoaded.calledOnce).to.be.true; // jshint ignore:line
        expect(cycleLoaded.firstCall.args[0].actualDuration).to.be.closeTo(1.9, 1e-9);
    });

    it('skips a step of nothing and takes the next', async function () {
        sourceBuffer.script.push(null, [0, 1.9]);
        sourceBuffer.operate();
        await append(mediaChunk(0), { buffer: true, trail: false });

        expect(cycleLoaded.calledOnce).to.be.true; // jshint ignore:line
        expect(cycleLoaded.firstCall.args[0].actualDuration).to.be.closeTo(1.9, 1e-9);
    });

    it('nothing for a segment that did not grow the buffer', async function () {
        sourceBuffer.script.push(null);
        await append(mediaChunk(0), { buffer: true, trail: false });

        expect(cycleLoaded.called).to.be.false; // jshint ignore:line
    });

    it('nothing for an init segment', async function () {
        sourceBuffer.script.push([0, 1.9]);
        await append(mediaChunk(NaN, { segmentType: HTTPRequest.INIT_SEGMENT_TYPE }), { buffer: true, trail: false });

        expect(cycleLoaded.called).to.be.false; // jshint ignore:line
    });

    // A trailing release's time is the padding cycle's, which onPaddingLoaded credits.
    it('nothing for a trailing release', async function () {
        sourceBuffer.script.push([0, 1.9]);
        await append(mediaChunk(0), { buffer: true, trail: true });

        expect(cycleLoaded.called).to.be.false; // jshint ignore:line
    });

    // Undefended playback appends with requests that carry no buffer directive.
    it('nothing for an append whose request carries no buffer directive', async function () {
        sourceBuffer.script.push([0, 1.9]);
        await append(mediaChunk(0), { trail: false });
        sourceBuffer.script.push([1.9, 3.8]);
        await append(mediaChunk(1));

        expect(cycleLoaded.called).to.be.false; // jshint ignore:line
    });

    it('nothing for a chunk that does not end its fragment', async function () {
        sourceBuffer.script.push([0, 1.9]);
        await append(mediaChunk(0, { endFragment: false }), { buffer: true, trail: false });

        expect(cycleLoaded.called).to.be.false; // jshint ignore:line
    });
});

// Without the module, BufferController measures nothing at the end of an append: the step above is the override's.
describe('Dodge mock buffer: BufferController alone', function () {
    let bufferContext, bufferController, sourceBuffer, cycleLoaded;

    beforeEach(function () {
        bufferContext = createDodgeContext();
        bufferController = makeBufferController(bufferContext);
        sourceBuffer = new ScriptedSourceBuffer();
        bufferController.initialize(scriptedMediaSource(sourceBuffer));
        cycleLoaded = sinon.spy();
        bufferController.onBufferCycleLoaded = cycleLoaded;
        return bufferController.createBufferSink(MEDIA_INFO);
    });

    afterEach(function () {
        bufferController.reset();
        releaseDodgeContexts();
    });

    it('measures no segment at the end of an append', async function () {
        sourceBuffer.script.push([0, 1.96]);
        await bufferController.appendToBuffer(mediaChunk(0), { buffer: true, trail: false });

        expect(cycleLoaded.called).to.be.false; // jshint ignore:line
    });
});

// StreamProcessor waits for a prune of the buffer before a request; a defended stream waits only for a removal that
// reaches the playhead or beyond, a seek's or a switch's clear, which BufferController tells apart (PACE-14).
describe('BufferController: whether a pruning is behind the playhead', function () {
    let bufferContext, bufferController, sourceBuffer, playbackController;

    beforeEach(function () {
        bufferContext = createDodgeContext();
        playbackController = new PlaybackControllerMock();
        playbackController.time = 8;
        bufferController = BufferController(bufferContext).create({
            streamInfo: { id: 'stream-1' },
            type: 'video',
            dashMetrics: new DashMetricsMock(),
            errHandler: new ErrorHandlerMock(),
            streamController: new StreamControllerMock(),
            mediaController: new MediaControllerMock(),
            adapter: new AdapterMock(),
            textController: new TextControllerMock(),
            abrController: new AbrControllerMock(),
            representationController: new RepresentationControllerMock(),
            playbackController,
            mediaPlayerModel: new MediaPlayerModelMock(),
            settings: Settings(bufferContext).getInstance()
        });
        sourceBuffer = new ScriptedSourceBuffer();
        sourceBuffer.ranges = [[0, 12]];
        bufferController.initialize(scriptedMediaSource(sourceBuffer));
        return bufferController.createBufferSink(MEDIA_INFO);
    });

    afterEach(function () {
        bufferController.reset();
        releaseDodgeContexts();
    });

    it('is while it removes media behind the playhead only, and not once it is done', async function () {
        const cleared = bufferController.clearBuffers([{ start: 0, end: 5 }]);
        expect(bufferController.getIsPruningInProgress()).to.be.true; // jshint ignore:line
        expect(bufferController.getIsPruningBehindPlayhead()).to.be.true; // jshint ignore:line
        await cleared;
        expect(bufferController.getIsPruningBehindPlayhead()).to.be.false; // jshint ignore:line
    });

    it('is not while it removes media that reaches past the playhead', function () {
        bufferController.clearBuffers([{ start: 0, end: 12 }]);
        expect(bufferController.getIsPruningInProgress()).to.be.true; // jshint ignore:line
        expect(bufferController.getIsPruningBehindPlayhead()).to.be.false; // jshint ignore:line
    });

    it('is not while a removal queued behind one behind the playhead reaches past it', function () {
        bufferController.clearBuffers([{ start: 0, end: 5 }, { start: 9, end: 12 }]);
        expect(bufferController.getIsPruningBehindPlayhead()).to.be.false; // jshint ignore:line
    });

    it('is not while nothing is being removed', function () {
        expect(bufferController.getIsPruningBehindPlayhead()).to.be.false; // jshint ignore:line
    });
});

// BufferController hands an append's error to a handler its instance exposes, which the Dodge override takes for a
// QuotaExceededError of a defended stream (REL-11).
describe('BufferController: an append\'s error', function () {
    let bufferContext, bufferController, sourceBuffer, handled;

    beforeEach(function () {
        bufferContext = createDodgeContext();
        handled = [];
        FactoryMaker.extend('BufferController', function () {
            return { _handleAppendedError: (e) => handled.push(e) };
        }, true, bufferContext);
        bufferController = makeBufferController(bufferContext);
        sourceBuffer = new ScriptedSourceBuffer();
        bufferController.initialize(scriptedMediaSource(sourceBuffer));
        return bufferController.createBufferSink(MEDIA_INFO);
    });

    afterEach(function () {
        bufferController.reset();
        releaseDodgeContexts();
    });

    it('goes to the handler its instance exposes', async function () {
        sourceBuffer.quotaLeft = 1;
        const chunk = mediaChunk(0);
        await bufferController.appendToBuffer(chunk, { buffer: true, trail: false });

        expect(handled.length).to.equal(1);
        expect(handled[0].error.code).to.equal(22);
        expect(handled[0].chunk).to.equal(chunk);
    });
});

/**
 * A flush releases several segments at once, and DodgeHandler fires their
 * events back-to-back. The buffer controller override appends them one at a time
 * (REL-9), so each append's record starts where the previous one ended and each
 * segment is corrected by its own duration.
 */
describe('Dodge mock buffer: each segment of a flush is measured on its own', function () {
    let bufferContext, merged, sourceBuffer, cycleLoaded;

    beforeEach(function () {
        bufferContext = createDodgeContext();
        Debug(bufferContext).getInstance();
        bufferContext._dodgeHandler = { getPlayheadClock: () => null, setLastInitializedRepresentation: () => {},
            isDefendedRepresentation: () => false };
        FactoryMaker.extend('BufferController', DodgeBufferControllerOverride, true, bufferContext);
        merged = BufferController(bufferContext).create({
            streamInfo: { id: 'stream-1' },
            type: 'video',
            dashHandler: {
                getIsDefended: () => true,
                getIsTrailing: () => false,
                hasUnrequestedCycles: () => true
            },
            capabilities: { supportsChangeType: () => true },
            dashMetrics: new DashMetricsMock(),
            errHandler: new ErrorHandlerMock(),
            streamController: new StreamControllerMock(),
            mediaController: new MediaControllerMock(),
            adapter: new AdapterMock(),
            textController: new TextControllerMock(),
            abrController: new AbrControllerMock(),
            representationController: new RepresentationControllerMock(),
            playbackController: new PlaybackControllerMock(),
            mediaPlayerModel: new MediaPlayerModelMock(),
            settings: Settings(bufferContext).getInstance()
        });
        sourceBuffer = new ScriptedSourceBuffer();
        merged.initialize(scriptedMediaSource(sourceBuffer));
        cycleLoaded = sinon.spy();
        merged.onBufferCycleLoaded = cycleLoaded;
        return merged.createBufferSink(MEDIA_INFO);
    });

    afterEach(function () {
        merged.reset();
        releaseDodgeContexts();
    });

    it('two segments released together are each measured by their own append', async function () {
        sourceBuffer.script.push([0, 1.9], [1.9, 4.0], [4.0, 5.8]);
        const request = { buffer: true, trail: false };
        merged._onMediaFragmentLoaded({ chunk: mediaChunk(0), request });
        merged._onMediaFragmentLoaded({ chunk: mediaChunk(1), request });
        await merged._onMediaFragmentLoaded({ chunk: mediaChunk(2), request });

        const durations = cycleLoaded.getCalls().map((c) => c.args[0].actualDuration);
        expect(durations.length).to.equal(3);
        expect(durations[0]).to.be.closeTo(1.9, 1e-9);
        expect(durations[1]).to.be.closeTo(2.1, 1e-9);
        expect(durations[2]).to.be.closeTo(1.8, 1e-9);
    });
});

/**
 * A segment a buffer directive releases is in the level from the moment it is
 * released, at the response, not from the end of its append: the tick after the
 * response reads the level, and an append ends when the member's own segment has
 * gone in, which differs between members of a set (PACE-13). When the append ends,
 * the real buffered time takes the credit's place and the duration variance its
 * difference (PACE-6), so the level does not move.
 */
describe('Dodge mock buffer: a released segment is in the level from its release', function () {
    let bufferContext, merged, sourceBuffer, isDefended;

    beforeEach(function () {
        isDefended = true;
        bufferContext = createDodgeContext();
        Debug(bufferContext).getInstance();
        bufferContext._dodgeHandler = { getPlayheadClock: () => null, setLastInitializedRepresentation: () => {},
            isDefendedRepresentation: () => false };
        FactoryMaker.extend('BufferController', DodgeBufferControllerOverride, true, bufferContext);
        merged = BufferController(bufferContext).create({
            streamInfo: { id: 'stream-1' },
            type: 'video',
            dashHandler: {
                getIsDefended: () => isDefended,
                getIsTrailing: () => false,
                hasUnrequestedCycles: () => true
            },
            capabilities: { supportsChangeType: () => true },
            dashMetrics: new DashMetricsMock(),
            errHandler: new ErrorHandlerMock(),
            streamController: new StreamControllerMock(),
            mediaController: new MediaControllerMock(),
            adapter: new AdapterMock(),
            textController: new TextControllerMock(),
            abrController: new AbrControllerMock(),
            representationController: new RepresentationControllerMock(),
            playbackController: new PlaybackControllerMock(),
            mediaPlayerModel: new MediaPlayerModelMock(),
            settings: Settings(bufferContext).getInstance()
        });
        sourceBuffer = new ScriptedSourceBuffer();
        merged.initialize(scriptedMediaSource(sourceBuffer));
        return merged.createBufferSink(MEDIA_INFO);
    });

    afterEach(function () {
        merged.reset();
        releaseDodgeContexts();
    });

    it('counts a released segment in the level as soon as it is released', function () {
        sourceBuffer.script.push([0, 1.9]);
        merged._onMediaFragmentLoaded({ chunk: mediaChunk(0), request: { buffer: true, trail: false } });

        expect(merged.getBufferLevel()).to.be.closeTo(2, 1e-9);
    });

    it('the level does not move when the released segment\'s append ends', async function () {
        sourceBuffer.script.push([0, 1.9], [1.9, 4.1]);
        // Each release carries the request that fetched its own segment (REL-5).
        merged._onMediaFragmentLoaded({ chunk: mediaChunk(0), request: { buffer: true, trail: false } });
        const appended = merged._onMediaFragmentLoaded({
            chunk: mediaChunk(1), request: { buffer: true, trail: false }
        });
        const levels = [merged.getBufferLevel()];
        await appended;
        levels.push(merged.getBufferLevel());

        expect(levels[0]).to.be.closeTo(4, 1e-9);
        expect(levels[1]).to.be.closeTo(4, 1e-9);
    });

    it('a release that never goes in gives its credit back', async function () {
        // A quality override whose init segments are not cached stalls rather than append (REQ-11).
        const chunk = mediaChunk(0, {
            homeRepresentationId: 'video_1000k',
            representation: { id: 'video_low', segmentDuration: 2, mediaInfo: { type: 'video' } }
        });
        await merged._onMediaFragmentLoaded({ chunk, request: { buffer: true, trail: false } });

        expect(merged.getBufferLevel()).to.equal(0);
    });

    it('a segment no buffer directive released, or of a stream no defense covers, waits for its append', function () {
        sourceBuffer.script.push([0, 1.9], [1.9, 3.9]);
        merged._onMediaFragmentLoaded({ chunk: mediaChunk(0), request: null });
        const undirected = merged.getBufferLevel();
        isDefended = false;
        merged._onMediaFragmentLoaded({ chunk: mediaChunk(1), request: { buffer: true, trail: false } });

        expect(undirected).to.equal(0);
        expect(merged.getBufferLevel()).to.equal(0);
    });
});
