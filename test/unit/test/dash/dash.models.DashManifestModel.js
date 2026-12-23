import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import DashManifestModel from '../../../../src/dash/models/DashManifestModel.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import BaseURL from '../../../../src/dash/vo/BaseURL.js';
import DescriptorType from '../../../../src/dash/vo/DescriptorType.js';
import Representation from '../../../../src/dash/vo/Representation.js';
import Errors from '../../../../src/core/errors/Errors.js';
import MpdHelper from '../../helpers/MPDHelper.js';
import VoHelper from '../../helpers/VOHelper.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';

const TEST_URL = 'http://www.example.com/';
const RELATIVE_TEST_URL = 'test/';
const SERVICE_LOCATION = 'testServiceLocation';
const THUMBNAIL_PROPERTY = { schemeIdUri: 'http://dashif.org/thumbnail_tile', value: '10x1' };
const THUMBNAIL_REPRESENTATION = { EssentialProperty: [THUMBNAIL_PROPERTY], mimeType: 'image/jpeg' };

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

            [
                {
                    title: 'true for image when the first Representation has the thumbnail EssentialProperty',
                    adaptation: { Representation: [THUMBNAIL_REPRESENTATION] },
                    type: Constants.IMAGE,
                    expected: true
                },
                {
                    title: 'false for video when the first Representation has the thumbnail EssentialProperty',
                    adaptation: { mimeType: 'video/mp4', Representation: [THUMBNAIL_REPRESENTATION] },
                    type: Constants.VIDEO,
                    expected: false
                },
                {
                    title: 'true for muxed when there are several ContentComponents',
                    adaptation: { ContentComponent: [{ contentType: 'video' }, { contentType: 'audio' }] },
                    type: Constants.MUXED,
                    expected: true
                },
                {
                    title: 'false for video when there are several ContentComponents',
                    adaptation: { mimeType: 'video/mp4', ContentComponent: [{ contentType: 'video' }, {}] },
                    type: Constants.VIDEO,
                    expected: false
                },
                {
                    title: 'true when the only ContentComponent has the content type',
                    adaptation: { ContentComponent: [{ contentType: 'audio' }] },
                    type: Constants.AUDIO,
                    expected: true
                },
                {
                    title: 'false when the only ContentComponent has another content type and nothing else matches',
                    adaptation: { ContentComponent: [{ contentType: 'audio' }] },
                    type: Constants.VIDEO,
                    expected: false
                },
                {
                    title: 'true for text when the codecs of the first Representation are stpp',
                    adaptation: { mimeType: 'application/mp4', Representation: [{ codecs: 'stpp' }] },
                    type: Constants.TEXT,
                    expected: true
                },
                {
                    title: 'true when the mimeType of the AdaptationSet matches',
                    adaptation: { mimeType: 'audio/mp4', Representation: [{ mimeType: 'video/mp4' }] },
                    type: Constants.AUDIO,
                    expected: true
                },
                {
                    title: 'false when the mimeType of the AdaptationSet does not match, ignoring the Representations',
                    adaptation: { mimeType: 'audio/mp4', Representation: [{ mimeType: 'video/mp4' }] },
                    type: Constants.VIDEO,
                    expected: false
                },
                {
                    title: 'true when the first Representation with a mimeType matches',
                    adaptation: { Representation: [{ codecs: 'mp4a.40.2' }, { mimeType: 'audio/mp4' }] },
                    type: Constants.AUDIO,
                    expected: true
                },
                {
                    title: 'false when the first Representation with a mimeType does not match',
                    adaptation: { Representation: [{ mimeType: 'audio/mp4' }, { mimeType: 'video/mp4' }] },
                    type: Constants.VIDEO,
                    expected: false
                },
                {
                    title: 'false when no Representation has a mimeType',
                    adaptation: { Representation: [{}] },
                    type: Constants.VIDEO,
                    expected: false
                },
                {
                    title: 'false when the Representation list is empty',
                    adaptation: { Representation: [] },
                    type: Constants.VIDEO,
                    expected: false
                },
                { title: 'false for an empty AdaptationSet', adaptation: {}, type: Constants.VIDEO, expected: false }
            ].forEach(({ title, adaptation, type, expected }) => {
                it(`returns ${title}`, () => {
                    const isType = dashManifestModel.getIsTypeOf(adaptation, type);

                    expect(isType).toBe(expected);
                });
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

            it('returns @lang of the adaptation', () => {
                const language = dashManifestModel.getLanguageForAdaptation({ lang: 'de' });

                expect(language).toBe('de');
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

            [
                'getCombinedEssentialPropertiesForAdaptationSet',
                'getCombinedSupplementalPropertiesForAdaptationSet'
            ].forEach((getterName) => {
                it(`${getterName} returns an empty array when the adaptation is undefined`, () => {
                    const properties = dashManifestModel[getterName]();

                    expect(properties).toEqual([]);
                });
            });

            it('returns the AdaptationSet properties when the AdaptationSet has no Representations', () => {
                const adaptation = { SupplementalProperty: [{ schemeIdUri: 'urn:a', value: '1' }] };

                const properties = dashManifestModel.getCombinedSupplementalPropertiesForAdaptationSet(adaptation);

                expect(properties.map(p => [p.schemeIdUri, p.value])).toEqual([['urn:a', '1']]);
            });

            [
                {
                    title: 'the first Representation has none',
                    representations: [{}, { EssentialProperty: [{ schemeIdUri: 'urn:a', value: '1' }] }]
                },
                {
                    title: 'another Representation has none',
                    representations: [{ EssentialProperty: [{ schemeIdUri: 'urn:a', value: '1' }] }, {}]
                },
                {
                    title: 'another Representation has a different value',
                    representations: [
                        { EssentialProperty: [{ schemeIdUri: 'urn:a', value: '1' }] },
                        { EssentialProperty: [{ schemeIdUri: 'urn:a', value: '2' }] }
                    ]
                }
            ].forEach(({ title, representations }) => {
                it(`returns no Representation property when ${title}`, () => {
                    const adaptation = { Representation: representations };

                    const properties = dashManifestModel.getCombinedEssentialPropertiesForAdaptationSet(adaptation);

                    expect(properties).toEqual([]);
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

            it('returns the index of the AdaptationSet that equals the adaptation', () => {
                const manifest = { Period: [{ AdaptationSet: [{ id: 'a' }, { id: 'b', lang: 'en' }] }] };

                const index = dashManifestModel.getIndexForAdaptation({ id: 'b', lang: 'en' }, manifest, 0);

                expect(index).toBe(1);
            });

            it('returns -1 for a Period without AdaptationSet', () => {
                const manifest = { Period: [{ id: 'p0' }] };

                const index = dashManifestModel.getIndexForAdaptation({ id: 'a' }, manifest, 0);

                expect(index).toBe(-1);
            });

            it('returns -1 when no AdaptationSet equals the adaptation', () => {
                const manifest = { Period: [{ AdaptationSet: [{ id: 'a' }, { id: 'b' }] }] };

                const index = dashManifestModel.getIndexForAdaptation({ id: 'c' }, manifest, 0);

                expect(index).toBe(-1);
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

            it('returns an empty array for a Period without AdaptationSet, e.g. one announced for the future', () => {
                const manifest = { Period: [{ id: 'p0' }] };

                const adaptations = dashManifestModel.getAdaptationsForType(manifest, 0, Constants.VIDEO);

                expect(adaptations).toEqual([]);
            });

            it('returns the AdaptationSets of the type with their Representations sorted by bandwidth', () => {
                const audio = { mimeType: 'audio/mp4', Representation: [{ bandwidth: 3 }, { bandwidth: 1 }] };
                const video = { mimeType: 'video/mp4', Representation: [{ bandwidth: 2 }] };
                const manifest = { Period: [{ AdaptationSet: [audio, video] }] };

                const adaptations = dashManifestModel.getAdaptationsForType(manifest, 0, Constants.AUDIO);

                expect(adaptations).toEqual([audio]);
                expect(adaptations[0].Representation.map(r => r.bandwidth)).toEqual([1, 3]);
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

            [
                { title: 'the Representation at the index', index: 1, expected: 'video/mp4;codecs="avc1.4D401E"' },
                {
                    title: 'the first Representation for a negative index',
                    index: -1,
                    expected: 'video/mp4;codecs="avc1.4D400D"'
                },
                {
                    title: 'the first Representation for an index out of range',
                    index: 2,
                    expected: 'video/mp4;codecs="avc1.4D400D"'
                }
            ].forEach(({ title, index, expected }) => {
                it(`returns the codec of ${title}`, () => {
                    const adaptation = {
                        Representation: [
                            { mimeType: 'video/mp4', codecs: 'avc1.4D400D' },
                            { mimeType: 'video/mp4', codecs: 'avc1.4D401E' }
                        ]
                    };

                    const codec = dashManifestModel.getCodec(adaptation, index);

                    expect(codec).toBe(expected);
                });
            });

            it('omits the resolution when the Representation has no @width', () => {
                const adaptation = { Representation: [{ mimeType: 'video/mp4', codecs: 'avc1.4D400D' }] };

                const codec = dashManifestModel.getCodec(adaptation, 0, true);

                expect(codec).toBe('video/mp4;codecs="avc1.4D400D"');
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

            it('returns the mimeType of the first Representation', () => {
                const adaptation = { Representation: [{ mimeType: 'audio/mp4' }, { mimeType: 'video/mp4' }] };

                const mimeType = dashManifestModel.getMimeType(adaptation);

                expect(mimeType).toBe('audio/mp4');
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

            it('uses the Label itself as text when it has no __text', () => {
                const labels = dashManifestModel.getLabelsForAdaptation({ Label: ['plain'] });

                expect(labels).toEqual([{ lang: undefined, text: 'plain' }]);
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

            [
                { type: 'dynamic', expected: true },
                { type: 'static', expected: false }
            ].forEach(({ type, expected }) => {
                it(`returns ${expected} when @type is ${type}`, () => {
                    const isDynamic = dashManifestModel.getIsDynamic({ type });

                    expect(isDynamic).toBe(expected);
                });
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

            it('returns the number of Representations', () => {
                const representationCount = dashManifestModel.getRepresentationCount({ Representation: [{}, {}] });

                expect(representationCount).toBe(2);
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

            it('returns the bitrate info of the Representations sorted by bandwidth', () => {
                const realAdaptation = {
                    Representation: [
                        { bandwidth: 2000, width: 640, height: 360, scanType: 'progressive', id: 'b' },
                        { bandwidth: 1000, id: 'a' }
                    ]
                };

                const bitrateList = dashManifestModel.getBitrateListForAdaptation(realAdaptation);

                expect(bitrateList).toEqual([
                    { bandwidth: 1000, width: 0, height: 0, scanType: null, id: 'a' },
                    { bandwidth: 2000, width: 640, height: 360, scanType: 'progressive', id: 'b' }
                ]);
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

            it('returns the url and serviceLocation of a Location element', () => {
                const manifest = { Location: [{ __text: 'http://a.example.com/mpd', serviceLocation: 'cdn-a' }] };

                const location = dashManifestModel.getLocation(manifest);

                expect(location[0].url).toBe('http://a.example.com/mpd');
                expect(location[0].serviceLocation).toBe('cdn-a');
            });

            it('returns a null serviceLocation when the Location has none', () => {
                const location = dashManifestModel.getLocation({ Location: ['location_1'] });

                expect(location[0].serviceLocation).toBeNull();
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

            it('returns the serviceLocation of a PatchLocation element', () => {
                const manifest = { PatchLocation: [{ __text: 'http://example.com', serviceLocation: 'cdn-a' }] };

                const location = dashManifestModel.getPatchLocation(manifest);

                expect(location[0].serviceLocation).toBe('cdn-a');
            });

            it('returns a NaN ttl and a null serviceLocation when the PatchLocation is only a url', () => {
                const location = dashManifestModel.getPatchLocation({ PatchLocation: ['http://example.com'] });

                expect(location[0].url).toBe('http://example.com');
                expect(location[0].serviceLocation).toBeNull();
                expect(location[0].ttl).toBeNaN();
            });
        });

        describe('getUTCTimingSources', () => {
            it('returns an empty array when the manifest is undefined', () => {
                const utcSourceArray = dashManifestModel.getUTCTimingSources();

                expect(utcSourceArray).toEqual([]);
            });

            const UTC_TIMING = [
                { schemeIdUri: 'urn:mpeg:dash:utc:http-xsdate:2014', value: 123 },
                { value: 'http://time.example.com/no-scheme' },
                { schemeIdUri: 'urn:mpeg:dash:utc:direct:2014' },
                { schemeIdUri: 'urn:mpeg:dash:utc:http-iso:2014', value: 'http://time.example.com/iso' }
            ];

            [
                { title: 'a dynamic manifest', manifest: { type: 'dynamic', UTCTiming: UTC_TIMING } },
                {
                    title: 'a static manifest with @availabilityStartTime',
                    manifest: { type: 'static', availabilityStartTime: new Date(0), UTCTiming: UTC_TIMING }
                }
            ].forEach(({ title, manifest }) => {
                it(`returns the UTCTiming entries with schemeIdUri and value in order for ${title}`, () => {
                    const utcTimings = dashManifestModel.getUTCTimingSources(manifest);

                    expect(utcTimings.map(t => [t.schemeIdUri, t.value])).toEqual([
                        ['urn:mpeg:dash:utc:http-xsdate:2014', '123'],
                        ['urn:mpeg:dash:utc:http-iso:2014', 'http://time.example.com/iso']
                    ]);
                });
            });

            [
                {
                    title: 'the manifest is static without @availabilityStartTime',
                    manifest: { type: 'static', UTCTiming: UTC_TIMING }
                },
                { title: 'a dynamic manifest has no UTCTiming', manifest: { type: 'dynamic' } }
            ].forEach(({ title, manifest }) => {
                it(`returns an empty array when ${title}`, () => {
                    const utcTimings = dashManifestModel.getUTCTimingSources(manifest);

                    expect(utcTimings).toEqual([]);
                });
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

            function createManifest(inbandEventStreams) {
                const representation = { InbandEventStream: inbandEventStreams };

                return { Period: [{ AdaptationSet: [{ Representation: [representation] }] }] };
            }

            it('returns the InbandEventStreams of the Representation', () => {
                const manifest = createManifest([{ schemeIdUri: 'urn:a', value: '1', timescale: 90000 }]);
                const representation = { adaptation: { index: 0, period: { index: 0 } }, index: 0 };
                const period = { id: 'p' };

                const eventStreams =
                    dashManifestModel.getEventStreamForRepresentation(manifest, representation, period);

                expect(eventStreams).toHaveLength(1);
                expect(eventStreams[0].schemeIdUri).toBe('urn:a');
                expect(eventStreams[0].value).toBe('1');
                expect(eventStreams[0].timescale).toBe(90000);
                expect(eventStreams[0].representation).toBe(representation);
                expect(eventStreams[0].period).toBe(period);
            });

            [
                {
                    title: 'the Period index is not an integer',
                    representation: { adaptation: { index: 0, period: {} }, index: 0 }
                },
                {
                    title: 'the Period is missing',
                    representation: { adaptation: { index: 0, period: { index: 1 } }, index: 0 }
                },
                {
                    title: 'the AdaptationSet index is not an integer',
                    representation: { adaptation: { period: { index: 0 } }, index: 0 }
                },
                {
                    title: 'the AdaptationSet is missing',
                    representation: { adaptation: { index: 1, period: { index: 0 } }, index: 0 }
                },
                {
                    title: 'the Representation index is not an integer',
                    representation: { adaptation: { index: 0, period: { index: 0 } } }
                },
                {
                    title: 'the Representation is missing',
                    representation: { adaptation: { index: 0, period: { index: 0 } }, index: 1 }
                }
            ].forEach(({ title, representation }) => {
                it(`returns an empty array when ${title}`, () => {
                    const manifest = createManifest([{ schemeIdUri: 'urn:a' }]);

                    const eventStreams = dashManifestModel.getEventStreamForRepresentation(manifest, representation);

                    expect(eventStreams).toEqual([]);
                });
            });

            it('returns an empty array when the AdaptationSet has no Representations', () => {
                const manifest = { Period: [{ AdaptationSet: [{}] }] };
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

            function createManifest(inbandEventStreams) {
                return { Period: [{ AdaptationSet: [{ InbandEventStream: inbandEventStreams }] }] };
            }

            it('returns the InbandEventStreams of the AdaptationSet with their defaults', () => {
                const manifest = createManifest([
                    { schemeIdUri: 'urn:a', value: '1', timescale: 90000 },
                    { schemeIdUri: 'urn:b' }
                ]);
                const adaptation = { index: 0, period: { index: 0 } };
                const period = { id: 'p' };

                const eventStreams = dashManifestModel.getEventStreamForAdaptationSet(manifest, adaptation, period);

                expect(eventStreams.map(e => [e.schemeIdUri, e.value, e.timescale])).toEqual([
                    ['urn:a', '1', 90000],
                    ['urn:b', '', 1]
                ]);
                expect(eventStreams[0].representation).toBeNull();
                expect(eventStreams[0].period).toBe(period);
            });

            it('throws when an InbandEventStream has no schemeIdUri', () => {
                const manifest = createManifest([{ value: '1' }]);
                const adaptation = { index: 0, period: { index: 0 } };

                expect(() => dashManifestModel.getEventStreamForAdaptationSet(manifest, adaptation))
                    .toThrow('Invalid EventStream. SchemeIdUri has to be set');
            });

            [
                { title: 'the Period index is not an integer', adaptation: { index: 0, period: { index: '0' } } },
                { title: 'the Period is missing', adaptation: { index: 0, period: { index: 1 } } },
                { title: 'the AdaptationSet index is not an integer', adaptation: { period: { index: 0 } } },
                { title: 'the AdaptationSet is missing', adaptation: { index: 1, period: { index: 0 } } }
            ].forEach(({ title, adaptation }) => {
                it(`returns an empty array when ${title}`, () => {
                    const manifest = createManifest([{ schemeIdUri: 'urn:a' }]);

                    const eventStreams = dashManifestModel.getEventStreamForAdaptationSet(manifest, adaptation);

                    expect(eventStreams).toEqual([]);
                });
            });

            it('returns an empty array when the Period has no AdaptationSets', () => {
                const adaptation = { index: 0, period: { index: 0 } };

                const eventStreams = dashManifestModel.getEventStreamForAdaptationSet({ Period: [{}] }, adaptation);

                expect(eventStreams).toEqual([]);
            });
        });

        describe('getEventsForPeriod', () => {
            it('returns an empty array when the period is undefined', () => {
                const events = dashManifestModel.getEventsForPeriod();

                expect(events).toEqual([]);
            });

            function createPeriod(eventStreams, start = 10) {
                return { index: 0, start, mpd: { manifest: { Period: [{ EventStream: eventStreams }] } } };
            }

            it('returns the Events with the attributes of their EventStream', () => {
                const period = createPeriod([{
                    schemeIdUri: 'urn:ev',
                    value: 'v',
                    timescale: 10,
                    presentationTimeOffset: 50,
                    Event: [{ presentationTime: 100, duration: 20, id: '7', messageData: 'md' }]
                }]);

                const events = dashManifestModel.getEventsForPeriod(period);

                expect(events).toHaveLength(1);
                expect(events[0].presentationTime).toBe(100);
                expect(events[0].calculatedPresentationTime).toBe(100 / 10 + 10 - 50 / 10);
                expect(events[0].duration).toBe(2);
                expect(events[0].id).toBe(7);
                expect(events[0].messageData).toBe('md');
                expect(events[0].eventStream.schemeIdUri).toBe('urn:ev');
                expect(events[0].eventStream.value).toBe('v');
                expect(events[0].eventStream.timescale).toBe(10);
                expect(events[0].eventStream.presentationTimeOffset).toBe(50);
                expect(events[0].eventStream.period).toBe(period);
            });

            it('uses the defaults of an Event and its EventStream when attributes are missing', () => {
                const period = createPeriod([{ schemeIdUri: 'urn:ev', Event: [{}] }], 12);

                const events = dashManifestModel.getEventsForPeriod(period);

                expect(events[0].presentationTime).toBe(0);
                expect(events[0].calculatedPresentationTime).toBe(12);
                expect(events[0].duration).toBeNaN();
                expect(events[0].id).toBeNull();
                expect(events[0].eventStream.timescale).toBe(1);
                expect(events[0].eventStream.value).toBe('');
            });

            it('decodes the base64 Signal.Binary text as message data', () => {
                const decoded = new Uint8Array([1, 2]);
                const base64 = { decodeArray: vi.fn().mockReturnValue(decoded) };
                dashManifestModel.setConfig({ BASE64: base64 });
                const event = { Signal: { Binary: { __text: 'AQI=' } } };
                const period = createPeriod([{ schemeIdUri: 'urn:ev', Event: [event] }]);

                const events = dashManifestModel.getEventsForPeriod(period);

                expect(base64.decodeArray).toHaveBeenCalledWith('AQI=');
                expect(events[0].messageData).toBe(decoded);
            });

            [
                {
                    title: '@messageData',
                    event: { messageData: 'md', __cdata: 'cdata', __text: 'text' },
                    expected: 'md'
                },
                { title: 'the CDATA', event: { __cdata: 'cdata', __text: 'text' }, expected: 'cdata' },
                { title: 'the text', event: { __text: 'text' }, expected: 'text' },
                {
                    title: '@messageData when Signal has no Binary text',
                    event: { Signal: { Binary: {} }, messageData: 'm' },
                    expected: 'm'
                }
            ].forEach(({ title, event, expected }) => {
                it(`uses ${title} as message data`, () => {
                    const period = createPeriod([{ schemeIdUri: 'urn:ev', Event: [event] }]);

                    const events = dashManifestModel.getEventsForPeriod(period);

                    expect(events[0].messageData).toBe(expected);
                });
            });

            it('throws when an EventStream has no schemeIdUri', () => {
                const period = createPeriod([{ Event: [{}] }]);

                expect(() => dashManifestModel.getEventsForPeriod(period))
                    .toThrow('Invalid EventStream. SchemeIdUri has to be set');
            });

            [
                { title: 'the EventStream has no Events', period: createPeriod([{ schemeIdUri: 'urn:ev' }]) },
                { title: 'the Period has no EventStream', period: createPeriod(undefined) },
                { title: 'the period has no mpd', period: { index: 0 } },
                {
                    title: 'the period index is not an integer',
                    period: { ...createPeriod([{ schemeIdUri: 'urn:ev' }]), index: null }
                }
            ].forEach(({ title, period }) => {
                it(`returns an empty array when ${title}`, () => {
                    const events = dashManifestModel.getEventsForPeriod(period);

                    expect(events).toEqual([]);
                });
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

            it('copies the MPD attributes', () => {
                const availabilityStartTime = new Date(1000);
                const manifest = {
                    availabilityStartTime,
                    availabilityEndTime: new Date(5000),
                    minimumUpdatePeriod: 2,
                    mediaPresentationDuration: 60,
                    suggestedPresentationDelay: 3,
                    timeShiftBufferDepth: 30,
                    maxSegmentDuration: 4,
                    publishTime: '2020-01-01T00:00:00Z'
                };

                const mpd = dashManifestModel.getMpd(manifest);

                expect(mpd.availabilityStartTime.getTime()).toBe(1000);
                expect(mpd.availabilityStartTime).not.toBe(availabilityStartTime);
                expect(mpd.availabilityEndTime.getTime()).toBe(5000);
                expect(mpd.minimumUpdatePeriod).toBe(2);
                expect(mpd.mediaPresentationDuration).toBe(60);
                expect(mpd.suggestedPresentationDelay).toBe(3);
                expect(mpd.timeShiftBufferDepth).toBe(30);
                expect(mpd.maxSegmentDuration).toBe(4);
                expect(mpd.publishTime.getTime()).toBe(Date.UTC(2020, 0, 1));
            });

            it('uses the load time as availabilityStartTime when the MPD has none', () => {
                const mpd = dashManifestModel.getMpd({ loadedTime: new Date(2000) });

                expect(mpd.availabilityStartTime.getTime()).toBe(2000);
            });

            it('keeps the defaults when the MPD has no attributes', () => {
                const mpd = dashManifestModel.getMpd({});

                expect(mpd.availabilityStartTime).toBeNull();
                expect(mpd.availabilityEndTime).toBe(Infinity);
                expect(mpd.minimumUpdatePeriod).toBeNaN();
                expect(mpd.mediaPresentationDuration).toBeNaN();
                expect(mpd.suggestedPresentationDelay).toBe(0);
                expect(mpd.timeShiftBufferDepth).toBe(Infinity);
                expect(mpd.maxSegmentDuration).toBe(Infinity);
                expect(mpd.publishTime).toBeNull();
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

            function createMpd(periods, manifestProps = {}) {
                return { manifest: { type: 'static', ...manifestProps, Period: periods } };
            }

            it('reports the error with the manifest parse error code', () => {
                dashManifestModel.getRegularPeriods(createMpdWithoutDuration());

                expect(errorHandlerMock.errorCode).toBe(Errors.MANIFEST_ERROR_ID_PARSE_CODE);
            });

            it('links the Periods and sets index, mpd and encryption', () => {
                const mpd = createMpd(
                    [{ id: 'a', duration: 10, ContentProtection: [{ schemeIdUri: 'urn:drm' }] }, { id: 'b' }],
                    { mediaPresentationDuration: 25 }
                );

                const periods = dashManifestModel.getRegularPeriods(mpd);

                expect(periods.map(p => [p.id, p.index, p.start, p.duration, p.isEncrypted]))
                    .toEqual([['a', 0, 0, 10, true], ['b', 1, 10, 15, false]]);
                expect(periods[0].nextPeriodId).toBe('b');
                expect(periods[1].nextPeriodId).toBeNull();
                expect(periods[1].mpd).toBe(mpd);
            });

            it('rounds the derived start and duration to five decimals', () => {
                const mpd = createMpd([{ duration: 0.1 }, { duration: 0.2 }, {}], { mediaPresentationDuration: 1 });

                const periods = dashManifestModel.getRegularPeriods(mpd);

                expect(periods.map(p => [p.start, p.duration])).toEqual([[0, 0.1], [0.1, 0.2], [0.3, 0.7]]);
            });

            it('keeps the @duration of the last Period without reporting an error', () => {
                const mpd = createMpd([{ id: 'a', duration: 30 }]);

                const periods = dashManifestModel.getRegularPeriods(mpd);

                expect(periods[0].duration).toBe(30);
                expect(errorHandlerMock.errorValue).toBeUndefined();
            });

            it('skips a first Period without @start in a dynamic MPD and makes the last Period infinite', () => {
                const mpd = createMpd([{ id: 'p0' }, { id: 'p1', start: 10 }], { type: 'dynamic' });

                const periods = dashManifestModel.getRegularPeriods(mpd);

                expect(periods.map(p => [p.id, p.index, p.start, p.duration])).toEqual([['p1', 1, 10, Infinity]]);
                expect(errorHandlerMock.errorValue).toBeUndefined();
            });

            it('returns an empty array when no Period is regular', () => {
                const mpd = createMpd([{ id: 'p0' }], { type: 'dynamic' });

                const periods = dashManifestModel.getRegularPeriods(mpd);

                expect(periods).toEqual([]);
            });

            [
                { title: 'the @id as string', period: { id: 5 }, expected: '5' },
                { title: 'a default id when @id is missing', period: {}, expected: 'defaultId_0' },
                { title: 'a default id when @id is empty', period: { id: '' }, expected: 'defaultId_0' },
                { title: 'a default id when @id is __proto__', period: { id: '__proto__' }, expected: 'defaultId_0' }
            ].forEach(({ title, period, expected }) => {
                it(`uses ${title}`, () => {
                    const mpd = createMpd([period], { mediaPresentationDuration: 10 });

                    const periods = dashManifestModel.getRegularPeriods(mpd);

                    expect(periods[0].id).toBe(expected);
                });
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

            it('converts the AdaptationSets with id, index, period and type', () => {
                const period = {
                    index: 0,
                    mpd: {
                        manifest: {
                            Period: [{
                                AdaptationSet: [
                                    { id: 'm', ContentComponent: [{ contentType: 'video' }, { contentType: 'audio' }] },
                                    { id: 'a', mimeType: 'audio/mp4' },
                                    { mimeType: 'video/mp4' },
                                    { mimeType: 'text/vtt' },
                                    {
                                        Representation: [THUMBNAIL_REPRESENTATION]
                                    },
                                    { mimeType: 'application/octet-stream' }
                                ]
                            }]
                        }
                    }
                };

                const adaptations = dashManifestModel.getAdaptationsForPeriod(period);

                expect(adaptations.map(a => [a.id, a.index, a.type])).toEqual([
                    ['m', 0, Constants.MUXED],
                    ['a', 1, Constants.AUDIO],
                    [null, 2, Constants.VIDEO],
                    [null, 3, Constants.TEXT],
                    [null, 4, Constants.IMAGE],
                    [null, 5, null]
                ]);
                expect(adaptations.every(a => a.period === period)).toBe(true);
            });

            [
                { title: 'the period index is not an integer', period: { index: 'x' } },
                { title: 'the Period has no AdaptationSets', period: { index: 0, mpd: { manifest: { Period: [{}] } } } }
            ].forEach(({ title, period }) => {
                it(`returns an empty array when ${title}`, () => {
                    const adaptations = dashManifestModel.getAdaptationsForPeriod(period);

                    expect(adaptations).toEqual([]);
                });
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

            it('reads @availabilityTimeOffset and @availabilityTimeComplete', () => {
                const node = {
                    BaseURL: [
                        { __text: TEST_URL + '0', availabilityTimeOffset: 2, availabilityTimeComplete: 'false' },
                        { __text: TEST_URL + '1', availabilityTimeComplete: 'true' }
                    ]
                };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls.map(b => [b.availabilityTimeOffset, b.availabilityTimeComplete]))
                    .toEqual([[2, false], [0, true]]);
            });

            it('uses the url as serviceLocation when the serviceLocation is empty', () => {
                const node = { BaseURL: [{ __text: TEST_URL, serviceLocation: '' }] };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls[0].serviceLocation).toBe(TEST_URL);
            });

            it('keeps a relative BaseURL when the node has no baseUri', () => {
                const node = { BaseURL: [{ __text: RELATIVE_TEST_URL }] };

                const baseUrls = dashManifestModel.getBaseURLsFromElement(node);

                expect(baseUrls[0].url).toBe(RELATIVE_TEST_URL);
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

            it('skips Representations without ProducerReferenceTimes', () => {
                const node = {
                    [DashConstants.REPRESENTATION]: [{}, { [DashConstants.PRODUCER_REFERENCE_TIME]: [createPrt(2, 1)] }]
                };

                const prts = dashManifestModel.getProducerReferenceTimesForAdaptation(node);

                expect(toTuples(prts)).toEqual([[2, '1970-01-01T00:00:02Z', 1]]);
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

            [
                { title: '@id', missing: DashConstants.ID },
                { title: '@wallClockTime', missing: DashConstants.WALL_CLOCK_TIME }
            ].forEach(({ title, missing }) => {
                it(`skips a ProducerReferenceTime without ${title}`, () => {
                    const incomplete = createPrt(1, 0);
                    delete incomplete[missing];
                    const node = { [DashConstants.PRODUCER_REFERENCE_TIME]: [incomplete, createPrt(2, 5)] };

                    const prts = dashManifestModel.getProducerReferenceTimesForAdaptation(node);

                    expect(toTuples(prts)).toEqual([[2, '1970-01-01T00:00:02Z', 5]]);
                });
            });

            it('parses @id as integer and reads @inband and @type', () => {
                const node = {
                    [DashConstants.PRODUCER_REFERENCE_TIME]: [
                        { ...createPrt(1, 0), id: '12', inband: 'true', type: 'captured' },
                        { ...createPrt(2, 0), inband: 'false' }
                    ]
                };

                const prts = dashManifestModel.getProducerReferenceTimesForAdaptation(node);

                expect(prts.map(p => [p.id, p.inband, p.type]))
                    .toEqual([[12, true, 'captured'], [2, false, 'encoder']]);
            });

            it('appends the Representation entries to the ProducerReferenceTime list of the AdaptationSet', () => {
                const adaptationPrts = [createPrt(1, 1)];
                const node = {
                    [DashConstants.PRODUCER_REFERENCE_TIME]: adaptationPrts,
                    [DashConstants.REPRESENTATION]: [{ [DashConstants.PRODUCER_REFERENCE_TIME]: [createPrt(2, 2)] }]
                };

                const firstCall = dashManifestModel.getProducerReferenceTimesForAdaptation(node);
                const secondCall = dashManifestModel.getProducerReferenceTimesForAdaptation(node);

                expect(firstCall).toHaveLength(2);
                // Current behaviour, not the intended one (#5287): the Representation entries are pushed into the
                // ProducerReferenceTime array of the AdaptationSet, so each call adds them once more.
                expect(adaptationPrts).toHaveLength(3);
                expect(toTuples(secondCall).map(t => t[0])).toEqual([1, 2, 2]);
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

            it('returns 1 when @selectionPriority cannot be converted', () => {
                const priority = dashManifestModel.getSelectionPriority({ selectionPriority: Symbol('priority') });

                expect(priority).toBe(1);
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

            it('uses the defaults when the ContentSteering element has only a server url', () => {
                const data = dashManifestModel.getContentSteering({ ContentSteering: [{ __text: 'http://steering' }] });

                expect(data.serverUrl).toBe('http://steering');
                expect(data.defaultServiceLocation).toBeNull();
                expect(data.defaultServiceLocationArray).toEqual([]);
                expect(data.queryBeforeStart).toBe(false);
                expect(data.clientRequirement).toBe(true);
            });

            it('splits @defaultServiceLocation and reads the boolean attributes case-insensitively', () => {
                const manifest = {
                    ContentSteering: [{
                        __text: 'http://steering',
                        defaultServiceLocation: 'alpha beta',
                        queryBeforeStart: 'TRUE',
                        clientRequirement: 'FALSE'
                    }]
                };

                const data = dashManifestModel.getContentSteering(manifest);

                expect(data.defaultServiceLocationArray).toEqual(['alpha', 'beta']);
                expect(data.queryBeforeStart).toBe(true);
                expect(data.clientRequirement).toBe(false);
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

            it('accepts the CTA-5004-2025 schemeIdUri on the ClientDataReporting element', () => {
                const manifest = {
                    ServiceDescription: [{
                        ClientDataReporting: {
                            schemeIdUri: Constants.CTA_5004_2025_SCHEME,
                            CMCDParameters: { version: '2' }
                        }
                    }]
                };

                const clientDataReporting = dashManifestModel.getServiceDescriptions(manifest)[0].clientDataReporting;

                expect(clientDataReporting.cmcdParameters.version).toBe(2);
            });

            it('returns no CMCD parameters when the element has none', () => {
                const manifest = {
                    ServiceDescription: [{ ClientDataReporting: { schemeIdUri: Constants.CTA_5004_2025_SCHEME } }]
                };

                const clientDataReporting = dashManifestModel.getServiceDescriptions(manifest)[0].clientDataReporting;

                expect(clientDataReporting.cmcdParameters).toBeNull();
            });

            it('ignores empty @serviceLocations and @adaptationSets', () => {
                const manifest = createManifest({ schemeIdUri: Constants.CTA_5004_2023_SCHEME }, '', '');

                const clientDataReporting = dashManifestModel.getServiceDescriptions(manifest)[0].clientDataReporting;

                expect(clientDataReporting.serviceLocations).toBeNull();
                expect(clientDataReporting.serviceLocationsArray).toEqual([]);
                expect(clientDataReporting.adaptationSets).toBeNull();
                expect(clientDataReporting.adaptationSetsArray).toEqual([]);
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

            [
                { title: 'a number', frameRate: 25, expected: 25 },
                { title: 'the numerator when the denominator is 0', frameRate: '30/0', expected: 30 },
                { title: 'NaN when the numerator is not a number', frameRate: 'abc/2', expected: NaN }
            ].forEach(({ title, frameRate, expected }) => {
                it(`returns ${title}`, () => {
                    const framerate = dashManifestModel.getFramerate({ frameRate });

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

        describe('getIsText', () => {
            [
                { mimeType: 'text/vtt', expected: true },
                { mimeType: 'video/mp4', expected: false }
            ].forEach(({ mimeType, expected }) => {
                it(`returns ${expected} for an AdaptationSet with mimeType ${mimeType}`, () => {
                    const isText = dashManifestModel.getIsText({ mimeType });

                    expect(isText).toBe(expected);
                });
            });
        });

        describe('getIsFragmented', () => {
            const SEGMENT_INFO_KEYS = [
                DashConstants.SEGMENT_TEMPLATE,
                DashConstants.SEGMENT_TIMELINE,
                DashConstants.SEGMENT_LIST,
                DashConstants.SEGMENT_BASE
            ];

            it('throws when the adaptation is undefined', () => {
                expect(() => dashManifestModel.getIsFragmented()).toThrow('adaptation is not defined');
            });

            SEGMENT_INFO_KEYS.forEach((key) => {
                it(`returns true when the AdaptationSet has ${key}`, () => {
                    const isFragmented = dashManifestModel.getIsFragmented({ [key]: {} });

                    expect(isFragmented).toBe(true);
                });

                it(`returns true when the first Representation has ${key}`, () => {
                    const isFragmented = dashManifestModel.getIsFragmented({ Representation: [{ [key]: {} }] });

                    expect(isFragmented).toBe(true);
                });
            });

            [
                {
                    title: 'only a later Representation has segment information',
                    adaptation: { Representation: [{}, { SegmentBase: {} }] }
                },
                { title: 'the Representation list is empty', adaptation: { Representation: [] } },
                { title: 'the AdaptationSet has neither segment information nor Representations', adaptation: {} }
            ].forEach(({ title, adaptation }) => {
                it(`returns false when ${title}`, () => {
                    const isFragmented = dashManifestModel.getIsFragmented(adaptation);

                    expect(isFragmented).toBe(false);
                });
            });
        });

        describe('getSegmentAlignment and getSubSegmentAlignment', () => {
            [
                { methodName: 'getSegmentAlignment', attribute: DashConstants.SEGMENT_ALIGNMENT },
                { methodName: 'getSubSegmentAlignment', attribute: DashConstants.SUB_SEGMENT_ALIGNMENT }
            ].forEach(({ methodName, attribute }) => {
                [
                    { title: 'the adaptation is undefined', adaptation: undefined, expected: false },
                    { title: 'the attribute is missing', adaptation: {}, expected: false },
                    { title: 'the attribute is true', adaptation: { [attribute]: 'true' }, expected: true },
                    { title: 'the attribute is false', adaptation: { [attribute]: 'false' }, expected: false }
                ].forEach(({ title, adaptation, expected }) => {
                    it(`${methodName} returns ${expected} when ${title}`, () => {
                        const isAligned = dashManifestModel[methodName](adaptation);

                        expect(isAligned).toBe(expected);
                    });
                });
            });
        });

        describe('getRepresentationSortFunction', () => {
            it('sorts Representations by ascending bandwidth', () => {
                const representations = [{ bandwidth: 3 }, { bandwidth: 1 }, { bandwidth: 2 }];

                representations.sort(dashManifestModel.getRepresentationSortFunction());

                expect(representations.map(r => r.bandwidth)).toEqual([1, 2, 3]);
            });
        });

        describe('getRealPeriods', () => {
            [
                { title: 'the manifest is undefined', manifest: undefined },
                { title: 'the manifest has no Period', manifest: {} }
            ].forEach(({ title, manifest }) => {
                it(`returns an empty array when ${title}`, () => {
                    const periods = dashManifestModel.getRealPeriods(manifest);

                    expect(periods).toEqual([]);
                });
            });

            it('returns the Period elements of the manifest', () => {
                const manifest = { Period: [{ id: 'a' }] };

                const periods = dashManifestModel.getRealPeriods(manifest);

                expect(periods).toBe(manifest.Period);
            });
        });

        describe('getRealPeriodForIndex', () => {
            it('returns the Period element at the index', () => {
                const manifest = { Period: [{ id: 'a' }, { id: 'b' }] };

                const period = dashManifestModel.getRealPeriodForIndex(1, manifest);

                expect(period).toBe(manifest.Period[1]);
            });

            [
                { title: 'the index is not an integer', index: '1', manifest: { Period: [{ id: 'a' }] } },
                { title: 'the manifest has no Periods', index: 0, manifest: { Period: [] } }
            ].forEach(({ title, index, manifest }) => {
                it(`returns null when ${title}`, () => {
                    const period = dashManifestModel.getRealPeriodForIndex(index, manifest);

                    expect(period).toBeNull();
                });
            });
        });

        describe('Preselection', () => {
            const MAIN_REPRESENTATION = { mimeType: 'audio/mp4', codecs: 'mp4a.40.2' };

            function createAdaptations() {
                return [
                    { id: '1', mimeType: 'audio/mp4', Representation: [MAIN_REPRESENTATION, { codecs: 'other' }] },
                    { id: '2', mimeType: 'audio/mp4', Representation: [{ codecs: 'ec-3' }] }
                ];
            }

            describe('getPreselectionIsTypeOf', () => {
                it('throws when the preselection, adaptations or type is missing', () => {
                    expect(() => dashManifestModel.getPreselectionIsTypeOf()).toThrow('preselection is not defined');
                    expect(() => dashManifestModel.getPreselectionIsTypeOf({}, undefined, Constants.AUDIO))
                        .toThrow('adaptations is not defined');
                    expect(() => dashManifestModel.getPreselectionIsTypeOf({}, createAdaptations()))
                        .toThrow('type is not defined');
                });

                [
                    {
                        title: 'true when the main AdaptationSet has the type',
                        components: '1 2',
                        type: Constants.AUDIO,
                        expected: true
                    },
                    {
                        title: 'false when the main AdaptationSet has another type',
                        components: '1',
                        type: Constants.VIDEO,
                        expected: false
                    },
                    {
                        title: 'false when the main AdaptationSet is missing',
                        components: '9 1',
                        type: Constants.AUDIO,
                        expected: false
                    }
                ].forEach(({ title, components, type, expected }) => {
                    it(`returns ${title}`, () => {
                        const preselection = { preselectionComponents: components };

                        const adaptations = createAdaptations();

                        const isType = dashManifestModel.getPreselectionIsTypeOf(preselection, adaptations, type);

                        expect(isType).toBe(expected);
                    });
                });
            });

            describe('getMainAdaptationSetForPreselection', () => {
                [
                    {
                        title: 'the preselection is undefined',
                        preselection: undefined,
                        adaptations: createAdaptations()
                    },
                    { title: 'the preselection has no components', preselection: {}, adaptations: createAdaptations() },
                    {
                        title: 'the adaptations are not an array',
                        preselection: { preselectionComponents: '1' },
                        adaptations: {}
                    },
                    {
                        title: 'the first component is missing',
                        preselection: { preselectionComponents: '9 1' },
                        adaptations: createAdaptations()
                    }
                ].forEach(({ title, preselection, adaptations }) => {
                    it(`returns undefined when ${title}`, () => {
                        const mainAdaptationSet =
                            dashManifestModel.getMainAdaptationSetForPreselection(preselection, adaptations);

                        expect(mainAdaptationSet).toBeUndefined();
                    });
                });

                it('returns the AdaptationSet of the first component', () => {
                    const adaptations = createAdaptations();

                    const mainAdaptationSet = dashManifestModel.getMainAdaptationSetForPreselection(
                        { preselectionComponents: '2 1' },
                        adaptations
                    );

                    expect(mainAdaptationSet).toBe(adaptations[1]);
                });
            });

            describe('getCommonRepresentationForPreselection', () => {
                [
                    {
                        title: 'the preselection is undefined',
                        preselection: undefined,
                        adaptations: createAdaptations()
                    },
                    {
                        title: 'the adaptations are not an array',
                        preselection: { preselectionComponents: '1' },
                        adaptations: null
                    },
                    {
                        title: 'the main AdaptationSet is missing',
                        preselection: { preselectionComponents: '9' },
                        adaptations: createAdaptations()
                    }
                ].forEach(({ title, preselection, adaptations }) => {
                    it(`returns undefined when ${title}`, () => {
                        const representation =
                            dashManifestModel.getCommonRepresentationForPreselection(preselection, adaptations);

                        expect(representation).toBeUndefined();
                    });
                });

                it('returns the first Representation of the main AdaptationSet', () => {
                    const representation = dashManifestModel.getCommonRepresentationForPreselection(
                        { preselectionComponents: '1 2' },
                        createAdaptations()
                    );

                    expect(representation).toBe(MAIN_REPRESENTATION);
                });
            });

            describe('getCodecForPreselection', () => {
                [
                    {
                        title: 'the preselection is undefined',
                        preselection: undefined,
                        adaptations: createAdaptations()
                    },
                    {
                        title: 'the adaptations are undefined',
                        preselection: { preselectionComponents: '1' },
                        adaptations: undefined
                    }
                ].forEach(({ title, preselection, adaptations }) => {
                    it(`returns null when ${title}`, () => {
                        const codec = dashManifestModel.getCodecForPreselection(preselection, adaptations);

                        expect(codec).toBeNull();
                    });
                });

                it('returns the codec of the main AdaptationSet when the Preselection has no @codecs', () => {
                    const preselection = { preselectionComponents: '1' };

                    const codec = dashManifestModel.getCodecForPreselection(preselection, createAdaptations());

                    expect(codec).toBe('audio/mp4;codecs="mp4a.40.2"');
                });

                it('replaces the codecs of the main AdaptationSet with the @codecs of the Preselection', () => {
                    const preselection = { preselectionComponents: '1 2', codecs: 'ac-4.02.01.00' };

                    const codec = dashManifestModel.getCodecForPreselection(preselection, createAdaptations());

                    expect(codec).toBe('audio/mp4;codecs="ac-4.02.01.00"');
                });

                it('throws when the Preselection has @codecs and the main AdaptationSet is missing', () => {
                    const preselection = { preselectionComponents: '9', codecs: 'ac-4.02.01.00' };

                    // Current behaviour, not the intended one (#5286): getCodec() returns null for the missing main
                    // AdaptationSet and the codecs replacement calls replace() on null instead of returning null.
                    expect(() => dashManifestModel.getCodecForPreselection(preselection, createAdaptations()))
                        .toThrow(TypeError);
                });
            });

            describe('getPreselectionsForPeriod', () => {
                function createVoPeriod(preselections, adaptations = createAdaptations()) {
                    return {
                        index: 0,
                        mpd: { manifest: { Period: [{ AdaptationSet: adaptations, Preselection: preselections }] } }
                    };
                }

                it('converts a single-component Preselection', () => {
                    const voPeriod = createVoPeriod([
                        { id: 'p1', preselectionComponents: '1', tag: '10', order: 'time-ordered' }
                    ]);
                    const adaptations = voPeriod.mpd.manifest.Period[0].AdaptationSet;

                    const preselections = dashManifestModel.getPreselectionsForPeriod(voPeriod);

                    expect(preselections).toHaveLength(1);
                    expect(preselections[0].id).toBe('p1');
                    expect(preselections[0].index).toBe(0);
                    expect(preselections[0].period).toBe(voPeriod);
                    expect(preselections[0].tag).toBe('10');
                    expect(preselections[0].order).toBe('time-ordered');
                    expect(preselections[0].preselectionComponents).toEqual([adaptations[0]]);
                    expect(preselections[0].type).toBe(Constants.AUDIO);
                });

                it('keeps the defaults when the Preselection has no @id, @tag and @order', () => {
                    const voPeriod = createVoPeriod([{ preselectionComponents: '2' }]);

                    const preselections = dashManifestModel.getPreselectionsForPeriod(voPeriod);

                    expect(preselections[0].id).toBe(1);
                    expect(preselections[0].tag).toBeNull();
                    expect(preselections[0].order).toBe('undefined');
                });

                it('removes multi-component Preselections and Preselections with missing components', () => {
                    const voPeriod = createVoPeriod([
                        { id: 'multi', preselectionComponents: '1 2' },
                        { id: 'missing', preselectionComponents: '9' },
                        { id: 'single', preselectionComponents: '2' }
                    ]);

                    const preselections = dashManifestModel.getPreselectionsForPeriod(voPeriod);

                    expect(preselections.map(p => [p.id, p.index])).toEqual([['single', 2]]);
                });

                [
                    { title: 'the period is undefined', voPeriod: undefined },
                    { title: 'the period index is not an integer', voPeriod: { index: undefined } },
                    { title: 'the Period has no Preselections', voPeriod: createVoPeriod(undefined) }
                ].forEach(({ title, voPeriod }) => {
                    it(`returns an empty array when ${title}`, () => {
                        const preselections = dashManifestModel.getPreselectionsForPeriod(voPeriod);

                        expect(preselections).toEqual([]);
                    });
                });

                [
                    {
                        title: 'a Preselection has no @preselectionComponents',
                        voPeriod: createVoPeriod([{ id: 'p1' }])
                    },
                    {
                        title: 'the Period has no AdaptationSets',
                        voPeriod: createVoPeriod([{ id: 'p1', preselectionComponents: '1' }], null)
                    }
                ].forEach(({ title, voPeriod }) => {
                    it(`throws when ${title}`, () => {
                        // Current behaviour, not the intended one (#5286): the list of components is undefined and
                        // every() is called on it, so the Period fails instead of dropping the Preselection.
                        expect(() => dashManifestModel.getPreselectionsForPeriod(voPeriod)).toThrow(TypeError);
                    });
                });
            });
        });

        describe('getServiceDescriptions', () => {
            [
                { title: 'the manifest is undefined', manifest: undefined },
                { title: 'the manifest has no ServiceDescription', manifest: {} }
            ].forEach(({ title, manifest }) => {
                it(`returns an empty array when ${title}`, () => {
                    const serviceDescriptions = dashManifestModel.getServiceDescriptions(manifest);

                    expect(serviceDescriptions).toEqual([]);
                });
            });

            it('converts the ServiceDescription properties', () => {
                const manifest = {
                    ServiceDescription: [{
                        id: 'sd1',
                        Scope: { schemeIdUri: 'urn:scope' },
                        Latency: { target: '3000', max: '5000', min: '2000', referenceId: '7' },
                        PlaybackRate: { max: '1.5', min: '0.5' },
                        OperatingQuality: {
                            mediaType: 'video', max: '5', min: '1', target: '3', type: 'q', maxQualityDifference: '2'
                        },
                        OperatingBandwidth: { mediaType: 'video', max: '9000', min: '1000', target: '5000' },
                        ContentSteering: [{ __text: 'http://first' }, { __text: 'http://last' }],
                        UnknownElement: { value: 'ignored' }
                    }]
                };

                const [serviceDescription] = dashManifestModel.getServiceDescriptions(manifest);

                expect(serviceDescription).toEqual(expect.objectContaining({
                    id: 'sd1',
                    schemeIdUri: 'urn:scope',
                    latency: { target: 3000, max: 5000, min: 2000, referenceId: 7 },
                    playbackRate: { max: 1.5, min: 0.5 },
                    operatingQuality: {
                        mediaType: 'video', max: 5, min: 1, target: 3, type: 'q', maxQualityDifference: 2
                    },
                    operatingBandwidth: { mediaType: 'video', max: 9000, min: 1000, target: 5000 },
                    clientDataReporting: null
                }));
                expect(serviceDescription.contentSteering.serverUrl).toBe('http://last');
                expect(Object.keys(serviceDescription)).toEqual([
                    'id',
                    'schemeIdUri',
                    'latency',
                    'playbackRate',
                    'operatingQuality',
                    'operatingBandwidth',
                    'contentSteering',
                    'clientDataReporting'
                ]);
            });

            it('accepts a single ContentSteering element that is not an array', () => {
                const manifest = { ServiceDescription: [{ ContentSteering: { __text: 'http://only' } }] };

                const [serviceDescription] = dashManifestModel.getServiceDescriptions(manifest);

                expect(serviceDescription.contentSteering.serverUrl).toBe('http://only');
            });

            it('returns null for every property of an empty ServiceDescription and ignores inherited ones', () => {
                const serviceDescriptionElement = Object.create({ id: 'inherited', Latency: { target: '1' } });
                const manifest = { ServiceDescription: [serviceDescriptionElement] };

                const serviceDescriptions = dashManifestModel.getServiceDescriptions(manifest);

                expect(serviceDescriptions).toEqual([{
                    id: null,
                    schemeIdUri: null,
                    latency: null,
                    playbackRate: null,
                    operatingQuality: null,
                    operatingBandwidth: null,
                    contentSteering: null,
                    clientDataReporting: null
                }]);
            });
        });

        describe('getRepresentationsForAdaptation', () => {
            const MEDIA_INFO = { id: 'mediaInfo' };

            function createVoAdaptation(realAdaptation, { manifestProps = {}, periodStart = 10 } = {}) {
                const manifest = { ...manifestProps, Period: [{ AdaptationSet: [realAdaptation] }] };
                return { index: 0, period: { index: 0, start: periodStart, mpd: { manifest } } };
            }

            function getSingleRepresentation(realRepresentation, options, adaptationProps = {}) {
                const voAdaptation = createVoAdaptation(
                    { ...adaptationProps, Representation: [realRepresentation] },
                    options
                );
                return dashManifestModel.getRepresentationsForAdaptation(voAdaptation, MEDIA_INFO)[0];
            }

            [
                { title: 'the adaptation is undefined', voAdaptation: undefined },
                { title: 'the period index is not an integer', voAdaptation: { index: 0, period: { index: 'a' } } },
                {
                    title: 'the Period is missing',
                    voAdaptation: { index: 0, period: { index: 1, mpd: { manifest: { Period: [] } } } }
                },
                {
                    title: 'the adaptation index is not an integer',
                    voAdaptation: { ...createVoAdaptation({ Representation: [{}] }), index: null }
                },
                { title: 'the AdaptationSet has no Representations', voAdaptation: createVoAdaptation({}) }
            ].forEach(({ title, voAdaptation }) => {
                it(`returns an empty array when ${title}`, () => {
                    const representations = dashManifestModel.getRepresentationsForAdaptation(voAdaptation, MEDIA_INFO);

                    expect(representations).toEqual([]);
                });
            });

            it('returns an empty array when the Period has no AdaptationSets', () => {
                const voAdaptation = { index: 0, period: { index: 0, mpd: { manifest: { Period: [{}] } } } };

                const representations = dashManifestModel.getRepresentationsForAdaptation(voAdaptation, MEDIA_INFO);

                expect(representations).toEqual([]);
            });

            it('maps the Representation attributes', () => {
                const realRepresentation = {
                    id: 'v1',
                    codecs: 'avc1.64001f',
                    dependencyId: 'base1 base2',
                    mimeType: 'video/mp4',
                    codecPrivateData: 'cpd',
                    bandwidth: 2000000,
                    width: 1280,
                    height: 720,
                    scanType: 'progressive',
                    frameRate: '50/2',
                    qualityRanking: 2,
                    maxPlayoutRate: 4,
                    EssentialProperty: [{ schemeIdUri: 'urn:essential', value: '1' }],
                    SupplementalProperty: [{ schemeIdUri: 'urn:supplemental', value: '2' }],
                    SegmentSequenceProperties: [{ cadence: 2, sapType: 1, event: false, alignment: 'a' }]
                };
                const voAdaptation = createVoAdaptation({ Representation: [realRepresentation] });

                const [representation] = dashManifestModel.getRepresentationsForAdaptation(voAdaptation, MEDIA_INFO);

                expect(representation).toBeInstanceOf(Representation);
                expect(representation.index).toBe(0);
                expect(representation.adaptation).toBe(voAdaptation);
                expect(representation.mediaInfo).toBe(MEDIA_INFO);
                expect(representation.id).toBe('v1');
                expect(representation.codecs).toBe('avc1.64001f');
                expect(representation.codecFamily).toBe(Constants.CODEC_FAMILIES.AVC);
                expect(representation.dependencyId).toBe('base1');
                expect(representation.dependentRepresentation).toBeInstanceOf(Representation);
                expect(representation.dependentRepresentation.id).toBe('base1');
                expect(representation.mimeType).toBe('video/mp4');
                expect(representation.codecPrivateData).toBe('cpd');
                expect(representation.bandwidth).toBe(2000000);
                expect(representation.bitrateInKbit).toBe(2000);
                expect(representation.width).toBe(1280);
                expect(representation.height).toBe(720);
                expect(representation.scanType).toBe('progressive');
                expect(representation.frameRate).toBe(25);
                expect(representation.qualityRanking).toBe(2);
                expect(representation.maxPlayoutRate).toBe(4);
                expect(representation.essentialProperties.map(p => p.schemeIdUri)).toEqual(['urn:essential']);
                expect(representation.supplementalProperties.map(p => p.schemeIdUri)).toEqual(['urn:supplemental']);
                expect(representation.segmentSequenceProperties.map(p => p.cadence)).toEqual([2]);
                expect(representation.path).toEqual([0, 0, 0]);
                expect(representation.segmentInfoType).toBe(DashConstants.BASE_URL);
                expect(representation.pixelsPerSecond).toBe(1280 * 720 * 25);
                expect(representation.bitsPerPixel).toBe(2000000 / (1280 * 720 * 25));
            });

            it('keeps the defaults when the Representation has no attributes', () => {
                const representation = getSingleRepresentation({});

                expect(representation.id).toBeNull();
                expect(representation.codecs).toBeNull();
                expect(representation.dependencyId).toBeNull();
                expect(representation.mimeType).toBeNull();
                expect(representation.bandwidth).toBeNaN();
                expect(representation.width).toBeNaN();
                expect(representation.frameRate).toBeNull();
                expect(representation.qualityRanking).toBeNaN();
                expect(representation.maxPlayoutRate).toBeNaN();
                expect(representation.pixelsPerSecond).toBeNaN();
                expect(representation.mseTimeOffset).toBeNaN();
                expect(representation.initialization).toBeNull();
            });

            it('converts a numeric @dependencyId to a string', () => {
                const representation = getSingleRepresentation({ dependencyId: 7 });

                expect(representation.dependencyId).toBe('7');
            });

            it('uses at least one pixel per second and no bitsPerPixel without bandwidth', () => {
                const representation = getSingleRepresentation({ width: 0, height: 720, frameRate: 25 });

                expect(representation.pixelsPerSecond).toBe(1);
                expect(representation.bitsPerPixel).toBeNaN();
            });

            it('returns the Representations sorted by bandwidth with matching index and path', () => {
                const realAdaptation = {
                    Representation: [{ id: 'c', bandwidth: 3 }, { id: 'a', bandwidth: 1 }, { id: 'b', bandwidth: 2 }]
                };
                const voAdaptation = createVoAdaptation(realAdaptation);

                const representations = dashManifestModel.getRepresentationsForAdaptation(voAdaptation, MEDIA_INFO);

                expect(representations.map(r => [r.id, r.index, r.path])).toEqual([
                    ['a', 0, [0, 0, 0]],
                    ['b', 1, [0, 0, 1]],
                    ['c', 2, [0, 0, 2]]
                ]);
                expect(realAdaptation.Representation.map(r => r.id)).toEqual(['a', 'b', 'c']);
            });

            [
                { title: 'SegmentBase', representation: { SegmentBase: {} }, expected: DashConstants.SEGMENT_BASE },
                { title: 'SegmentList', representation: { SegmentList: {} }, expected: DashConstants.SEGMENT_LIST },
                {
                    title: 'SegmentList with SegmentTimeline',
                    representation: { SegmentList: { SegmentTimeline: {} } },
                    expected: DashConstants.SEGMENT_TIMELINE
                },
                {
                    title: 'SegmentTemplate',
                    representation: { SegmentTemplate: {} },
                    expected: DashConstants.SEGMENT_TEMPLATE
                },
                {
                    title: 'SegmentTemplate with SegmentTimeline',
                    representation: { SegmentTemplate: { SegmentTimeline: {} } },
                    expected: DashConstants.SEGMENT_TIMELINE
                },
                {
                    title: 'SegmentBase before SegmentTemplate',
                    representation: { SegmentBase: {}, SegmentTemplate: {} },
                    expected: DashConstants.SEGMENT_BASE
                },
                { title: 'no segment information', representation: {}, expected: DashConstants.BASE_URL }
            ].forEach(({ title, representation, expected }) => {
                it(`sets segmentInfoType ${expected} for ${title}`, () => {
                    const voRepresentation = getSingleRepresentation(representation);

                    expect(voRepresentation.segmentInfoType).toBe(expected);
                });
            });

            it('reads the attributes of the SegmentTemplate', () => {
                const representation = getSingleRepresentation({
                    id: 'r1',
                    bandwidth: 500,
                    SegmentTemplate: {
                        initialization: '$RepresentationID$/$Bandwidth$/init.mp4',
                        media: '$RepresentationID$/$Number$.m4s',
                        timescale: 1000,
                        duration: 2000,
                        startNumber: '5',
                        presentationTimeOffset: 4000,
                        indexRange: '0-100',
                        endNumber: 20,
                        availabilityTimeOffset: 1.5,
                        availabilityTimeComplete: 'false',
                        k: 3
                    }
                });

                expect(representation.initialization).toBe('r1/500/init.mp4');
                expect(representation.media).toBe('$RepresentationID$/$Number$.m4s');
                expect(representation.timescale).toBe(1000);
                expect(representation.segmentDuration).toBe(2);
                expect(representation.startNumber).toBe(5);
                expect(representation.presentationTimeOffset).toBe(4);
                expect(representation.indexRange).toBe('0-100');
                expect(representation.endNumber).toBe(20);
                expect(representation.availabilityTimeOffset).toBe(1.5);
                expect(representation.availabilityTimeComplete).toBe(false);
                expect(representation.k).toBe(3);
                expect(representation.mseTimeOffset).toBe(10 - 4);
            });

            it('keeps the defaults when the SegmentTemplate has no attributes', () => {
                const representation = getSingleRepresentation({ SegmentTemplate: {} });

                expect(representation.initialization).toBeNull();
                expect(representation.timescale).toBe(1);
                expect(representation.segmentDuration).toBeNaN();
                expect(representation.startNumber).toBe(1);
                expect(representation.presentationTimeOffset).toBe(0);
                expect(representation.availabilityTimeOffset).toBe(0);
                expect(representation.availabilityTimeComplete).toBe(true);
                expect(representation.endNumber).toBeNull();
                expect(representation.k).toBe(1);
                expect(representation.mseTimeOffset).toBe(10);
            });

            [
                { k: 0, expected: 1 },
                { k: 4, expected: 4 }
            ].forEach(({ k, expected }) => {
                it(`sets k to ${expected} when SegmentTemplate@k is ${k}`, () => {
                    const representation = getSingleRepresentation({ SegmentTemplate: { k } });

                    expect(representation.k).toBe(expected);
                });
            });

            it('treats SegmentTemplate@availabilityTimeComplete other than false as true', () => {
                const segmentTemplate = { availabilityTimeComplete: 'true' };

                const representation = getSingleRepresentation({ SegmentTemplate: segmentTemplate });

                expect(representation.availabilityTimeComplete).toBe(true);
            });

            it('takes the availability attributes from the first MPD BaseURL when the segment info has none', () => {
                const manifestProps = {
                    BaseURL: [{ __text: TEST_URL, availabilityTimeOffset: 4, availabilityTimeComplete: 'false' }]
                };

                const representation = getSingleRepresentation({ SegmentTemplate: {} }, { manifestProps });

                expect(representation.availabilityTimeOffset).toBe(4);
                expect(representation.availabilityTimeComplete).toBe(false);
            });

            it('prefers the availability attributes of the segment information over the MPD BaseURL', () => {
                const manifestProps = {
                    BaseURL: [{ __text: TEST_URL, availabilityTimeOffset: 4, availabilityTimeComplete: 'false' }]
                };
                const segmentTemplate = { availabilityTimeOffset: 2, availabilityTimeComplete: 'true' };

                const representation = getSingleRepresentation({ SegmentTemplate: segmentTemplate }, { manifestProps });

                expect(representation.availabilityTimeOffset).toBe(2);
                expect(representation.availabilityTimeComplete).toBe(true);
            });

            it('keeps the default availability attributes when the MPD BaseURL has none', () => {
                const manifestProps = { BaseURL: [{ __text: TEST_URL }] };

                const representation = getSingleRepresentation({ SegmentTemplate: {} }, { manifestProps });

                expect(representation.availabilityTimeOffset).toBe(0);
                expect(representation.availabilityTimeComplete).toBe(true);
            });

            it('reads the Initialization element of the segment information', () => {
                const representation = getSingleRepresentation({
                    SegmentBase: { Initialization: { sourceURL: 'init.mp4', range: '0-500' }, indexRange: '501-1000' }
                });

                expect(representation.initialization).toBe('init.mp4');
                expect(representation.range).toBe('0-500');
                expect(representation.indexRange).toBe('501-1000');
            });

            it('keeps initialization and range null when the Initialization element is empty', () => {
                const representation = getSingleRepresentation({ SegmentBase: { Initialization: {} } });

                expect(representation.initialization).toBeNull();
                expect(representation.range).toBeNull();
            });

            [
                {
                    title: 'sets range 0 for fragmented text outside ISOBMFF',
                    mimeType: 'application/ttml+xml',
                    codecs: 'stpp',
                    expected: 0
                },
                {
                    title: 'keeps range null for fragmented text in ISOBMFF',
                    mimeType: 'application/mp4',
                    codecs: 'stpp',
                    expected: null
                },
                {
                    title: 'keeps range null for fragmented video',
                    mimeType: 'video/mp4',
                    codecs: 'avc1.4D400D',
                    expected: null
                }
            ].forEach(({ title, mimeType, codecs, expected }) => {
                it(title, () => {
                    const representation = getSingleRepresentation(
                        { codecs, SegmentTemplate: { media: 'text_$Number$.mp4' } },
                        undefined,
                        { mimeType }
                    );

                    expect(representation.range).toBe(expected);
                });
            });

            it('keeps range null for fragmented text without an AdaptationSet mimeType', () => {
                const representation = getSingleRepresentation({ codecs: 'wvtt', SegmentTemplate: {} });

                expect(representation.range).toBeNull();
            });

            [
                {
                    title: '@d of the first S element and @k of the last',
                    timeline: { S: [{ t: 0, d: 20, k: 2 }, { d: 20, k: 4 }] },
                    segmentDuration: 2,
                    k: 4
                },
                {
                    title: 'the distance of the first two S elements when the first has no @d',
                    timeline: { S: [{ t: 0 }, { t: 30, d: 30 }] },
                    segmentDuration: 3,
                    k: 1
                },
                { title: 'no S elements', timeline: {}, segmentDuration: NaN, k: 1 },
                { title: 'an empty S list', timeline: { S: [] }, segmentDuration: NaN, k: 1 }
            ].forEach(({ title, timeline, segmentDuration, k }) => {
                it(`derives segmentDuration and k from a SegmentTimeline with ${title}`, () => {
                    const representation = getSingleRepresentation({
                        SegmentTemplate: { timescale: 10, SegmentTimeline: timeline }
                    });

                    expect(representation.segmentDuration).toBe(segmentDuration);
                    expect(representation.k).toBe(k);
                });
            });

            it('prefers @duration over the SegmentTimeline', () => {
                const representation = getSingleRepresentation({
                    SegmentTemplate: { timescale: 10, duration: 50, SegmentTimeline: { S: [{ d: 20, k: 3 }] } }
                });

                expect(representation.segmentDuration).toBe(5);
                expect(representation.k).toBe(1);
            });
        });
    });
});
