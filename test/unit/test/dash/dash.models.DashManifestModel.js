import { describe, it, beforeEach, expect } from 'vite-plus/test';
import DashManifestModel from '../../../../src/dash/models/DashManifestModel.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import BaseURL from '../../../../src/dash/vo/BaseURL.js';
import DescriptorType from '../../../../src/dash/vo/DescriptorType.js';
import MpdHelper from '../../helpers/MPDHelper.js';
import VoHelper from '../../helpers/VOHelper.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';

const TEST_URL = 'http://www.example.com/';
const RELATIVE_TEST_URL = 'test/';
const SERVICE_LOCATION = 'testServiceLocation';

// Two static Periods without @start and @duration, and no MPD@mediaPresentationDuration
function createMpdWithoutDuration() {
    return {
        manifest: {
            Period: [{ id: '153199' }, { id: '153202' }],
            type: 'static'
        },
        maxSegmentDuration: 4.5,
        mediaPresentationDuration: 300.0
    };
}

describe('DashManifestModel', () => {
    let context;
    let errorHandlerMock;
    let mpdHelper;
    let voHelper;
    let dashManifestModel;

    function createUnderTest(config = { errHandler: errorHandlerMock }) {
        const model = DashManifestModel(context).getInstance();
        model.setConfig(config);
        return model;
    }

    beforeEach(() => {
        context = {};
        errorHandlerMock = new ErrorHandlerMock();
        mpdHelper = new MpdHelper();
        voHelper = new VoHelper();
    });

    describe('without setConfig', () => {
        it('throws the missing config error when getRegularPeriods needs the end time of the last Period', () => {
            const model = createUnderTest(null);

            expect(() => model.getRegularPeriods(createMpdWithoutDuration())).toThrow(Constants.MISSING_CONFIG_ERROR);
        });
    });

    describe('with setConfig', () => {
        beforeEach(() => {
            dashManifestModel = createUnderTest();
        });

        describe('getIsTypeOf', () => {
            it('throws when the adaptation or the type is missing', () => {
                const adaptation = mpdHelper.composeAdaptation('video');

                expect(() => dashManifestModel.getIsTypeOf()).toThrow('adaptation is not defined');
                expect(() => dashManifestModel.getIsTypeOf(adaptation)).toThrow('type is not defined');
                expect(() => dashManifestModel.getIsTypeOf(adaptation, '')).toThrow('type is not defined');
            });
        });

        describe('getSuggestedPresentationDelay', () => {
            [
                { title: 'null when the mpd is undefined', mpd: undefined, expected: null },
                { title: 'null when the mpd is an empty object', mpd: {}, expected: null },
                { title: '@suggestedPresentationDelay', mpd: { suggestedPresentationDelay: 5 }, expected: 5 }
            ].forEach(({ title, mpd, expected }) => {
                it(`returns ${title}`, () => {
                    const suggestedPresentationDelay = dashManifestModel.getSuggestedPresentationDelay(mpd);

                    expect(suggestedPresentationDelay).toBe(expected);
                });
            });
        });

        describe('getAvailabilityStartTime', () => {
            [
                { title: 'the mpd is undefined', mpd: undefined },
                { title: 'the mpd is an empty object', mpd: {} }
            ].forEach(({ title, mpd }) => {
                it(`returns null when ${title}`, () => {
                    const availabilityStartTime = dashManifestModel.getAvailabilityStartTime(mpd);

                    expect(availabilityStartTime).toBeNull();
                });
            });

            it('returns the availabilityStartTime in milliseconds when the mpd has one', () => {
                const now = new Date();
                const mpd = { availabilityStartTime: now };

                const availabilityStartTime = dashManifestModel.getAvailabilityStartTime(mpd);

                expect(availabilityStartTime).toBe(now.getTime());
            });
        });

        describe('getLanguageForAdaptation', () => {
            it('returns an empty string when the adaptation is undefined', () => {
                const language = dashManifestModel.getLanguageForAdaptation();

                expect(language).toBe('');
            });
        });

        describe('descriptor materialization', () => {
            [
                { methodName: 'getViewpointForAdaptation', propertyName: DashConstants.VIEWPOINT },
                { methodName: 'getAccessibilityForAdaptation', propertyName: DashConstants.ACCESSIBILITY },
                {
                    methodName: 'getAudioChannelConfigurationForAdaptation',
                    propertyName: DashConstants.AUDIO_CHANNEL_CONFIGURATION
                },
                {
                    methodName: 'getAudioChannelConfigurationForRepresentation',
                    propertyName: DashConstants.AUDIO_CHANNEL_CONFIGURATION
                },
                { methodName: 'getEssentialProperties', propertyName: DashConstants.ESSENTIAL_PROPERTY },
                { methodName: 'getSupplementalProperties', propertyName: DashConstants.SUPPLEMENTAL_PROPERTY }
            ].forEach(({ methodName, propertyName }) => {
                describe(methodName, () => {
                    it('returns an empty array for missing descriptors', () => {
                        expect(dashManifestModel[methodName]()).toEqual([]);
                        expect(dashManifestModel[methodName]({})).toEqual([]);
                        expect(dashManifestModel[methodName]({ [propertyName]: [] })).toEqual([]);
                    });

                    it('materializes a single DescriptorType without mutating the source', () => {
                        const descriptor = Object.freeze({
                            schemeIdUri: 'test.scheme.single',
                            value: 0,
                            id: 'single',
                            [DashConstants.DVB_URL]: 'https://example.com'
                        });
                        const descriptors = Object.freeze([descriptor]);
                        const element = { [propertyName]: descriptors };

                        const result = dashManifestModel[methodName](element);

                        expect(result).toHaveLength(1);
                        expect(result[0]).toBeInstanceOf(DescriptorType);
                        expect(result[0]).not.toBe(descriptor);
                        expect(result[0].schemeIdUri).toBe('test.scheme.single');
                        expect(result[0].value).toBe('0');
                        expect(result[0].id).toBe('single');
                        expect(result[0].dvbUrl).toBe('https://example.com');
                        expect(element[propertyName]).toBe(descriptors);
                    });

                    it('preserves the descriptor order without mutating the source', () => {
                        const firstDescriptor = Object.freeze({ schemeIdUri: 'test.scheme.first', value: 'first' });
                        const secondDescriptor = Object.freeze({ schemeIdUri: 'test.scheme.second', value: false });
                        const descriptors = Object.freeze([firstDescriptor, secondDescriptor]);
                        const element = { [propertyName]: descriptors };

                        const result = dashManifestModel[methodName](element);

                        expect(result).toHaveLength(2);
                        expect(result.every(descriptor => descriptor instanceof DescriptorType)).toBe(true);
                        expect(result.map(descriptor => descriptor.schemeIdUri))
                            .toEqual(['test.scheme.first', 'test.scheme.second']);
                        expect(result.map(descriptor => descriptor.value)).toEqual(['first', 'false']);
                        expect(result[0]).not.toBe(firstDescriptor);
                        expect(result[1]).not.toBe(secondDescriptor);
                        expect(element[propertyName]).toBe(descriptors);
                    });

                    it('preserves descriptors sharing the same schemeIdUri', () => {
                        const descriptors = Object.freeze([
                            Object.freeze({ schemeIdUri: 'test.scheme.shared', value: '1' }),
                            Object.freeze({ schemeIdUri: 'test.scheme.shared', value: '2' })
                        ]);
                        const element = { [propertyName]: descriptors };

                        const result = dashManifestModel[methodName](element);

                        expect(result).toHaveLength(2);
                        expect(result.map(descriptor => descriptor.schemeIdUri))
                            .toEqual(['test.scheme.shared', 'test.scheme.shared']);
                        expect(result.map(descriptor => descriptor.value)).toEqual(['1', '2']);
                    });
                });
            });
        });

        describe('getRolesForAdaptation', () => {
            it('returns an empty array when the adaptation is undefined', () => {
                const rolesArray = dashManifestModel.getRolesForAdaptation();

                expect(rolesArray).toEqual([]);
            });

            it('returns DescriptorTypes with the value Main sanitized only for the MPEG Role scheme', () => {
                const adaptation = {
                    Role: [
                        Object.freeze({ schemeIdUri: Constants.DASH_ROLE_SCHEME_ID, value: 'Main' }),
                        { schemeIdUri: 'my.own.scheme', value: 'Main' }
                    ]
                };

                const rolesArray = dashManifestModel.getRolesForAdaptation(adaptation);
                const rolesArrayFromSecondCall = dashManifestModel.getRolesForAdaptation(adaptation);

                expect(rolesArray).toHaveLength(2);
                expect(rolesArray[0]).toBeInstanceOf(DescriptorType);
                expect(rolesArray[0].value).toBe(DashConstants.MAIN);
                expect(rolesArray[1].value).toBe('Main');
                expect(adaptation.Role[0].value).toBe('Main');
                expect(rolesArrayFromSecondCall[0]).toBeInstanceOf(DescriptorType);
                expect(rolesArrayFromSecondCall[0].value).toBe(DashConstants.MAIN);
            });
        });

        describe('combined Property descriptors', () => {
            it('returns the EssentialProperties common to all Representations plus those of the AdaptationSet', () => {
                const adaptation = {
                    Representation: [
                        {
                            EssentialProperty: [
                                { schemeIdUri: 'test.scheme.A', value: '1' },
                                { schemeIdUri: 'test.scheme.A', value: '2' },
                                { schemeIdUri: 'test.scheme.B', value: 'XYZ' }
                            ]
                        },
                        {
                            EssentialProperty: [
                                { schemeIdUri: 'test.scheme.A', value: '1' },
                                { schemeIdUri: 'test.scheme.A', value: '2' },
                                { schemeIdUri: 'test.scheme.B', value: 'ABC' }
                            ]
                        }
                    ],
                    EssentialProperty: [
                        { schemeIdUri: 'test.scheme.A', value: '1' },
                        { schemeIdUri: 'test.scheme.B' }
                    ]
                };

                const essPropArray = dashManifestModel.getCombinedEssentialPropertiesForAdaptationSet(adaptation);

                expect(essPropArray.map(p => [p.schemeIdUri, p.value])).toEqual([
                    ['test.scheme.A', '1'],
                    ['test.scheme.A', '2'],
                    ['test.scheme.B', null]
                ]);
            });

            [
                {
                    propertyName: DashConstants.ESSENTIAL_PROPERTY,
                    getterName: 'getCombinedEssentialPropertiesForAdaptationSet'
                },
                {
                    propertyName: DashConstants.SUPPLEMENTAL_PROPERTY,
                    getterName: 'getCombinedSupplementalPropertiesForAdaptationSet'
                }
            ].forEach(({ propertyName, getterName }) => {
                it(`combines ${propertyName} consistently without mutating Representations`, () => {
                    const representationProperty = Object.freeze({
                        schemeIdUri: 'test.scheme.representation',
                        value: 'representation'
                    });
                    const representationProperties = Object.freeze([representationProperty]);
                    const adaptationProperty = Object.freeze({
                        schemeIdUri: Constants.EXT_URL_QUERY_INFO_SCHEME,
                        value: 'adaptation'
                    });
                    const adaptationProperties = Object.freeze([
                        { schemeIdUri: representationProperty.schemeIdUri, value: representationProperty.value },
                        adaptationProperty
                    ]);
                    const singleRepresentationAdaptation = {
                        [propertyName]: adaptationProperties,
                        Representation: [{ [propertyName]: representationProperties }]
                    };
                    const multipleRepresentationAdaptation = {
                        [propertyName]: adaptationProperties,
                        Representation: [
                            { [propertyName]: [representationProperty] },
                            { [propertyName]: [representationProperty] }
                        ]
                    };
                    const expectedValues = [
                        [representationProperty.schemeIdUri, representationProperty.value],
                        [adaptationProperty.schemeIdUri, adaptationProperty.value]
                    ];

                    const singleRepresentationResult = dashManifestModel[getterName](singleRepresentationAdaptation);
                    const multipleRepresentationResult =
                        dashManifestModel[getterName](multipleRepresentationAdaptation);

                    expect(singleRepresentationResult.every(property => property instanceof DescriptorType)).toBe(true);
                    expect(singleRepresentationResult.map(property => [property.schemeIdUri, property.value]))
                        .toEqual(expectedValues);
                    expect(multipleRepresentationResult.map(property => [property.schemeIdUri, property.value]))
                        .toEqual(expectedValues);
                    expect(singleRepresentationAdaptation.Representation[0][propertyName])
                        .toBe(representationProperties);
                });
            });
        });

        [
            { methodName: 'getAdaptationForId' },
            { methodName: 'getAdaptationForIndex' }
        ].forEach(({ methodName }) => {
            describe(methodName, () => {
                [
                    { title: 'the id, manifest and periodIndex are undefined', manifest: undefined },
                    { title: 'the id and periodIndex are undefined', manifest: { Period: [] } },
                    { title: 'the id is undefined and no Period exists', manifest: { Period: [] }, periodIndex: 2 },
                    {
                        title: 'the id is undefined and periodIndex is 0',
                        manifest: { Period: [{ AdaptationSet: [{ id: 0 }] }] },
                        periodIndex: 0
                    }
                ].forEach(({ title, manifest, periodIndex }) => {
                    it(`returns null when ${title}`, () => {
                        const adaptation = dashManifestModel[methodName](undefined, manifest, periodIndex);

                        expect(adaptation).toBeNull();
                    });
                });

                it('returns the AdaptationSet when the id is 0 and periodIndex is 0', () => {
                    const manifest = { Period: [{ AdaptationSet: [{ id: 0 }] }] };

                    const adaptation = dashManifestModel[methodName](0, manifest, 0);

                    expect(adaptation.id).toBe(0);
                });
            });
        });

        describe('getIndexForAdaptation', () => {
            it('returns -1 when the adaptation, manifest and periodIndex are undefined', () => {
                const index = dashManifestModel.getIndexForAdaptation(undefined, undefined, undefined);

                expect(index).toBe(-1);
            });

            [
                { title: 'the periodIndex is undefined', manifest: { Period: [] } },
                { title: 'the manifest and periodIndex are undefined', manifest: undefined }
            ].forEach(({ title, manifest }) => {
                it(`returns -1 when ${title}`, () => {
                    const adaptation = mpdHelper.composeAdaptation('video');

                    const index = dashManifestModel.getIndexForAdaptation(adaptation, manifest, undefined);

                    expect(index).toBe(-1);
                });
            });
        });

        describe('getAdaptationsForType', () => {
            it('returns an empty array when the manifest, periodIndex and type are undefined', () => {
                const adaptationsArray = dashManifestModel.getAdaptationsForType();

                expect(adaptationsArray).toEqual([]);
            });

            it('returns an empty array when the periodIndex and type are undefined', () => {
                const manifest = { Period: [] };

                const adaptationsArray = dashManifestModel.getAdaptationsForType(manifest, undefined, undefined);

                expect(adaptationsArray).toEqual([]);
            });

            it('throws when the type is undefined and the Period has AdaptationSets', () => {
                const manifest = { Period: [{ AdaptationSet: [{ id: 0 }] }] };

                expect(() => dashManifestModel.getAdaptationsForType(manifest, 0, undefined))
                    .toThrow('type is not defined');
            });
        });

        describe('getCodec', () => {
            const VIDEO_REPRESENTATION = { codecs: 'avc1.4D400D', width: 1080, height: 960 };

            [
                { title: 'the adaptation is undefined', adaptation: undefined },
                { title: 'adaptation.Representation is undefined', adaptation: {} },
                { title: 'adaptation.Representation.length is -1', adaptation: { Representation: { length: -1 } } },
                { title: 'the first Representation is missing', adaptation: { Representation: { length: 1 } } }
            ].forEach(({ title, adaptation }) => {
                it(`returns null when ${title}`, () => {
                    const codec = dashManifestModel.getCodec(adaptation);

                    expect(codec).toBeNull();
                });
            });

            it('uses the first Representation when the representation index is not an integer', () => {
                const adaptation = {
                    Representation: [
                        { mimeType: 'video/mp4', codecs: 'avc1.4D400D' },
                        { mimeType: 'video/mp4', codecs: 'avc1.4D401E' }
                    ]
                };

                const codec = dashManifestModel.getCodec(adaptation, true);

                expect(codec).toBe('video/mp4;codecs="avc1.4D400D"');
            });

            [
                {
                    title: 'adds the resolution when addResolutionInfo is true',
                    mimeType: 'video/mp4',
                    addResolutionInfo: true,
                    expected: 'video/mp4;codecs="avc1.4D400D";width="1080";height="960"'
                },
                {
                    title: 'omits the resolution when addResolutionInfo is false',
                    mimeType: 'video/mp4',
                    addResolutionInfo: false,
                    expected: 'video/mp4;codecs="avc1.4D400D"'
                },
                {
                    title: 'removes a profiles parameter from the mime type',
                    mimeType: 'video/mp4 profiles="cmfc,cfhd"',
                    addResolutionInfo: false,
                    expected: 'video/mp4;codecs="avc1.4D400D"'
                },
                {
                    title: 'removes an unterminated profiles parameter from the mime type',
                    mimeType: 'video/mp4 profiles="cmfc,cf',
                    addResolutionInfo: false,
                    expected: 'video/mp4;codecs="avc1.4D400D"'
                }
            ].forEach(({ title, mimeType, addResolutionInfo, expected }) => {
                it(title, () => {
                    const adaptation = { Representation: [{ ...VIDEO_REPRESENTATION, mimeType }] };

                    const codec = dashManifestModel.getCodec(adaptation, 0, addResolutionInfo);

                    expect(codec).toBe(expected);
                });
            });
        });

        describe('getMimeType', () => {
            [
                { title: 'the adaptation is undefined', adaptation: undefined },
                { title: 'adaptation.Representation is undefined', adaptation: {} },
                { title: 'adaptation.Representation.length is -1', adaptation: { Representation: { length: -1 } } }
            ].forEach(({ title, adaptation }) => {
                it(`returns null when ${title}`, () => {
                    const mimeType = dashManifestModel.getMimeType(adaptation);

                    expect(mimeType).toBeNull();
                });
            });
        });

        describe('getLabelsForAdaptation', () => {
            [
                { title: 'the adaptation is undefined', adaptation: undefined },
                { title: 'the adaptation has no Label', adaptation: {} },
                { title: 'Label is not an array', adaptation: { Label: true } },
                { title: 'Label is an empty array', adaptation: { Label: [] } }
            ].forEach(({ title, adaptation }) => {
                it(`returns an empty array when ${title}`, () => {
                    const labels = dashManifestModel.getLabelsForAdaptation(adaptation);

                    expect(labels).toEqual([]);
                });
            });

            it('returns the labels with language and text', () => {
                const adaptation = { Label: [{ lang: 'fre', __text: 'french' }, { lang: 'eng', __text: 'english' }] };

                const labels = dashManifestModel.getLabelsForAdaptation(adaptation);

                expect(labels).toHaveLength(2);
                expect(labels[0].lang).toBe('fre');
            });
        });

        describe('getContentProtectionByAdaptation', () => {
            [
                { title: 'the adaptation is undefined', adaptation: undefined },
                { title: 'ContentProtection is an empty array', adaptation: { ContentProtection: [] } }
            ].forEach(({ title, adaptation }) => {
                it(`returns an empty array when ${title}`, () => {
                    const contentProtection = dashManifestModel.getContentProtectionByAdaptation(adaptation);

                    expect(contentProtection).toEqual([]);
                });
            });
        });

        describe('getContentProtectionByManifest', () => {
            [
                { title: 'the manifest is undefined', manifest: undefined },
                { title: 'ContentProtection is an empty array', manifest: { ContentProtection: [] } }
            ].forEach(({ title, manifest }) => {
                it(`returns an empty array when ${title}`, () => {
                    const contentProtection = dashManifestModel.getContentProtectionByManifest(manifest);

                    expect(contentProtection).toEqual([]);
                });
            });

            it('returns the ContentProtection elements of the MPD, its Periods and their AdaptationSets', () => {
                const manifest = {
                    ContentProtection: [{ value: 'manifest_value', schemeIdUri: 'manifest_scheme' }],
                    Period: [{
                        ContentProtection: [
                            { value: 'period_value', schemeIdUri: 'period_scheme' },
                            { value: 'period_value_2', schemeIdUri: 'period_scheme_2' }
                        ],
                        AdaptationSet: [{
                            ContentProtection: [
                                { value: 'as_value', schemeIdUri: 'as_scheme' },
                                { value: 'as_value_2', schemeIdUri: 'as_scheme_2' }
                            ]
                        }]
                    }]
                };

                const contentProtection = dashManifestModel.getContentProtectionByManifest(manifest);

                expect(contentProtection).toHaveLength(5);
            });
        });

        describe('getContentProtectionByPeriod', () => {
            [
                { title: 'the period is undefined', period: undefined },
                { title: 'ContentProtection is an empty array', period: { ContentProtection: [] } },
                {
                    title: 'ContentProtection of the Period and its AdaptationSets is an empty array',
                    period: { ContentProtection: [], AdaptationSet: [{ ContentProtection: [] }] }
                }
            ].forEach(({ title, period }) => {
                it(`returns an empty array when ${title}`, () => {
                    const contentProtection = dashManifestModel.getContentProtectionByPeriod(period);

                    expect(contentProtection).toEqual([]);
                });
            });

            it('returns the ContentProtection elements of the Period and its AdaptationSets', () => {
                const period = {
                    ContentProtection: [{ value: 'period_value', schemeIdUri: 'period_scheme' }],
                    AdaptationSet: [{
                        ContentProtection: [
                            { value: 'as_value', schemeIdUri: 'as_scheme' },
                            { value: 'as_value_2', schemeIdUri: 'as_scheme_2' }
                        ]
                    }]
                };

                const contentProtection = dashManifestModel.getContentProtectionByPeriod(period);

                expect(contentProtection).toHaveLength(3);
            });
        });

        describe('isPeriodEncrypted', () => {
            [
                {
                    title: 'true when ContentProtection is defined',
                    period: {
                        ContentProtection: [{ value: 'period_value', schemeIdUri: 'period_scheme' }],
                        AdaptationSet: [{
                            ContentProtection: [
                                { value: 'as_value', schemeIdUri: 'as_scheme' },
                                { value: 'as_value_2', schemeIdUri: 'as_scheme_2' }
                            ]
                        }]
                    },
                    expected: true
                },
                {
                    title: 'false when ContentProtection is empty',
                    period: { ContentProtection: [], AdaptationSet: [{ ContentProtection: [] }] },
                    expected: false
                },
                {
                    title: 'false when ContentProtection is not defined',
                    period: { AdaptationSet: [{}] },
                    expected: false
                }
            ].forEach(({ title, period, expected }) => {
                it(`returns ${title}`, () => {
                    const isEncrypted = dashManifestModel.isPeriodEncrypted(period);

                    expect(isEncrypted).toBe(expected);
                });
            });
        });

        describe('getIsDynamic', () => {
            it('returns false when the manifest is undefined', () => {
                const isDynamic = dashManifestModel.getIsDynamic();

                expect(isDynamic).toBe(false);
            });
        });

        describe('getDuration', () => {
            [
                { title: 'MAX_SAFE_INTEGER without manifest', manifest: undefined, expected: Number.MAX_SAFE_INTEGER },
                { title: '@mediaPresentationDuration', manifest: { mediaPresentationDuration: 50 }, expected: 50 },
                { title: 'Infinity when dynamic', manifest: { type: DashConstants.DYNAMIC }, expected: Infinity }
            ].forEach(({ title, manifest, expected }) => {
                it(`returns ${title}`, () => {
                    const duration = dashManifestModel.getDuration(manifest);

                    expect(duration).toBe(expected);
                });
            });
        });

        describe('getRepresentationCount', () => {
            it('returns 0 when the adaptation is undefined', () => {
                const representationCount = dashManifestModel.getRepresentationCount();

                expect(representationCount).toBe(0);
            });
        });

        describe('getBandwidth', () => {
            it('returns NaN when the representation is undefined', () => {
                const bandwidth = dashManifestModel.getBandwidth();

                expect(bandwidth).toBeNaN();
            });

            it('returns @bandwidth when the representation is defined', () => {
                const bandwidth = dashManifestModel.getBandwidth({ bandwidth: 9600 });

                expect(bandwidth).toBe(9600);
            });
        });

        describe('getBitrateListForAdaptation', () => {
            it('returns an empty array when the adaptation is undefined', () => {
                const bitrateList = dashManifestModel.getBitrateListForAdaptation();

                expect(bitrateList).toEqual([]);
            });

            it('returns one entry with defaults per Representation when the adaptation is defined', () => {
                const realAdaptation = { Representation: [{}] };

                const bitrateList = dashManifestModel.getBitrateListForAdaptation(realAdaptation);

                expect(bitrateList).toEqual([{ bandwidth: undefined, width: 0, height: 0, scanType: null, id: null }]);
            });
        });

        describe('getRepresentationFor', () => {
            it('returns null when the index and adaptation are undefined', () => {
                const representation = dashManifestModel.getRepresentationFor();

                expect(representation).toBeNull();
            });

            it('returns null when the index and adaptation.Representation are undefined', () => {
                const representation = dashManifestModel.getRepresentationFor(undefined, {});

                expect(representation).toBeNull();
            });

            it('returns null when the index is undefined', () => {
                const adaptation = mpdHelper.composeAdaptation('video');

                const representation = dashManifestModel.getRepresentationFor(undefined, adaptation);

                expect(representation).toBeNull();
            });

            it('returns the Representation at the index', () => {
                const adaptation = mpdHelper.composeAdaptation('video');

                const representation = dashManifestModel.getRepresentationFor(0, adaptation);

                expect(representation).toBe(adaptation.Representation[0]);
            });
        });

        describe('getLocation', () => {
            [
                { title: 'the manifest is undefined', manifest: undefined },
                { title: 'the manifest has no Location', manifest: {} }
            ].forEach(({ title, manifest }) => {
                it(`returns an empty array when ${title}`, () => {
                    const location = dashManifestModel.getLocation(manifest);

                    expect(location).toEqual([]);
                });
            });

            it('returns the Location urls', () => {
                const location = dashManifestModel.getLocation({ Location: ['location_1'] });

                expect(location[0].url).toBe('location_1');
            });
        });

        describe('getPatchLocation', () => {
            [
                { title: 'the manifest is undefined', manifest: undefined },
                { title: 'the manifest has no PatchLocation', manifest: {} }
            ].forEach(({ title, manifest }) => {
                it(`returns an empty array when ${title}`, () => {
                    const location = dashManifestModel.getPatchLocation(manifest);

                    expect(location).toEqual([]);
                });
            });

            it('returns the url and the ttl in milliseconds of a PatchLocation element', () => {
                const patchLocation = { __text: 'http://example.com', ttl: 60 };
                const manifest = { [DashConstants.PATCH_LOCATION]: [patchLocation] };

                const location = dashManifestModel.getPatchLocation(manifest);

                expect(location[0].url).toBe(patchLocation.__text);
                expect(location[0].ttl).toBe(patchLocation.ttl * 1000);
            });
        });

        describe('getUTCTimingSources', () => {
            it('returns an empty array when the manifest is undefined', () => {
                const utcSourceArray = dashManifestModel.getUTCTimingSources();

                expect(utcSourceArray).toEqual([]);
            });
        });

        describe('getEventStreamForRepresentation', () => {
            it('returns an empty array when the manifest and representation are undefined', () => {
                const eventStreams = dashManifestModel.getEventStreamForRepresentation();

                expect(eventStreams).toEqual([]);
            });

            it('returns an empty array when the Representation has an empty InbandEventStream list', () => {
                const manifest = {
                    Period: [
                        { id: '153199', AdaptationSet: [{ Representation: [{ InbandEventStream: [] }] }] },
                        { id: '153202', AdaptationSet: [{ Representation: [{ InbandEventStream: [] }] }] }
                    ],
                    type: 'static'
                };
                const representation = { adaptation: { index: 0, period: { index: 0 } }, index: 0 };

                const eventStreams = dashManifestModel.getEventStreamForRepresentation(manifest, representation);

                expect(eventStreams).toEqual([]);
            });
        });

        describe('getEventStreamForAdaptationSet', () => {
            it('returns an empty array when the manifest and adaptation are undefined', () => {
                const eventStreams = dashManifestModel.getEventStreamForAdaptationSet();

                expect(eventStreams).toEqual([]);
            });
        });

        describe('getEventsForPeriod', () => {
            it('returns an empty array when the period is undefined', () => {
                const events = dashManifestModel.getEventsForPeriod();

                expect(events).toEqual([]);
            });
        });

        describe('getMpd', () => {
            it('returns an Mpd with a null manifest when the manifest is undefined', () => {
                const mpd = dashManifestModel.getMpd();

                expect(mpd.manifest).toBeNull();
            });

            it('returns an Mpd holding the manifest when the manifest is defined', () => {
                const manifest = {};

                const mpd = dashManifestModel.getMpd(manifest);

                expect(mpd.manifest).toBe(manifest);
                expect(mpd.manifest.availabilityStartTime).toBeUndefined();
            });
        });

        describe('getRegularPeriods', () => {
            it('reports a manifest error when the duration of the last Period cannot be derived', () => {
                dashManifestModel.getRegularPeriods(createMpdWithoutDuration());

                expect(errorHandlerMock.errorValue)
                    .toBe('Must have @mediaPresentationDuration on MPD or an explicit @duration on the last period.');
            });

            it('returns an empty array when the mpd is undefined', () => {
                const periodsArray = dashManifestModel.getRegularPeriods();

                expect(periodsArray).toEqual([]);
            });

            it('returns only the first Period of a static mpd whose Periods have neither @start nor @duration', () => {
                const mpd = createMpdWithoutDuration();
                mpd.manifest.mediaPresentationDuration = 300.0;

                const periodsArray = dashManifestModel.getRegularPeriods(mpd);

                expect(periodsArray).toHaveLength(1);
                expect(periodsArray[0].start).toBe(0);
                expect(periodsArray[0].duration).toBe(300);
            });

            it('derives start and duration when all Periods but the last have @duration', () => {
                const mpd = {
                    manifest: {
                        Period: [
                            { id: '153199', duration: 100 },
                            { id: '153200', duration: 50 },
                            { id: '153201' }
                        ],
                        type: 'static',
                        mediaPresentationDuration: 320.0
                    },
                    maxSegmentDuration: 4.5,
                    mediaPresentationDuration: 320.0
                };

                const periodsArray = dashManifestModel.getRegularPeriods(mpd);

                expect(periodsArray.map(p => [p.start, p.duration])).toEqual([[0, 100], [100, 50], [150, 170]]);
            });

            it('derives start and duration when all Periods but the first have @start', () => {
                const mpd = {
                    manifest: {
                        Period: [
                            { id: '153199' },
                            { id: '153200', start: 80 },
                            { id: '153201', start: 120 }
                        ],
                        type: 'static',
                        mediaPresentationDuration: 300.0
                    },
                    maxSegmentDuration: 4.5,
                    mediaPresentationDuration: 300.0
                };

                const periodsArray = dashManifestModel.getRegularPeriods(mpd);

                expect(periodsArray.map(p => [p.start, p.duration])).toEqual([[0, 80], [80, 40], [120, 180]]);
            });
        });

        describe('getAdaptationsForPeriod', () => {
            it('returns an empty array when the period is undefined', () => {
                const adaptationArray = dashManifestModel.getAdaptationsForPeriod();

                expect(adaptationArray).toEqual([]);
            });

            it('returns one AdaptationSet per AdaptationSet element of the Period', () => {
                const period = voHelper.getDummyPeriod();

                const adaptationArray = dashManifestModel.getAdaptationsForPeriod(period);

                expect(adaptationArray).toHaveLength(1);
                expect(adaptationArray[0].index).toBe(0);
            });
        });

        describe('getId', () => {
            [
                { title: 'null when the manifest is undefined', manifest: undefined, expected: null },
                { title: 'null when the manifest has no id', manifest: {}, expected: null },
                { title: 'the id of the manifest', manifest: { [DashConstants.ID]: 'foobar' }, expected: 'foobar' }
            ].forEach(({ title, manifest, expected }) => {
                it(`returns ${title}`, () => {
                    const id = dashManifestModel.getId(manifest);

                    expect(id).toBe(expected);
                });
            });
        });

        describe('hasProfile', () => {
            const DVB_PROFILE = 'urn:dvb:dash:profile:dvb-dash:2014';

            [
                { title: 'false when the manifest is undefined', manifest: undefined, expected: false },
                {
                    title: 'true when the manifest lists the profile',
                    manifest: {
                        profiles: 'urn:dvb:dash:profile:dvb-dash:2014,urn:dvb:dash:profile:dvb-dash:isoff-ext-live:2014'
                    },
                    expected: true
                },
                {
                    title: 'false when the manifest does not list the profile',
                    manifest: {
                        profiles: 'urn:mpeg:dash:profile:isoff-on-demand:2011, http://dashif.org/guildelines/dash264'
                    },
                    expected: false
                }
            ].forEach(({ title, manifest, expected }) => {
                it(`returns ${title}`, () => {
                    const has = dashManifestModel.hasProfile(manifest, DVB_PROFILE);

                    expect(has).toBe(expected);
                });
            });
        });

        describe('getPublishTime', () => {
            it('returns null when the manifest is undefined', () => {
                const publishTime = dashManifestModel.getPublishTime();

                expect(publishTime).toBeNull();
            });

            it('returns a valid Date when @publishTime is a valid date', () => {
                const manifest = { [DashConstants.PUBLISH_TIME]: '2020-11-11T05:13:19.514676331Z' };

                const publishTime = dashManifestModel.getPublishTime(manifest);

                expect(publishTime).toBeInstanceOf(Date);
                expect(publishTime.getTime()).not.toBeNaN();
            });

            it('returns an invalid Date when @publishTime is not a valid date', () => {
                const manifest = { [DashConstants.PUBLISH_TIME]: '<invalid-date-time>' };

                const publishTime = dashManifestModel.getPublishTime(manifest);

                expect(publishTime).toBeInstanceOf(Date);
                expect(publishTime.getTime()).toBeNaN();
            });
        });

        describe('getManifestUpdatePeriod', () => {
            [
                { title: 'the manifest is undefined', manifest: undefined },
                { title: 'the manifest has no @minimumUpdatePeriod', manifest: {} }
            ].forEach(({ title, manifest }) => {
                it(`returns NaN when ${title}`, () => {
                    const updatePeriod = dashManifestModel.getManifestUpdatePeriod(manifest);

                    expect(updatePeriod).toBeNaN();
                });
            });

            it('subtracts the latency of the last update from @minimumUpdatePeriod', () => {
                const manifest = { minimumUpdatePeriod: 30 };

                const updatePeriod = dashManifestModel.getManifestUpdatePeriod(manifest, 0.5);

                expect(updatePeriod).toBe(29.5);
            });

            it('returns @minimumUpdatePeriod when the latency of the last update is not defined', () => {
                const manifest = { minimumUpdatePeriod: 30 };

                const updatePeriod = dashManifestModel.getManifestUpdatePeriod(manifest);

                expect(updatePeriod).toBe(30);
            });
        });

        describe('getBaseURLsFromElement', () => {
            it('returns an empty array when the node has neither BaseURLs nor a baseUri', () => {
                const baseUrls = dashManifestModel.getBaseURLsFromElement({});

                expect(baseUrls).toEqual([]);
            });

            it('returns the baseUri as BaseURL when the node has no BaseURLs', () => {
                const node = { baseUri: TEST_URL };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls).toHaveLength(1);
                expect(baseUrls[0]).toBeInstanceOf(BaseURL);
                expect(baseUrls[0].url).toBe(TEST_URL);
            });

            it('uses the url as serviceLocation when no serviceLocation is specified', () => {
                const node = { BaseURL: [{ __text: TEST_URL }] };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls).toHaveLength(1);
                expect(baseUrls[0]).toBeInstanceOf(BaseURL);
                expect(baseUrls[0].url).toBe(TEST_URL);
                expect(baseUrls[0].serviceLocation).toBe(TEST_URL);
            });

            it('returns only the first BaseURL when multiple relative BaseURLs are specified', () => {
                const node = { BaseURL: [{ __text: RELATIVE_TEST_URL + '0' }, { __text: RELATIVE_TEST_URL + '1' }] };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls).toHaveLength(1);
                expect(baseUrls[0]).toBeInstanceOf(BaseURL);
                expect(baseUrls[0].url).toBe(RELATIVE_TEST_URL + '0');
            });

            it('returns all BaseURLs when multiple absolute BaseURLs are specified', () => {
                const node = { BaseURL: [{ __text: TEST_URL + '0' }, { __text: TEST_URL + '1' }] };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls).toHaveLength(2);
                expect(baseUrls.every(baseUrl => baseUrl instanceof BaseURL)).toBe(true);
                expect(baseUrls.map(baseUrl => baseUrl.url)).toEqual([TEST_URL + '0', TEST_URL + '1']);
            });

            it('uses the serviceLocation when it is specified', () => {
                const node = { BaseURL: [{ __text: TEST_URL, serviceLocation: SERVICE_LOCATION }] };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls).toHaveLength(1);
                expect(baseUrls[0]).toBeInstanceOf(BaseURL);
                expect(baseUrls[0].url).toBe(TEST_URL);
                expect(baseUrls[0].serviceLocation).toBe(SERVICE_LOCATION);
            });

            it('uses the default DVB priority and weight when they are not specified', () => {
                const node = { BaseURL: [{ __text: TEST_URL }] };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls).toHaveLength(1);
                expect(baseUrls[0].dvbPriority).toBe(BaseURL.DEFAULT_DVB_PRIORITY);
                expect(baseUrls[0].dvbWeight).toBe(BaseURL.DEFAULT_DVB_WEIGHT);
            });

            it('uses the DVB priority and weight when they are specified', () => {
                const node = { BaseURL: [{ __text: TEST_URL, 'dvb:priority': 3, 'dvb:weight': 2 }] };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls).toHaveLength(1);
                expect(baseUrls[0].dvbPriority).toBe(3);
                expect(baseUrls[0].dvbWeight).toBe(2);
            });

            [
                { title: 'a directory', baseUri: TEST_URL },
                { title: 'the mpd', baseUri: TEST_URL + 'example.mpd' }
            ].forEach(({ title, baseUri }) => {
                it(`resolves a relative BaseURL against the baseUri when the baseUri is ${title}`, () => {
                    const node = { baseUri, BaseURL: [{ __text: RELATIVE_TEST_URL }] };

                    const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                    expect(baseUrls).toHaveLength(1);
                    expect(baseUrls[0].url).toBe(TEST_URL + RELATIVE_TEST_URL);
                });
            });

            it('ignores the baseUri when the BaseURL is absolute', () => {
                const node = { baseUri: TEST_URL, BaseURL: [{ __text: TEST_URL }] };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls).toHaveLength(1);
                expect(baseUrls[0].url).toBe(TEST_URL);
            });

            it('returns the baseUri as url when the node has a baseUri but no other urls', () => {
                const node = { baseUri: TEST_URL };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls).toHaveLength(1);
                expect(baseUrls[0].url).toBe(TEST_URL);
            });
        });

        describe('getProducerReferenceTimesForAdaptation', () => {
            function createPrt(id, presentationTime) {
                return {
                    [DashConstants.ID]: id,
                    [DashConstants.WALL_CLOCK_TIME]: `1970-01-01T00:00:0${id}Z`,
                    [DashConstants.PRESENTATION_TIME]: presentationTime
                };
            }

            function toTuples(prts) {
                return prts.map(prt => [
                    prt[DashConstants.ID],
                    prt[DashConstants.WALL_CLOCK_TIME],
                    prt[DashConstants.PRESENTATION_TIME]
                ]);
            }

            it('returns an empty array when the node has no ProducerReferenceTimes', () => {
                const prts = dashManifestModel.getProducerReferenceTimesForAdaptation({});

                expect(prts).toEqual([]);
            });

            it('returns an empty array when the only ProducerReferenceTime lacks a mandatory attribute', () => {
                const node = {
                    [DashConstants.PRODUCER_REFERENCE_TIME]: [{
                        [DashConstants.ID]: 4,
                        [DashConstants.WALL_CLOCK_TIME]: '1970-01-01T00:00:00Z'
                        // missing presentationTime
                    }]
                };

                const prts = dashManifestModel.getProducerReferenceTimesForAdaptation(node);

                expect(prts).toEqual([]);
            });

            it('returns the ProducerReferenceTimes with their mandatory attributes', () => {
                const node = { [DashConstants.PRODUCER_REFERENCE_TIME]: [createPrt(4, 0), createPrt(5, 1)] };

                const prts = dashManifestModel.getProducerReferenceTimesForAdaptation(node);

                expect(toTuples(prts)).toEqual([
                    [4, '1970-01-01T00:00:04Z', 0],
                    [5, '1970-01-01T00:00:05Z', 1]
                ]);
            });

            it('uses encoder as the default type', () => {
                const node = { [DashConstants.PRODUCER_REFERENCE_TIME]: [createPrt(4, 0)] };

                const prts = dashManifestModel.getProducerReferenceTimesForAdaptation(node);

                expect(prts).toHaveLength(1);
                expect(prts[0].type).toBe('encoder');
            });

            it('returns the ProducerReferenceTimes of the Representations', () => {
                const node = {
                    [DashConstants.REPRESENTATION]: [
                        { [DashConstants.PRODUCER_REFERENCE_TIME]: [createPrt(1, 0)] },
                        { [DashConstants.PRODUCER_REFERENCE_TIME]: [createPrt(2, 1)] }
                    ]
                };

                const prts = dashManifestModel.getProducerReferenceTimesForAdaptation(node);

                expect(toTuples(prts)).toEqual([
                    [1, '1970-01-01T00:00:01Z', 0],
                    [2, '1970-01-01T00:00:02Z', 1]
                ]);
            });

            it('returns the ProducerReferenceTimes of the AdaptationSet and its Representations', () => {
                const node = {
                    [DashConstants.PRODUCER_REFERENCE_TIME]: [createPrt(1, 1)],
                    [DashConstants.REPRESENTATION]: [{ [DashConstants.PRODUCER_REFERENCE_TIME]: [createPrt(2, 2)] }]
                };

                const prts = dashManifestModel.getProducerReferenceTimesForAdaptation(node);

                expect(toTuples(prts)).toEqual([
                    [1, '1970-01-01T00:00:01Z', 1],
                    [2, '1970-01-01T00:00:02Z', 2]
                ]);
            });
        });

        describe('getSelectionPriority', () => {
            [
                { title: '1 when the adaptation is undefined', adaptation: undefined, expected: 1 },
                { title: '1 when the adaptation has no @selectionPriority', adaptation: {}, expected: 1 },
                { title: '1 when @selectionPriority is NaN', adaptation: { selectionPriority: 'xy' }, expected: 1 },
                { title: '@selectionPriority as a number', adaptation: { selectionPriority: '5' }, expected: 5 }
            ].forEach(({ title, adaptation, expected }) => {
                it(`returns ${title}`, () => {
                    const priority = dashManifestModel.getSelectionPriority(adaptation);

                    expect(priority).toBe(expected);
                });
            });
        });

        describe('getContentSteering', () => {
            [
                { title: 'no manifest is given', manifest: undefined },
                { title: 'the manifest has no ContentSteering element', manifest: {} }
            ].forEach(({ title, manifest }) => {
                it(`returns undefined when ${title}`, () => {
                    const contentSteering = dashManifestModel.getContentSteering(manifest);

                    expect(contentSteering).toBeUndefined();
                });
            });

            it('returns the ContentSteering data of the manifest', () => {
                const manifest = {
                    ContentSteering: [{
                        defaultServiceLocation: 'beta',
                        queryBeforeStart: 'true',
                        clientRequirement: 'false',
                        proxyServerURL: 'http://someUrl',
                        __text: 'http://localhost:3333/content-steering'
                    }]
                };

                const data = dashManifestModel.getContentSteering(manifest);

                expect(data.defaultServiceLocation).toBe('beta');
                expect(data.queryBeforeStart).toBe(true);
                expect(data.clientRequirement).toBe(false);
                expect(data.serverUrl).toBe('http://localhost:3333/content-steering');
            });

            it('returns the first ContentSteering element when the manifest has several', () => {
                const manifest = {
                    ContentSteering: [
                        {
                            defaultServiceLocation: 'beta',
                            queryBeforeStart: 'true',
                            clientRequirement: 'false',
                            __text: 'http://localhost:3333/content-steering'
                        },
                        {
                            defaultServiceLocation: 'alpha',
                            queryBeforeStart: 'false',
                            clientRequirement: 'true',
                            __text: 'http://localhost:3333/content-steering/2'
                        }
                    ]
                };

                const data = dashManifestModel.getContentSteering(manifest);

                expect(data.defaultServiceLocation).toBe('beta');
                expect(data.queryBeforeStart).toBe(true);
                expect(data.clientRequirement).toBe(false);
                expect(data.serverUrl).toBe('http://localhost:3333/content-steering');
            });
        });

        describe('getServiceDescriptions with ClientDataReporting', () => {
            function createManifest(cmcdParameters, serviceLocations = 'cdn-a cdn-b', adaptationSets = 'test1 test2') {
                return {
                    ServiceDescription: [{
                        ClientDataReporting: { CMCDParameters: cmcdParameters, serviceLocations, adaptationSets }
                    }]
                };
            }

            function expectServiceLocationsAndAdaptationSets(clientDataReporting) {
                expect(clientDataReporting.serviceLocations).toBe('cdn-a cdn-b');
                expect(clientDataReporting.serviceLocationsArray).toEqual(['cdn-a', 'cdn-b']);
                expect(clientDataReporting.adaptationSets).toBe('test1 test2');
                expect(clientDataReporting.adaptationSetsArray).toEqual(['test1', 'test2']);
            }

            it('returns the ClientDataReporting with default CMCD parameters', () => {
                const manifest = createManifest({ schemeIdUri: 'urn:mpeg:dash:cta-5004:2023' });

                const clientDataReporting = dashManifestModel.getServiceDescriptions(manifest)[0].clientDataReporting;

                expect(clientDataReporting.cmcdParameters.mode).toBe('query');
                expect(clientDataReporting.cmcdParameters.includeInRequests).toEqual(['segment']);
                expectServiceLocationsAndAdaptationSets(clientDataReporting);
            });

            [
                { title: 'missing', cmcdParameters: {} },
                { title: 'not supported', cmcdParameters: { schemeIdUri: 'urn:mpeg:daaash:ctaa-5003:2003' } }
            ].forEach(({ title, cmcdParameters }) => {
                it(`returns no CMCD parameters when the schemeIdUri is ${title}`, () => {
                    const manifest = createManifest(cmcdParameters);

                    const clientDataReporting =
                        dashManifestModel.getServiceDescriptions(manifest)[0].clientDataReporting;

                    expect(clientDataReporting.cmcdParameters).toBeNull();
                    expectServiceLocationsAndAdaptationSets(clientDataReporting);
                });
            });

            [
                { title: 'the CMCD parameters', version: 1 },
                { title: 'the ClientDataReporting and the CMCD parameters', version: undefined }
            ].forEach(({ title, version }) => {
                it(`returns ${title} of the manifest`, () => {
                    const manifest = createManifest({
                        contentID: 1,
                        includeInRequests: '*',
                        keys: 'br sid cid',
                        mode: 'query',
                        sessionID: 2,
                        version,
                        schemeIdUri: 'urn:mpeg:dash:cta-5004:2023'
                    });

                    const clientDataReporting =
                        dashManifestModel.getServiceDescriptions(manifest)[0].clientDataReporting;

                    const cmcdParameters = clientDataReporting.cmcdParameters;
                    expect(clientDataReporting.serviceLocations).toBe('cdn-a cdn-b');
                    expect(clientDataReporting.adaptationSets).toBe('test1 test2');
                    expect(cmcdParameters.contentID).toBe(1);
                    expect(cmcdParameters.includeInRequests).toEqual(['*']);
                    expect([...cmcdParameters.keys].sort()).toEqual(['br', 'cid', 'sid']);
                    expect(cmcdParameters.mode).toBe('query');
                    expect(cmcdParameters.sessionID).toBe(2);
                });
            });
        });

        describe('getFramerate', () => {
            [
                { title: 'null when no Representation is given', representation: undefined, expected: null },
                { title: 'null when @frameRate is not defined', representation: {}, expected: null },
                { title: 'a single integer', representation: { frameRate: '24' }, expected: 24 },
                { title: 'the quotient of two integers', representation: { frameRate: '48/2' }, expected: 24 }
            ].forEach(({ title, representation, expected }) => {
                it(`returns ${title}`, () => {
                    const framerate = dashManifestModel.getFramerate(representation);

                    expect(framerate).toBe(expected);
                });
            });
        });

        describe('getSegmentSequencePropertiesForAdaptationSet', () => {
            const SSP = { cadence: 5, sapType: 3, event: false, alignment: 'someAlignment' };

            function expectSsp(ssp) {
                expect(ssp.cadence).toBe(5);
                expect(ssp.sapType).toBe(3);
                expect(ssp.event).toBe(false);
                expect(ssp.alignment).toBe('someAlignment');
            }

            it('returns an empty array when no adaptation is given', () => {
                const ssps = dashManifestModel.getSegmentSequencePropertiesForAdaptationSet();

                expect(ssps).toEqual([]);
            });

            [
                { title: 'the AdaptationSet', adaptationSet: { SegmentSequenceProperties: [SSP] }, count: 1 },
                {
                    title: 'the Representations',
                    adaptationSet: { Representation: [{ SegmentSequenceProperties: [SSP] }] },
                    count: 1
                },
                {
                    title: 'the AdaptationSet and the Representations',
                    adaptationSet: {
                        SegmentSequenceProperties: [SSP],
                        Representation: [{ SegmentSequenceProperties: [SSP] }]
                    },
                    count: 2
                }
            ].forEach(({ title, adaptationSet, count }) => {
                it(`returns the SegmentSequenceProperties of ${title}`, () => {
                    const ssps = dashManifestModel.getSegmentSequencePropertiesForAdaptationSet(adaptationSet);

                    expect(ssps).toHaveLength(count);
                    expectSsp(ssps[0]);
                });
            });
        });
    });
});
