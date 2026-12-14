import BolaRule from '../../../../src/streaming/rules/abr/BolaRule.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import RulesContextMock from '../../mocks/RulesContextMock.js';
import {expect} from 'chai';

const context = {};
const bolaRule = BolaRule(context).create({});
const rulesContextMock = new RulesContextMock();

describe('BolaRule', function () {
    it('should return an empty switchRequest when getSwitchRequest function is called with an empty parameter', function () {
        const maxIndexRequest = bolaRule.getSwitchRequest();

        expect(maxIndexRequest.representation).to.be.equal(SwitchRequest.NO_CHANGE);
    });

    it('should return an empty switchRequest when getSwitchRequest function is called with an malformed parameter', function () {
        const maxIndexRequest = bolaRule.getSwitchRequest({});

        expect(maxIndexRequest.representation).to.be.equal(SwitchRequest.NO_CHANGE);
    });

    it('should return an empty switchRequest when getSwitchRequest function is called with an well formed parameter', function () {
        const maxIndexRequest = bolaRule.getSwitchRequest(rulesContextMock);

        expect(maxIndexRequest.representation).to.be.equal(SwitchRequest.NO_CHANGE);
    });
});

// The rule hears each media segment loaded through a handler its instance exposes, so an override can change what
// it hears (DodgeBolaRuleOverride).
describe('BolaRule, the segments it hears', function () {
    it('hands MEDIA_FRAGMENT_LOADED to the handler its instance exposes', function () {
        const ownContext = {};
        const heard = [];
        function RecordingOverride() {
            return { _onMediaFragmentLoaded: (e) => heard.push(e) };
        }
        FactoryMaker.extend('BolaRule', RecordingOverride, true, ownContext);
        const rule = BolaRule(ownContext).create({});

        EventBus(ownContext).getInstance().trigger(Events.MEDIA_FRAGMENT_LOADED, { chunk: { start: 4 } },
            { streamId: 'stream-1', mediaType: 'video' });

        expect(heard.length).to.equal(1);
        expect(heard[0].chunk.start).to.equal(4);
        rule.reset();
    });
});

// The level BOLA caps its placeholder buffer with at a segment's arrival is read through its instance, so an override
// can change when it is read (DodgeBolaRuleOverride); by default it is the level dash.js last recorded.
describe('BolaRule, the level it reads at a segment', function () {
    it('reads the level dash.js last recorded through its instance', function () {
        const ownContext = {};
        const rule = BolaRule(ownContext).create({ dashMetrics: { getCurrentBufferLevel: (type) => (type === 'video' ? 9.5 : 0) } });

        expect(rule._getLevelAtNewSegment('video')).to.equal(9.5);
        rule.reset();
    });
});
