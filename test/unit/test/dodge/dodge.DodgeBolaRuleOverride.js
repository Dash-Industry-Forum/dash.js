import DodgeBolaRuleOverride from '../../../../src/dodge/overrides/DodgeBolaRuleOverride.js';
import sinon from 'sinon';
import { expect } from 'chai';

// BOLA keeps a state per stream from the segments it hears loaded (BolaRule._onMediaFragmentLoaded). DodgeHandler
// fires dash.js's MEDIA_FRAGMENT_LOADED where a buffer directive releases a segment, with the representation the
// segment came from, so a member fetching a cycle group from another representation, or a shorter member in its
// trailing padding, which releases nothing, would set BOLA's state apart from its set-mates'. For a defended stream
// BOLA hears its buffer directives instead, one at each data buffer directive, from DodgeHandler (SW-10).
describe('DodgeBolaRuleOverride: what BOLA hears of a defended stream', function () {
    let parent, dodgeHandler, override, listener;

    const home = { id: 'video_high', mediaInfo: { type: 'video' } };
    const alternate = { id: 'video_low', mediaInfo: { type: 'video' } };

    beforeEach(function () {
        parent = { _onMediaFragmentLoaded: sinon.spy(), reset: sinon.spy(), _getLevelAtNewSegment: sinon.stub().returns(7) };
        dodgeHandler = {
            addBufferDirectiveListener: sinon.spy((fn) => {
                listener = fn;
            }),
            removeBufferDirectiveListener: sinon.spy(),
            refreshBufferLevel: sinon.spy()
        };
        override = DodgeBolaRuleOverride.call({ context: { _dodgeHandler: dodgeHandler }, parent, factory: {} });
    });

    function directive(start, mediaType = 'video') {
        listener({ streamId: 'stream-1', mediaType, representation: home, start, duration: 2 });
    }

    function loaded(representation, start, mediaType = 'video') {
        override._onMediaFragmentLoaded({
            streamId: 'stream-1', mediaType,
            chunk: { start, duration: 2, representation: Object.assign({}, representation, { mediaInfo: { type: mediaType } }) }
        });
    }

    it('listens for buffer directives from the time it is created', function () {
        expect(dodgeHandler.addBufferDirectiveListener.calledOnce).to.be.true; // jshint ignore:line
        expect(listener).to.be.a('function');
    });

    it('a buffer directive reaches BOLA as a segment of the home representation at the directive\'s position', function () {
        directive(8);

        expect(parent._onMediaFragmentLoaded.calledOnce).to.be.true; // jshint ignore:line
        const e = parent._onMediaFragmentLoaded.firstCall.args[0];
        expect(e.streamId).to.equal('stream-1');
        expect(e.chunk.start).to.equal(8);
        expect(e.chunk.duration).to.equal(2);
        expect(e.chunk.representation).to.equal(home);
    });

    it('dash.js\'s own release of a segment of a stream it hears from buffer directives does not reach BOLA', function () {
        directive(8);
        loaded(alternate, 8);
        loaded(home, 8);

        expect(parent._onMediaFragmentLoaded.calledOnce).to.be.true; // jshint ignore:line
    });

    it('a stream no buffer directive has reached passes dash.js\'s releases to BOLA', function () {
        directive(8, 'video');
        loaded(home, 0, 'audio');

        expect(parent._onMediaFragmentLoaded.calledTwice).to.be.true; // jshint ignore:line
        expect(parent._onMediaFragmentLoaded.secondCall.args[0].chunk.start).to.equal(0);
    });

    // BOLA caps its placeholder buffer at a segment's arrival with the level dash.js last recorded, which a stream
    // records at moments of its own (its appends, the element's timeupdate): members of a set whose levels are equal at
    // every moment would cap it differently. The level of a media type BOLA hears from buffer directives is recorded
    // again first, at the response or buffer directive every member reaches at the same moment.
    it('records the level of a media type it hears from buffer directives again before BOLA reads it at a segment', function () {
        directive(8);
        expect(override._getLevelAtNewSegment('video')).to.equal(7);
        expect(dodgeHandler.refreshBufferLevel.calledOnceWith('video')).to.be.true; // jshint ignore:line
        expect(dodgeHandler.refreshBufferLevel.calledBefore(parent._getLevelAtNewSegment)).to.be.true; // jshint ignore:line
    });

    it('leaves a media type no buffer directive has reached to dash.js\'s reading', function () {
        directive(8, 'video');
        expect(override._getLevelAtNewSegment('audio')).to.equal(7);
        expect(dodgeHandler.refreshBufferLevel.called).to.be.false; // jshint ignore:line
    });

    it('reset stops listening and resets the rule', function () {
        override.reset();

        expect(dodgeHandler.removeBufferDirectiveListener.calledOnce).to.be.true; // jshint ignore:line
        expect(dodgeHandler.removeBufferDirectiveListener.firstCall.args[0]).to.equal(listener);
        expect(parent.reset.calledOnce).to.be.true; // jshint ignore:line
    });

    it('after a reset, a stream it heard from buffer directives passes dash.js\'s releases to BOLA again', function () {
        directive(8);
        override.reset();
        loaded(home, 10);

        expect(parent._onMediaFragmentLoaded.calledTwice).to.be.true; // jshint ignore:line
    });
});
