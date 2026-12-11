import InsufficientBufferRule from '../../../../src/streaming/rules/abr/InsufficientBufferRule.js';
import DodgeInsufficientBufferRuleOverride from '../../../../src/dodge/overrides/DodgeInsufficientBufferRuleOverride.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import Settings from '../../../../src/core/Settings.js';
import {expect} from 'chai';

// The rule waits out its first segments (segmentIgnoreCount). A defended stream's segments go in at moments of the
// member's own, its appends' ends, so for one the warm-up counts its releases (MEDIA_FRAGMENT_LOADED, which
// DodgeHandler fires at the buffer directive that releases a segment), the same in every member of a set.
// The rule is created with the override merged, as MediaPlayer merges it, unless a test says otherwise.
describe('DodgeInsufficientBufferRuleOverride: the warm-up of a defended stream', function () {
    let dodgeContext, bus, dashMetricsMock, rule, voRepresentation, isDodgeActive;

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
        dodgeContext = { _dodgeHandler: { isDodgeActive: () => isDodgeActive } };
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
