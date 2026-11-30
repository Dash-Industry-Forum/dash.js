import { describe, it, beforeEach, afterEach, expect } from 'vite-plus/test';
import ABRRulesCollection from '../../../../src/streaming/rules/abr/ABRRulesCollection.js';
import Settings from '../../../../src/core/Settings.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';

const { BOLA_RULE, THROUGHPUT_RULE, INSUFFICIENT_BUFFER_RULE, SWITCH_HISTORY_RULE, DROPPED_FRAMES_RULE } =
    Constants.QUALITY_SWITCH_RULES;
const { ABANDON_REQUEST_RULE } = Constants.ABANDON_FRAGMENT_RULES;
const SETTINGS_KEYS = [
    'throughputRule', 'bolaRule', 'insufficientBufferRule', 'switchHistoryRule', 'droppedFramesRule',
    'abandonRequestsRule', 'l2ARule', 'loLPRule'
];

describe('ABRRulesCollection', () => {
    let context;
    let settings;
    let abrRulesCollection;

    // Activates exactly the given rules, by their settings key
    function activateRules(...activeKeys) {
        const rules = {};
        SETTINGS_KEYS.forEach((key) => {
            rules[key] = { active: activeKeys.includes(key) };
        });
        settings.update({ streaming: { abr: { rules } } });
    }

    function createUnderTest() {
        const collection = ABRRulesCollection(context).create({
            dashMetrics: new DashMetricsMock(),
            mediaPlayerModel: new MediaPlayerModelMock(),
            settings,
            customParametersModel: CustomParametersModel(context).getInstance()
        });
        collection.initialize();
        return collection;
    }

    function classNames(rules) {
        return rules.map((rule) => rule.getClassName()).sort();
    }

    beforeEach(() => {
        context = {};
        settings = Settings(context).getInstance();
    });

    afterEach(() => {
        abrRulesCollection?.reset();
        abrRulesCollection = null;
    });

    describe('initialize', () => {
        it('creates the active quality switch rules', () => {
            activateRules('throughputRule', 'bolaRule', 'insufficientBufferRule', 'switchHistoryRule',
                'droppedFramesRule', 'abandonRequestsRule');

            abrRulesCollection = createUnderTest();

            expect(classNames(abrRulesCollection.getQualitySwitchRules())).toEqual([
                BOLA_RULE, DROPPED_FRAMES_RULE, INSUFFICIENT_BUFFER_RULE, SWITCH_HISTORY_RULE, THROUGHPUT_RULE
            ].sort());
        });

        it('creates the active abandon fragment rules', () => {
            activateRules('throughputRule', 'bolaRule', 'insufficientBufferRule', 'switchHistoryRule',
                'droppedFramesRule', 'abandonRequestsRule');

            abrRulesCollection = createUnderTest();

            expect(classNames(abrRulesCollection.getAbandonFragmentRules())).toEqual([ABANDON_REQUEST_RULE]);
        });

        it('falls back to BOLA and the throughput rule when no quality switch rule is active', () => {
            activateRules('abandonRequestsRule');

            abrRulesCollection = createUnderTest();

            expect(classNames(abrRulesCollection.getQualitySwitchRules())).toEqual([BOLA_RULE, THROUGHPUT_RULE]);
        });
    });

    describe('settings updates', () => {
        it('updates the quality switch rules when the active rules change', () => {
            activateRules('insufficientBufferRule', 'switchHistoryRule', 'abandonRequestsRule');
            abrRulesCollection = createUnderTest();
            const before = classNames(abrRulesCollection.getQualitySwitchRules());

            activateRules('throughputRule', 'bolaRule');

            expect(before).toEqual([INSUFFICIENT_BUFFER_RULE, SWITCH_HISTORY_RULE]);
            expect(classNames(abrRulesCollection.getQualitySwitchRules())).toEqual([BOLA_RULE, THROUGHPUT_RULE]);
        });

        it('updates the abandon fragment rules when the active rules change', () => {
            activateRules('throughputRule', 'bolaRule');
            abrRulesCollection = createUnderTest();
            const before = classNames(abrRulesCollection.getAbandonFragmentRules());

            activateRules('throughputRule', 'bolaRule', 'abandonRequestsRule');

            expect(before).toEqual([]);
            expect(classNames(abrRulesCollection.getAbandonFragmentRules())).toEqual([ABANDON_REQUEST_RULE]);
        });
    });

    describe('switch requests', () => {
        beforeEach(() => {
            abrRulesCollection = createUnderTest();
        });

        function switchRequest(bitrateInKbit, priority) {
            return { representation: { bitrateInKbit }, priority, reason: { throughput: bitrateInKbit } };
        }

        it('getBestPossibleSwitchRequest returns NO_CHANGE without a rules context', () => {
            expect(abrRulesCollection.getBestPossibleSwitchRequest().representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('shouldAbandonFragment returns NO_CHANGE without a rules context', () => {
            expect(abrRulesCollection.shouldAbandonFragment().representation).toBe(SwitchRequest.NO_CHANGE);
        });

        it('getMinSwitchRequest returns the only request', () => {
            const requests = [switchRequest(5, SwitchRequest.PRIORITY.WEAK)];

            expect(abrRulesCollection.getMinSwitchRequest(requests)).toBe(requests[0]);
        });

        it('getMinSwitchRequest returns the lowest bitrate among requests of the same priority', () => {
            const requests = [
                switchRequest(60, SwitchRequest.PRIORITY.WEAK),
                switchRequest(40, SwitchRequest.PRIORITY.WEAK),
                switchRequest(50, SwitchRequest.PRIORITY.WEAK)
            ];

            expect(abrRulesCollection.getMinSwitchRequest(requests)).toBe(requests[1]);
        });

        it('getMinSwitchRequest returns the request with the strongest priority', () => {
            const requests = [
                switchRequest(60, SwitchRequest.PRIORITY.DEFAULT),
                switchRequest(50, SwitchRequest.PRIORITY.STRONG),
                switchRequest(70, SwitchRequest.PRIORITY.WEAK)
            ];

            expect(abrRulesCollection.getMinSwitchRequest(requests)).toBe(requests[1]);
        });

        it('getMinSwitchRequest returns the lowest bitrate among the requests with the strongest priority', () => {
            const requests = [
                switchRequest(60, SwitchRequest.PRIORITY.DEFAULT),
                switchRequest(50, SwitchRequest.PRIORITY.STRONG),
                switchRequest(40, SwitchRequest.PRIORITY.STRONG),
                switchRequest(70, SwitchRequest.PRIORITY.WEAK)
            ];

            expect(abrRulesCollection.getMinSwitchRequest(requests)).toBe(requests[2]);
        });
    });
});
