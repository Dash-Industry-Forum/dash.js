import BufferController from '../../../../src/streaming/controllers/BufferController.js';
import Settings from '../../../../src/core/Settings.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';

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

import { expect } from 'chai';

// ************************************************************************
// TESTS
// ************************************************************************

/**
 * The mock buffer is a signed correction: onBufferCycleLoaded adds
 * `segmentDuration - actualDuration` per buffered cycle, which is negative
 * whenever a segment runs longer than the MPD says (R5.6 pins that). The
 * correction stays signed so it accumulates across cycles, but the level the
 * player reports is a duration: dash.js already clamps the real part, and every
 * consumer of getBufferLevel() treats it as non-negative.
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

    // A defended stream measures its level against the playhead a player without
    // holes would have, which DodgeBufferControllerOverride answers for.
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

    // R5.14: whether the stream stalls is decided from what is buffered ahead of the real playhead.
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

    // R5.14: the playhead stalls on what is buffered ahead of the real playhead; ABR's buffer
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
