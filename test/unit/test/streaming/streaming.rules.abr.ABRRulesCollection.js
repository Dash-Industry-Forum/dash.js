import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import ABRRulesCollection from '../../../../src/streaming/rules/abr/ABRRulesCollection.js';
import Settings from '../../../../src/core/Settings.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';

const {
    BOLA_RULE, THROUGHPUT_RULE, INSUFFICIENT_BUFFER_RULE, SWITCH_HISTORY_RULE, DROPPED_FRAMES_RULE,
    LEARN_TO_ADAPT_RULE, LOL_PLUS_RULE
} = Constants.QUALITY_SWITCH_RULES;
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

    function ruleNamed(rules, name) {
        return rules.find((rule) => rule.getClassName() === name);
    }

    // A custom rule as the app passes it: a factory whose create() returns the rule
    function customRule(className, methods) {
        const rule = { getClassName: () => className, ...methods };
        return () => ({ create: () => rule });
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

    it('creates L2A and LoL+ when they are active', () => {
        activateRules('l2ARule', 'loLPRule');

        abrRulesCollection = createUnderTest();

        expect(classNames(abrRulesCollection.getQualitySwitchRules()))
            .toEqual([LEARN_TO_ADAPT_RULE, LOL_PLUS_RULE].sort());
    });

    it('adds the custom rules of the app', () => {
        activateRules('throughputRule');
        const customParametersModel = CustomParametersModel(context).getInstance();
        customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'CustomQuality',
            customRule('CustomQuality'));
        customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.ABANDON_FRAGMENT_RULES, 'CustomAbandon',
            customRule('CustomAbandon'));

        abrRulesCollection = createUnderTest();

        expect(classNames(abrRulesCollection.getQualitySwitchRules())).toEqual(['CustomQuality', THROUGHPUT_RULE]);
        expect(classNames(abrRulesCollection.getAbandonFragmentRules())).toEqual(['CustomAbandon']);
    });

    describe('settings updates', () => {
        it('keeps one instance of each custom rule when the active rules change', () => {
            activateRules('throughputRule');
            const customParametersModel = CustomParametersModel(context).getInstance();
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'CustomQuality',
                customRule('CustomQuality'));
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.ABANDON_FRAGMENT_RULES, 'CustomAbandon',
                customRule('CustomAbandon'));
            abrRulesCollection = createUnderTest();

            activateRules('throughputRule', 'bolaRule');
            activateRules('throughputRule');

            expect(classNames(abrRulesCollection.getQualitySwitchRules())).toEqual(['CustomQuality', THROUGHPUT_RULE]);
            expect(classNames(abrRulesCollection.getAbandonFragmentRules())).toEqual(['CustomAbandon']);
        });

        it('adds a custom rule of the app on the next change of the active rules', () => {
            activateRules('throughputRule');
            abrRulesCollection = createUnderTest();

            CustomParametersModel(context).getInstance().addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES,
                'CustomQuality', customRule('CustomQuality'));
            activateRules('throughputRule', 'bolaRule');

            expect(classNames(abrRulesCollection.getQualitySwitchRules()))
                .toEqual([BOLA_RULE, 'CustomQuality', THROUGHPUT_RULE].sort());
        });

        it('replaces a custom rule that the app updates under the same name', () => {
            activateRules('throughputRule');
            const customParametersModel = CustomParametersModel(context).getInstance();
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'MyRule',
                customRule('RuleA'));
            abrRulesCollection = createUnderTest();

            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'MyRule',
                customRule('RuleB'));
            activateRules('throughputRule', 'bolaRule');

            expect(classNames(abrRulesCollection.getQualitySwitchRules()))
                .toEqual([BOLA_RULE, 'RuleB', THROUGHPUT_RULE].sort());
        });

        it('moves a custom rule when the app changes its type under the same name', () => {
            activateRules('throughputRule');
            const customParametersModel = CustomParametersModel(context).getInstance();
            const rule = customRule('MyRule');
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.ABANDON_FRAGMENT_RULES, 'MyRule', rule);
            abrRulesCollection = createUnderTest();

            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'MyRule', rule);
            activateRules('throughputRule', 'bolaRule');

            expect(classNames(abrRulesCollection.getQualitySwitchRules()))
                .toEqual([BOLA_RULE, 'MyRule', THROUGHPUT_RULE].sort());
            expect(classNames(abrRulesCollection.getAbandonFragmentRules())).toEqual([]);
        });

        it('keeps the instance of a custom rule that the app adds again unchanged', () => {
            activateRules('throughputRule');
            const customParametersModel = CustomParametersModel(context).getInstance();
            const rule = () => ({ create: () => ({ getClassName: () => 'MyRule' }) });
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'MyRule', rule);
            abrRulesCollection = createUnderTest();
            const before = ruleNamed(abrRulesCollection.getQualitySwitchRules(), 'MyRule');

            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'MyRule', rule);
            activateRules('throughputRule', 'bolaRule');

            expect(ruleNamed(abrRulesCollection.getQualitySwitchRules(), 'MyRule')).toBe(before);
        });

        it('drops a custom rule that the app removes', () => {
            activateRules('throughputRule');
            const customParametersModel = CustomParametersModel(context).getInstance();
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'CustomQuality',
                customRule('CustomQuality'));
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.ABANDON_FRAGMENT_RULES, 'CustomAbandon',
                customRule('CustomAbandon'));
            abrRulesCollection = createUnderTest();

            customParametersModel.removeAllAbrCustomRule();
            activateRules('throughputRule', 'bolaRule');

            expect(classNames(abrRulesCollection.getQualitySwitchRules())).toEqual([BOLA_RULE, THROUGHPUT_RULE]);
            expect(classNames(abrRulesCollection.getAbandonFragmentRules())).toEqual([]);
        });

        it('adds a custom rule again after the app removed and re-added it', () => {
            activateRules('throughputRule');
            const customParametersModel = CustomParametersModel(context).getInstance();
            const rule = customRule('MyRule');
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'MyRule', rule);
            abrRulesCollection = createUnderTest();

            customParametersModel.removeAbrCustomRule('MyRule');
            activateRules('throughputRule', 'bolaRule');
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'MyRule', rule);
            activateRules('throughputRule');

            expect(classNames(abrRulesCollection.getQualitySwitchRules())).toEqual(['MyRule', THROUGHPUT_RULE]);
        });

        it('keeps a custom rule that shares its class name with a deactivated built-in rule', () => {
            activateRules('throughputRule', 'bolaRule');
            CustomParametersModel(context).getInstance().addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES,
                'MyThroughputRule', customRule(THROUGHPUT_RULE));
            abrRulesCollection = createUnderTest();

            activateRules('bolaRule');

            expect(classNames(abrRulesCollection.getQualitySwitchRules())).toEqual([BOLA_RULE, THROUGHPUT_RULE]);
        });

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

    describe('custom rules invariant', () => {
        const RULE_NAMES = ['RuleA', 'RuleB', 'RuleC'];
        const TYPES = [Constants.RULES_TYPES.QUALITY_SWITCH_RULES, Constants.RULES_TYPES.ABANDON_FRAGMENT_RULES];

        // Seeded pseudo random numbers (mulberry32), so a failing sequence can be reproduced
        function seededRandom(seed) {
            return () => {
                seed = (seed + 0x6D2B79F5) | 0;
                let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
                t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
                return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
            };
        }

        // A custom rule factory whose instances remember the factory that created them and count their resets.
        // Every instance it creates is added to created.
        function trackedFactory(className, created) {
            const factory = () => ({
                create: () => {
                    const instance = { getClassName: () => className, createdBy: factory, resetCount: 0 };
                    instance.reset = () => {
                        instance.resetCount++;
                    };
                    created.push(instance);
                    return instance;
                }
            });
            return factory;
        }

        // Every custom rule of the app has exactly one instance, in the list of its type, created by its current
        // factory, and the collection holds no other custom instance. Every instance that left the collection was
        // reset once, and no instance in the collection was reset.
        function expectCustomRulesInSync(customParametersModel, created, step) {
            const lists = {
                [Constants.RULES_TYPES.QUALITY_SWITCH_RULES]: abrRulesCollection.getQualitySwitchRules(),
                [Constants.RULES_TYPES.ABANDON_FRAGMENT_RULES]: abrRulesCollection.getAbandonFragmentRules()
            };
            const appRules = customParametersModel.getAbrCustomRules();
            appRules.forEach((rule) => {
                TYPES.forEach((type) => {
                    const count = lists[type].filter(instance => instance.createdBy === rule.rule).length;
                    expect(count, `step ${step}: instances of ${rule.rulename} in ${type}`)
                        .toBe(type === rule.type ? 1 : 0);
                });
            });
            const customInstances = TYPES.flatMap(type => lists[type].filter(instance => instance.createdBy));
            expect(customInstances.length, `step ${step}: custom instances in the collection`).toBe(appRules.length);
            created.forEach((instance) => {
                expect(instance.resetCount, `step ${step}: resets of a ${instance.getClassName()} instance`)
                    .toBe(customInstances.includes(instance) ? 0 : 1);
            });
        }

        [1, 2, 3].forEach((seed) => {
            it(`stays in sync with the custom rules of the app over a random sequence (seed ${seed})`, () => {
                const random = seededRandom(seed);
                const created = [];
                const pick = (items) => items[Math.floor(random() * items.length)];
                // Two factories per name, so an update can swap the factory; a factory is never shared between names,
                // so each instance belongs to exactly one name. RuleC shares its class name with a built-in rule.
                const classNameOf = name => (name === 'RuleC' ? THROUGHPUT_RULE : name);
                const factoriesByName = Object.fromEntries(RULE_NAMES.map(name =>
                    [name, [trackedFactory(classNameOf(name), created), trackedFactory(classNameOf(name), created)]]));
                const customParametersModel = CustomParametersModel(context).getInstance();
                activateRules('throughputRule');
                abrRulesCollection = createUnderTest();
                expectCustomRulesInSync(customParametersModel, created, 0);

                for (let step = 1; step <= 50; step++) {
                    const action = random();
                    if (action < 0.5) {
                        const name = pick(RULE_NAMES);
                        customParametersModel.addAbrCustomRule(pick(TYPES), name, pick(factoriesByName[name]));
                    } else if (action < 0.8) {
                        customParametersModel.removeAbrCustomRule(pick(RULE_NAMES));
                    } else if (action < 0.85) {
                        customParametersModel.removeAllAbrCustomRule();
                    }
                    activateRules(...SETTINGS_KEYS.filter(() => random() < 0.3));
                    expectCustomRulesInSync(customParametersModel, created, step);
                }

                abrRulesCollection.reset();
                created.forEach((instance) => {
                    expect(instance.resetCount, `after reset: resets of a ${instance.getClassName()} instance`).toBe(1);
                });
            });
        });
    });

    describe('getBestPossibleSwitchRequest', () => {
        let rulesContext;

        function stubSwitchRequest(name, switchRequest) {
            return vi.spyOn(ruleNamed(abrRulesCollection.getQualitySwitchRules(), name), 'getSwitchRequest')
                .mockReturnValue(switchRequest);
        }

        beforeEach(() => {
            activateRules('throughputRule', 'bolaRule', 'insufficientBufferRule');
            abrRulesCollection = createUnderTest();
            rulesContext = { getMediaType: () => 'video' };
        });

        [
            { bolaState: true, asked: BOLA_RULE, skipped: THROUGHPUT_RULE },
            { bolaState: false, asked: THROUGHPUT_RULE, skipped: BOLA_RULE }
        ].forEach(({ bolaState, asked, skipped }) => {
            it(`asks ${asked} but not ${skipped} when the BOLA state is ${bolaState}`, () => {
                abrRulesCollection.setBolaState('video', bolaState);
                const noChange = { representation: SwitchRequest.NO_CHANGE };
                const askedRule = stubSwitchRequest(asked, noChange);
                const skippedRule = stubSwitchRequest(skipped, noChange);
                const otherRule = stubSwitchRequest(INSUFFICIENT_BUFFER_RULE, noChange);

                abrRulesCollection.getBestPossibleSwitchRequest(rulesContext);

                expect(abrRulesCollection.getBolaState('video')).toBe(bolaState);
                expect(askedRule).toHaveBeenCalledWith(rulesContext);
                expect(skippedRule).not.toHaveBeenCalled();
                expect(otherRule).toHaveBeenCalledWith(rulesContext);
            });
        });

        it('returns the lowest bitrate among the rules that ask for a change', () => {
            const low = { representation: { bitrateInKbit: 1000 }, priority: SwitchRequest.PRIORITY.DEFAULT };
            const high = { representation: { bitrateInKbit: 3000 }, priority: SwitchRequest.PRIORITY.DEFAULT };
            stubSwitchRequest(THROUGHPUT_RULE, high);
            stubSwitchRequest(INSUFFICIENT_BUFFER_RULE, low);

            expect(abrRulesCollection.getBestPossibleSwitchRequest(rulesContext)).toBe(low);
        });

        it('returns NO_CHANGE when no rule asks for a change', () => {
            stubSwitchRequest(THROUGHPUT_RULE, { representation: SwitchRequest.NO_CHANGE });
            stubSwitchRequest(INSUFFICIENT_BUFFER_RULE, { representation: SwitchRequest.NO_CHANGE });

            expect(abrRulesCollection.getBestPossibleSwitchRequest(rulesContext).representation)
                .toBe(SwitchRequest.NO_CHANGE);
        });
    });

    describe('shouldAbandonFragment', () => {
        it('returns the abandon request of a rule and forces the abandonment', () => {
            activateRules('throughputRule', 'abandonRequestsRule');
            abrRulesCollection = createUnderTest();
            const abandonRequest = {
                representation: { bitrateInKbit: 1000 },
                priority: SwitchRequest.PRIORITY.DEFAULT,
                reason: {}
            };
            vi.spyOn(abrRulesCollection.getAbandonFragmentRules()[0], 'shouldAbandon').mockReturnValue(abandonRequest);

            const switchRequest = abrRulesCollection.shouldAbandonFragment({});

            expect(switchRequest).toBe(abandonRequest);
            expect(switchRequest.reason.forceAbandon).toBe(true);
        });
    });

    describe('rule lifecycle', () => {
        it('passes clearDataForStream and handleNewMediaInfo to the rules that support them', () => {
            const clearDataForStream = vi.fn();
            const handleNewMediaInfo = vi.fn();
            CustomParametersModel(context).getInstance().addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES,
                'Custom', customRule('Custom', { clearDataForStream, handleNewMediaInfo }));
            CustomParametersModel(context).getInstance().addAbrCustomRule(Constants.RULES_TYPES.ABANDON_FRAGMENT_RULES,
                'CustomAbandon', customRule('CustomAbandon', { handleNewMediaInfo }));
            abrRulesCollection = createUnderTest();
            const mediaInfo = { type: 'video' };

            abrRulesCollection.clearDataForStream('streamId');
            abrRulesCollection.handleNewMediaInfo(mediaInfo);

            expect(clearDataForStream).toHaveBeenCalledWith('streamId');
            expect(handleNewMediaInfo).toHaveBeenCalledTimes(2);
            expect(handleNewMediaInfo).toHaveBeenCalledWith(mediaInfo);
        });

        it('resets a built-in rule that is deactivated and keeps the active ones', () => {
            activateRules('throughputRule', 'bolaRule', 'insufficientBufferRule', 'abandonRequestsRule');
            abrRulesCollection = createUnderTest();
            const resets = [BOLA_RULE, THROUGHPUT_RULE, INSUFFICIENT_BUFFER_RULE].map(name =>
                vi.spyOn(ruleNamed(abrRulesCollection.getQualitySwitchRules(), name), 'reset'));
            const abandonReset = vi.spyOn(ruleNamed(abrRulesCollection.getAbandonFragmentRules(), ABANDON_REQUEST_RULE),
                'reset');

            activateRules('throughputRule', 'insufficientBufferRule');

            const [bolaReset, throughputReset, insufficientBufferReset] = resets;
            expect(bolaReset).toHaveBeenCalledOnce();
            expect(abandonReset).toHaveBeenCalledOnce();
            expect(throughputReset).not.toHaveBeenCalled();
            expect(insufficientBufferReset).not.toHaveBeenCalled();
        });

        it('resets the fallback BOLA rule once a quality switch rule is activated', () => {
            activateRules('abandonRequestsRule');
            abrRulesCollection = createUnderTest();
            const bolaReset = vi.spyOn(ruleNamed(abrRulesCollection.getQualitySwitchRules(), BOLA_RULE), 'reset');
            const throughput = ruleNamed(abrRulesCollection.getQualitySwitchRules(), THROUGHPUT_RULE);
            const throughputReset = vi.spyOn(throughput, 'reset');

            activateRules('throughputRule');

            expect(bolaReset).toHaveBeenCalledOnce();
            expect(throughputReset).not.toHaveBeenCalled();
            expect(abrRulesCollection.getQualitySwitchRules()).toEqual([throughput]);
        });

        it('resets the instance of a custom rule that the app removes', () => {
            const reset = vi.fn();
            const customParametersModel = CustomParametersModel(context).getInstance();
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'Custom',
                customRule('Custom', { reset }));
            abrRulesCollection = createUnderTest();

            customParametersModel.removeAbrCustomRule('Custom');
            activateRules('throughputRule');

            expect(reset).toHaveBeenCalledOnce();
        });

        it('resets the old instance of a custom rule that the app replaces', () => {
            const resetOld = vi.fn();
            const resetNew = vi.fn();
            const customParametersModel = CustomParametersModel(context).getInstance();
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'Custom',
                customRule('Custom', { reset: resetOld }));
            abrRulesCollection = createUnderTest();

            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'Custom',
                customRule('Custom', { reset: resetNew }));
            activateRules('throughputRule');

            expect(resetOld).toHaveBeenCalledOnce();
            expect(resetNew).not.toHaveBeenCalled();
        });

        it('does not reset the instance of a custom rule that the app adds again unchanged', () => {
            const reset = vi.fn();
            const rule = customRule('Custom', { reset });
            const customParametersModel = CustomParametersModel(context).getInstance();
            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'Custom', rule);
            abrRulesCollection = createUnderTest();

            customParametersModel.addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES, 'Custom', rule);
            activateRules('throughputRule');

            expect(reset).not.toHaveBeenCalled();
        });

        it('resets the rules and stops following the settings on reset', () => {
            const reset = vi.fn();
            CustomParametersModel(context).getInstance().addAbrCustomRule(Constants.RULES_TYPES.QUALITY_SWITCH_RULES,
                'Custom', customRule('Custom', { reset }));
            abrRulesCollection = createUnderTest();

            abrRulesCollection.reset();
            activateRules('throughputRule');

            expect(reset).toHaveBeenCalledOnce();
            expect(abrRulesCollection.getQualitySwitchRules()).toEqual([]);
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

        it('getMinSwitchRequest returns nothing for no requests', () => {
            expect(abrRulesCollection.getMinSwitchRequest([])).toBeUndefined();
        });

        it('getMinSwitchRequest prefers DEFAULT over WEAK priority and ignores NO_CHANGE', () => {
            const requests = [
                { representation: SwitchRequest.NO_CHANGE, priority: SwitchRequest.PRIORITY.STRONG },
                switchRequest(40, SwitchRequest.PRIORITY.WEAK),
                switchRequest(60, SwitchRequest.PRIORITY.DEFAULT)
            ];

            expect(abrRulesCollection.getMinSwitchRequest(requests)).toBe(requests[2]);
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
