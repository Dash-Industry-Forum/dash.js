import InsufficientBufferRule from '../../../../src/streaming/rules/abr/InsufficientBufferRule.js';
import DodgeInsufficientBufferRuleOverride from '../../../../src/dodge/overrides/DodgeInsufficientBufferRuleOverride.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import Settings from '../../../../src/core/Settings.js';
import {expect} from 'chai';

// The rule waits out its first segments (segmentIgnoreCount). A defended stream's segments go in at moments of the
// member's own, its appends' ends, so for one the warm-up counts the buffer directives DodgeHandler reports, as BOLA
// hears them (SW-10): one at each data buffer directive, a shorter member's trailing ones included, the same in every
// member of a set. A stream no directive is reported for counts its releases (MEDIA_FRAGMENT_LOADED).
// The rule is created with the override merged, as MediaPlayer merges it, unless a test says otherwise.
describe('DodgeInsufficientBufferRuleOverride: the warm-up of a defended stream', function () {
    let dodgeContext, bus, dashMetricsMock, rule, voRepresentation, isDodgeActive, directiveListeners;

    function rulesContext() {
        return {
            getMediaInfo: () => {},
            getMediaType: () => 'video',
            getAbrController: () => ({ getOptimalRepresentationForBitrate: () => voRepresentation }),
            getStreamInfo: () => ({ id: 'DUMMY_STREAM-01' }),
            getRepresentation: () => voRepresentation,
            getScheduleController: () => ({
                getPlaybackController: () => ({ getLowLatencyModeEnabled: () => false })
            })
        };
    }

    function create(merged) {
        isDodgeActive = true;
        directiveListeners = new Set();
        dodgeContext = {
            _dodgeHandler: {
                isDodgeActive: () => isDodgeActive,
                addBufferDirectiveListener: (listener) => directiveListeners.add(listener),
                removeBufferDirectiveListener: (listener) => directiveListeners.delete(listener)
            }
        };
        if (merged) {
            FactoryMaker.extend('InsufficientBufferRule', DodgeInsufficientBufferRuleOverride, true, dodgeContext);
        }
        bus = EventBus(dodgeContext).getInstance();
        dashMetricsMock = new DashMetricsMock();
        dashMetricsMock.addBufferState('video', { state: 'bufferStalled' });
        voRepresentation = { fragmentDuration: 4, id: 1 };
        rule = InsufficientBufferRule(dodgeContext).create({
            dashMetrics: dashMetricsMock,
            settings: Settings(dodgeContext).getInstance()
        });
    }

    beforeEach(function () {
        create(true);
    });

    afterEach(function () {
        rule.reset();
    });

    function appended(startTime) {
        bus.trigger(Events.BYTES_APPENDED_END_FRAGMENT, { mediaType: 'video', startTime });
    }

    function released(start) {
        bus.trigger(Events.MEDIA_FRAGMENT_LOADED, { chunk: { start } }, { streamId: 'DUMMY_STREAM-01', mediaType: 'video' });
    }

    // DodgeHandler's report of a data buffer directive, made before what it releases is fired.
    function directive(start) {
        directiveListeners.forEach(listener => listener({
            streamId: 'DUMMY_STREAM-01', mediaType: 'video', representation: voRepresentation, start, duration: 4
        }));
    }

    function seeking(seekTime) {
        bus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime });
    }

    function isVoting() {
        return rule.getSwitchRequest(rulesContext()).representation !== SwitchRequest.NO_CHANGE;
    }

    it('counts released segments, not appends, while a defense is active', function () {
        appended(0);
        appended(4);
        expect(rule.getSwitchRequest(rulesContext()).representation).to.be.equal(SwitchRequest.NO_CHANGE);
        released(0);
        released(4);
        expect(rule.getSwitchRequest(rulesContext()).representation.id).to.be.equal(1);
    });

    it('counts appends, not releases, while no defense is active', function () {
        isDodgeActive = false;
        released(0);
        released(4);
        expect(rule.getSwitchRequest(rulesContext()).representation).to.be.equal(SwitchRequest.NO_CHANGE);
        appended(0);
        appended(4);
        expect(rule.getSwitchRequest(rulesContext()).representation.id).to.be.equal(1);
    });

    // A shorter member of a set in its trailing padding releases nothing at its buffer directives, where a longer
    // member at the same point of the plan releases its segments. After a seek of the viewer's that keeps the buffer,
    // counting releases ended the longer member's warm-up alone, and its rule voted where the shorter member's did not.
    it('counts the buffer directives reported, so a shorter member\'s trailing ones end its warm-up after a seek', function () {
        directive(0);
        directive(4);
        expect(isVoting()).to.be.true; // jshint ignore:line
        seeking(295);
        expect(isVoting()).to.be.false; // jshint ignore:line
        directive(304);
        expect(isVoting()).to.be.false; // jshint ignore:line
        directive(308);
        expect(isVoting()).to.be.true; // jshint ignore:line
    });

    it('counts a buffer directive once, not again for the segments it releases', function () {
        directive(0);
        released(0);
        expect(isVoting()).to.be.false; // jshint ignore:line
        directive(4);
        released(4);
        expect(isVoting()).to.be.true; // jshint ignore:line
    });

    it('counts the releases of a stream no buffer directive is reported for', function () {
        directive(0);
        bus.trigger(Events.MEDIA_FRAGMENT_LOADED, { chunk: { start: 0 } }, { streamId: 'DUMMY_STREAM-02', mediaType: 'video' });
        expect(isVoting()).to.be.true; // jshint ignore:line
    });

    // ABR drops a source's rules at its teardown; one left listening on the player's event bus counts the next
    // source's releases.
    it('stops hearing buffer directives at its reset', function () {
        expect(directiveListeners.size).to.equal(1);
        rule.reset();
        expect(directiveListeners.size).to.equal(0);
    });

    it('stops counting releases at its reset', function () {
        rule.reset();
        released(0);
        released(4);
        expect(rule.getSwitchRequest(rulesContext()).representation).to.be.equal(SwitchRequest.NO_CHANGE);
    });

    // Without the module, the rule counts appends as dash.js does, whatever a handler on the context reports.
    it('InsufficientBufferRule alone counts appends, not releases, while a defense is active', function () {
        rule.reset();
        create(false);
        released(0);
        released(4);
        expect(rule.getSwitchRequest(rulesContext()).representation).to.be.equal(SwitchRequest.NO_CHANGE);
        appended(0);
        appended(4);
        expect(rule.getSwitchRequest(rulesContext()).representation.id).to.be.equal(1);
    });
});
