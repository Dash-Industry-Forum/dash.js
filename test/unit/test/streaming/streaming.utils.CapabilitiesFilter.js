import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import CapabilitiesFilter from '../../../../src/streaming/utils/CapabilitiesFilter.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import CapabilitiesMock from '../../mocks/CapabilitiesMock.js';
import Settings from '../../../../src/core/Settings.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import DashParser from '../../../../src/dash/parser/DashParser.js';
import DebugMock from '../../mocks/DebugMock.js';

const CHANNEL_CONFIGURATION_23003 = 'urn:mpeg:dash:23003:3:audio_channel_configuration:2011';
const CHANNEL_CONFIGURATION_CICP = 'urn:mpeg:mpegB:cicp:ChannelConfiguration';
const COLOUR_PRIMARIES = 'urn:mpeg:mpegB:cicp:ColourPrimaries';
const TRANSFER_CHARACTERISTICS = 'urn:mpeg:mpegB:cicp:TransferCharacteristics';
const HDR_METADATA_FORMAT = 'urn:dvb:dash:hdr-dmi';
const PRESELECTION = 'urn:mpeg:dash:preselection:2016';
const THUMBNAIL_TILE = 'http://dashif.org/thumbnail_tile';

function audioRepresentation(props = {}) {
    return { mimeType: 'audio/mp4', codecs: 'mp4a.40.2', audioSamplingRate: '48000', ...props };
}

function videoRepresentation(props = {}) {
    return { mimeType: 'video/mp4', codecs: 'hvc1.2.4.L90.B0', ...props };
}

function adaptationSet(representations, props = {}) {
    return { mimeType: representations[0].mimeType, Representation: representations, ...props };
}

// An audio AdaptationSet that is a component of a Preselection
function preselectionComponent(id, representationProps = {}) {
    return adaptationSet([audioRepresentation(representationProps)], {
        id,
        EssentialProperty: [{ schemeIdUri: PRESELECTION }]
    });
}

function property(schemeIdUri, value) {
    return { schemeIdUri, value };
}

function cicpChannels(value) {
    return property(CHANNEL_CONFIGURATION_CICP, value);
}

function channels23003(value) {
    return property(CHANNEL_CONFIGURATION_23003, value);
}

function manifestOf(adaptationSets, preselections) {
    const period = { AdaptationSet: adaptationSets };
    if (preselections) {
        period.Preselection = preselections;
    }
    return { Period: [period] };
}

describe('CapabilitiesFilter', () => {
    let context;
    let settings;
    let capabilitiesMock;
    let customParametersModel;
    let capabilitiesFilter;

    function supportCodecs(isSupported) {
        const check = vi.fn(isSupported);
        capabilitiesMock.isCodecSupportedBasedOnTestedConfigurations = check;
        return check;
    }

    function supportEssentialProperties(isSupported) {
        const check = vi.fn(() => isSupported);
        capabilitiesMock.supportsEssentialProperty = check;
        return check;
    }

    function period(manifest) {
        return manifest.Period[0];
    }

    beforeEach(() => {
        context = {};
        const adapterMock = new AdapterMock();
        adapterMock.getIsTypeOf = (as, type) => {
            return (type === 'audio' && as.mimeType === 'audio/mp4') || (type === 'video' && as.mimeType === 'video/mp4');
        };
        settings = Settings(context).getInstance();
        capabilitiesMock = new CapabilitiesMock();
        customParametersModel = CustomParametersModel(context).getInstance();

        capabilitiesFilter = CapabilitiesFilter(context).getInstance();
        capabilitiesFilter.setConfig({
            adapter: adapterMock,
            capabilities: capabilitiesMock,
            settings,
            customParametersModel
        });
    });

    describe('filterUnsupportedFeatures', () => {
        describe('Periods and AdaptationSets without children', () => {
            [false, true].forEach((filterUnsupportedEssentialProperties) => {
                it(`keeps a Period without AdaptationSet when filterUnsupportedEssentialProperties is ${filterUnsupportedEssentialProperties}`, async () => {
                    settings.update({ streaming: { capabilities: { filterUnsupportedEssentialProperties } } });
                    const manifest = manifestOf([
                        adaptationSet([videoRepresentation({ codecs: 'avc1.64001f' })]),
                        { mimeType: 'audio/mp4' }
                    ]);
                    manifest.Period.push({});

                    await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                    expect(manifest.Period).toHaveLength(2);
                    expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(1);
                    expect(manifest.Period[1].AdaptationSet).toBeUndefined();
                });
            });
        });

        describe('codecs', () => {
            beforeEach(() => {
                settings.update({ streaming: { capabilities: { filterUnsupportedEssentialProperties: false } } });
            });

            it('keeps all AdaptationSets and Representations when every codec is supported', async () => {
                const manifest = manifestOf([adaptationSet([audioRepresentation(), audioRepresentation()])]);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(2);
            });

            it('removes an AdaptationSet when no codec of its Representations is supported', async () => {
                const manifest = manifestOf([adaptationSet([audioRepresentation(), audioRepresentation()])]);
                supportCodecs(() => false);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(0);
            });

            it('dispatches ADAPTATION_SET_REMOVED_NO_CAPABILITIES with the remaining AdaptationSets of the same type', async () => {
                const adaptationSet1 = adaptationSet([audioRepresentation({ codecs: 'mp4a.40.1' })], { id: '1' });
                const adaptationSet2 = adaptationSet([audioRepresentation({ codecs: 'mp4a.40.2' })], { id: '2' });
                const adaptationSet3 = adaptationSet([audioRepresentation({ codecs: 'mp4a.40.5' })], { id: '3' });
                const manifest = manifestOf([adaptationSet1, adaptationSet2, adaptationSet3]);
                const onAdaptationSetRemoved = vi.fn();
                const eventBus = EventBus(context).getInstance();
                eventBus.on(Events.ADAPTATION_SET_REMOVED_NO_CAPABILITIES, onAdaptationSetRemoved);
                supportCodecs((config) => config.codec === 'audio/mp4;codecs="mp4a.40.5"');

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(onAdaptationSetRemoved).toHaveBeenCalledTimes(2);
                expect(onAdaptationSetRemoved).toHaveBeenNthCalledWith(1, expect.objectContaining({
                    adaptationSet: adaptationSet1,
                    remainingAdaptationSets: [adaptationSet2, adaptationSet3]
                }));
                expect(onAdaptationSetRemoved).toHaveBeenNthCalledWith(2, expect.objectContaining({
                    adaptationSet: adaptationSet2,
                    remainingAdaptationSets: [adaptationSet3]
                }));
            });

            it('resolves and leaves the manifest unchanged when the codec check throws', async () => {
                const manifest = manifestOf([adaptationSet([audioRepresentation(), audioRepresentation()])]);
                supportCodecs(() => {
                    throw new Error('codec check failed');
                });

                await expect(capabilitiesFilter.filterUnsupportedFeatures(manifest)).resolves.toBeUndefined();

                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(2);
            });

            it('removes a Representation whose codec is not supported', async () => {
                const manifest = manifestOf([adaptationSet([
                    audioRepresentation({ codecs: 'mp4a.40.1' }),
                    audioRepresentation({ codecs: 'mp4a.40.2' })
                ])]);
                supportCodecs((config) => config.codec === 'audio/mp4;codecs="mp4a.40.2"');

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(period(manifest).AdaptationSet[0].Representation).toEqual([audioRepresentation({ codecs: 'mp4a.40.2' })]);
            });

            describe('supplemental codecs', () => {
                function manifestWithSupplementalCodec() {
                    return manifestOf([adaptationSet([
                        audioRepresentation({ codecs: 'mp4a.40.1', 'scte214:supplementalCodecs': 'dvh1.08.01' }),
                        audioRepresentation({ codecs: 'mp4a.40.2' })
                    ])]);
                }

                it('removes a Representation when neither its main nor its supplemental codec is supported', async () => {
                    const manifest = manifestWithSupplementalCodec();
                    supportCodecs((config) => config.codec === 'audio/mp4;codecs="mp4a.40.2"');

                    await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                    expect(period(manifest).AdaptationSet).toHaveLength(1);
                    expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(1);
                    expect(period(manifest).AdaptationSet[0].Representation[0].codecs).toBe('mp4a.40.2');
                });

                it('keeps a Representation with supported supplemental codec and uses that codec', async () => {
                    const manifest = manifestWithSupplementalCodec();
                    supportCodecs((config) => {
                        return config.codec === 'audio/mp4;codecs="mp4a.40.2"' || config.codec === 'audio/mp4;codecs="dvh1.08.01"';
                    });

                    await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                    expect(period(manifest).AdaptationSet).toHaveLength(1);
                    expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(2);
                    expect(period(manifest).AdaptationSet[0].Representation[0].codecs).toBe('dvh1.08.01');
                });

                it('keeps a Representation with supported main codec and its codec when the supplemental codec is not supported', async () => {
                    const manifest = manifestWithSupplementalCodec();
                    supportCodecs((config) => {
                        return config.codec === 'audio/mp4;codecs="mp4a.40.2"' || config.codec === 'audio/mp4;codecs="mp4a.40.1"';
                    });

                    await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                    expect(period(manifest).AdaptationSet).toHaveLength(1);
                    expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(2);
                    expect(period(manifest).AdaptationSet[0].Representation[0].codecs).toBe('mp4a.40.1');
                });
            });

            it('removes a Preselection whose codec override is not supported and keeps its AdaptationSets', async () => {
                const sixChannels = { AudioChannelConfiguration: [cicpChannels(6)] };
                const manifest = manifestOf([
                    preselectionComponent('1', sixChannels),
                    preselectionComponent('2', sixChannels)
                ], [
                    { id: '10', codecs: 'iamf.000.000.mp4a.40.2', preselectionComponents: '1', tagName: 'Preselection' },
                    { id: '11', codecs: 'iamf.000.001.mp4a.40.2', preselectionComponents: '2', tagName: 'Preselection' }
                ]);
                settings.update({ streaming: { capabilities: { filterAudioChannelConfiguration: true } } });
                supportCodecs((config) => {
                    return ['audio/mp4;codecs="iamf.000.000.mp4a.40.2"', 'audio/mp4;codecs="mp4a.40.2"'].includes(config.codec);
                });

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).Preselection.map(({ id }) => id)).toEqual(['10']);
                expect(period(manifest).AdaptationSet.map(({ id }) => id)).toEqual(['1', '2']);
            });

            it('checks a Preselection codec override with every Representation of the main AdaptationSet', async () => {
                const preselectionCodec = 'audio/mp4;codecs="iamf.000.000.mp4a.40.2"';
                const manifest = manifestOf([adaptationSet([
                    audioRepresentation({ id: '1-low', bandwidth: 64000 }),
                    audioRepresentation({ id: '1-high', bandwidth: 128000 })
                ], { id: '1' })], [
                    { id: '10', codecs: 'iamf.000.000.mp4a.40.2', preselectionComponents: '1', tagName: 'Preselection' }
                ]);
                const runCodecSupportCheck = vi.fn(() => Promise.resolve());
                capabilitiesMock.runCodecSupportCheck = runCodecSupportCheck;
                supportCodecs((config) => config.codec !== preselectionCodec || config.bitrate === 64000);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                const checkedPreselectionBitrates = runCodecSupportCheck.mock.calls
                    .filter(([config]) => config.codec === preselectionCodec)
                    .map(([config]) => config.bitrate);
                expect(checkedPreselectionBitrates).toEqual(expect.arrayContaining([64000, 128000]));
                expect(checkedPreselectionBitrates).toHaveLength(2);
                expect(period(manifest).Preselection).toEqual([]);
                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(2);
            });
        });

        describe('audio channel configuration', () => {
            function stereoAndSurroundManifest(stereo, surround) {
                return manifestOf([
                    adaptationSet([audioRepresentation({ AudioChannelConfiguration: [channels23003(stereo)] })]),
                    adaptationSet([audioRepresentation({ AudioChannelConfiguration: [channels23003(surround)] })])
                ]);
            }

            it('checks the codecs without channel count when filterAudioChannelConfiguration is disabled', async () => {
                const manifest = stereoAndSurroundManifest('2', '6');
                settings.update({ streaming: { capabilities: { filterAudioChannelConfiguration: false } } });
                supportCodecs((config) => config.channels === undefined);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(2);
                expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(1);
                expect(period(manifest).AdaptationSet[1].Representation).toHaveLength(1);
            });

            it('removes the AdaptationSet whose channel count is not supported', async () => {
                const manifest = stereoAndSurroundManifest(2, 6);
                settings.update({ streaming: { capabilities: { filterAudioChannelConfiguration: true } } });
                supportCodecs((config) => config.channels === 2);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(period(manifest).AdaptationSet[0].Representation[0].AudioChannelConfiguration[0].value).toBe(2);
            });

            it('checks the codec with undefined channel count when the Representation has no AudioChannelConfiguration', async () => {
                const manifest = manifestOf([adaptationSet([audioRepresentation()])]);
                settings.update({ streaming: { capabilities: { filterAudioChannelConfiguration: true } } });
                const check = supportCodecs((config) => 'channels' in config && config.channels === undefined);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(check).toHaveBeenCalledWith(expect.objectContaining({ channels: undefined }), 'audio');
                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(1);
            });

            it('checks the codec with the channel count of consistent channel configurations', async () => {
                const manifest = manifestOf([adaptationSet([audioRepresentation({
                    AudioChannelConfiguration: [channels23003(2), cicpChannels(2)]
                })])]);
                settings.update({ streaming: { capabilities: { filterAudioChannelConfiguration: true } } });
                const check = supportCodecs((config) => config.channels === 2);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(check).toHaveBeenCalledWith(expect.objectContaining({ channels: 2 }), 'audio');
                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(1);
            });

            it('checks the codec without channel count when the channel configurations are inconsistent', async () => {
                const manifest = manifestOf([adaptationSet([audioRepresentation({
                    codecs: 'mhm1.0x0C',
                    AudioChannelConfiguration: [cicpChannels(2), cicpChannels(0)]
                })])]);
                settings.update({ streaming: { capabilities: { filterAudioChannelConfiguration: true } } });
                const check = supportCodecs((config) => config.channels === null);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(check).toHaveBeenCalledWith(expect.objectContaining({ channels: null }), 'audio');
                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(1);
            });

            it('removes a Preselection whose channel count is not supported', async () => {
                const manifest = manifestOf([preselectionComponent('1'), preselectionComponent('2')], [
                    {
                        id: '10',
                        preselectionComponents: '1',
                        tagName: 'Preselection',
                        AudioChannelConfiguration: [cicpChannels(6)]
                    },
                    {
                        id: '11',
                        preselectionComponents: '2',
                        AudioChannelConfiguration: [cicpChannels(7)],
                        tagName: 'Preselection'
                    }
                ]);
                settings.update({ streaming: { capabilities: { filterAudioChannelConfiguration: true } } });
                // Accepts only the Preselection with 6 channels and the AdaptationSets without channel configuration
                supportCodecs((config) => config.channels === 6 || config.channels === undefined);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).Preselection.map(({ id }) => id)).toEqual(['10']);
                expect(period(manifest).AdaptationSet).toHaveLength(2);
                expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(1);
            });

            it('checks a Preselection without channel configuration with the channel count of its main AdaptationSet', async () => {
                const manifest = manifestOf([
                    preselectionComponent('1', { AudioChannelConfiguration: [cicpChannels(6)] }),
                    preselectionComponent('2', { AudioChannelConfiguration: [cicpChannels(2)] })
                ], [
                    { id: '10', preselectionComponents: '1', tagName: 'Preselection' },
                    {
                        id: '11',
                        preselectionComponents: '2',
                        AudioChannelConfiguration: [cicpChannels(7)],
                        tagName: 'Preselection'
                    }
                ]);
                settings.update({ streaming: { capabilities: { filterAudioChannelConfiguration: true } } });
                supportCodecs((config) => [2, 6].includes(config.channels));

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).Preselection.map(({ id }) => id)).toEqual(['10']);
                expect(period(manifest).AdaptationSet.map(({ id }) => id)).toEqual(['1', '2']);
            });

            it('removes the AdaptationSet and the Preselection whose channel counts are not supported', async () => {
                const manifest = manifestOf([
                    preselectionComponent('1', { AudioChannelConfiguration: [cicpChannels(7)] }),
                    preselectionComponent('2', { AudioChannelConfiguration: [cicpChannels(2)] })
                ], [
                    {
                        id: '10',
                        preselectionComponents: '1',
                        AudioChannelConfiguration: [cicpChannels(6)],
                        tagName: 'Preselection'
                    },
                    {
                        id: '11',
                        preselectionComponents: '2',
                        AudioChannelConfiguration: [cicpChannels(6)],
                        tagName: 'Preselection'
                    }
                ]);
                settings.update({ streaming: { capabilities: { filterAudioChannelConfiguration: true } } });
                supportCodecs((config) => [2, 6].includes(config.channels));

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).Preselection.map(({ id }) => id)).toEqual(['11']);
                expect(period(manifest).AdaptationSet.map(({ id }) => id)).toEqual(['2']);
            });
        });

        describe('video colorimetry and HDR metadata EssentialProperties', () => {
            beforeEach(() => {
                settings.update({
                    streaming: {
                        capabilities: { useMediaCapabilitiesApi: true, filterVideoColorimetryEssentialProperties: true }
                    }
                });
            });

            [
                ['01', '016', true],
                ['+1', '16.0', true],
                ['1junk', '16', false],
                ['1', '16junk', false],
                ['0x1', '16', false],
                ['1', '0x10', false],
                ['1.5', '16', false]
            ].forEach(([primaries, transfer, supported]) => {
                it(`${supported ? 'accepts' : 'rejects'} the CICP values ${primaries}/${transfer} of a parsed MPD`, async () => {
                    const parser = DashParser(context).create({ debug: new DebugMock() });
                    const manifest = parser.parse(`<MPD><Period><AdaptationSet mimeType="video/mp4">
                        <Representation mimeType="video/mp4" codecs="hvc1.2.4.L90.B0">
                            <EssentialProperty schemeIdUri="${COLOUR_PRIMARIES}" value="${primaries}"/>
                            <EssentialProperty schemeIdUri="${TRANSFER_CHARACTERISTICS}" value="${transfer}"/>
                        </Representation>
                    </AdaptationSet></Period></MPD>`);
                    const check = supportCodecs((config) => config.isSupported);

                    await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                    const testedConfig = check.mock.calls[0][0];
                    expect(testedConfig.isSupported).toBe(supported);
                    expect(period(manifest).AdaptationSet).toHaveLength(supported ? 1 : 0);
                    if (supported) {
                        expect(testedConfig.colorGamut).toBe('srgb');
                        expect(testedConfig.transferFunction).toBe('pq');
                    }
                });
            });

            [
                { primaries: '1', transfer: '1', colorGamut: 'srgb', transferFunction: 'srgb' },
                { primaries: '9', transfer: '16', colorGamut: 'rec2020', transferFunction: 'pq' }
            ].forEach(({ primaries, transfer, colorGamut, transferFunction }) => {
                it(`checks the codec with ${colorGamut} and ${transferFunction} for ColourPrimaries ${primaries} and TransferCharacteristics ${transfer}`, async () => {
                    const manifest = manifestOf([adaptationSet([videoRepresentation({
                        EssentialProperty: [
                            property(COLOUR_PRIMARIES, primaries),
                            property(TRANSFER_CHARACTERISTICS, transfer)
                        ]
                    })])]);
                    supportCodecs((config) => {
                        return config.colorGamut === colorGamut && config.transferFunction === transferFunction;
                    });

                    await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                    expect(period(manifest).AdaptationSet).toHaveLength(1);
                    expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(1);
                });
            });

            it('marks Representations with unknown ColourPrimaries or TransferCharacteristics values as not supported', async () => {
                const known = videoRepresentation({
                    EssentialProperty: [property(COLOUR_PRIMARIES, '1'), property(TRANSFER_CHARACTERISTICS, '1')]
                });
                const unspecifiedTransfer = videoRepresentation({
                    codecs: 'hvc1.2.4.L120.B0',
                    EssentialProperty: [property(TRANSFER_CHARACTERISTICS, '2')]
                });
                const manifest = manifestOf([adaptationSet([
                    known,
                    unspecifiedTransfer,
                    videoRepresentation({
                        codecs: 'hvc1.2.4.L120.B0',
                        EssentialProperty: [property(COLOUR_PRIMARIES, '1'), property(TRANSFER_CHARACTERISTICS, '99')]
                    }),
                    videoRepresentation({
                        codecs: 'hvc1.2.4.L120.B0',
                        EssentialProperty: [property(COLOUR_PRIMARIES, '99'), property(TRANSFER_CHARACTERISTICS, '1')]
                    })
                ])]);
                supportCodecs((config) => config.isSupported);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(period(manifest).AdaptationSet[0].Representation).toEqual([known, unspecifiedTransfer]);
            });

            it('removes the AdaptationSets whose ColourPrimaries or HDR metadata format is not supported', async () => {
                const supported = adaptationSet([videoRepresentation({
                    EssentialProperty: [property(COLOUR_PRIMARIES, '1'), property(HDR_METADATA_FORMAT, 'ST2094-10')]
                })]);
                const manifest = manifestOf([
                    supported,
                    adaptationSet([videoRepresentation({
                        EssentialProperty: [property(COLOUR_PRIMARIES, '99'), property(HDR_METADATA_FORMAT, 'ST2094-10')]
                    })]),
                    adaptationSet([videoRepresentation({
                        EssentialProperty: [property(COLOUR_PRIMARIES, '18'), property(HDR_METADATA_FORMAT, 'ST2094-40')]
                    })]),
                    adaptationSet([videoRepresentation({
                        EssentialProperty: [property(COLOUR_PRIMARIES, '1'), property(HDR_METADATA_FORMAT, 'ST2094-40')]
                    })])
                ]);
                settings.update({ streaming: { capabilities: { filterHDRMetadataFormatEssentialProperties: true } } });
                supportCodecs((config) => config.colorGamut === 'srgb' && config.hdrMetadataType === 'smpteSt2094-10');

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toEqual([supported]);
            });
        });

        describe('EssentialProperty values', () => {
            function thumbnailTile() {
                return [property(THUMBNAIL_TILE, 'somevalue')];
            }

            beforeEach(() => {
                settings.update({ streaming: { capabilities: { filterUnsupportedEssentialProperties: true } } });
            });

            it('does not check EssentialProperties when filterUnsupportedEssentialProperties is disabled', async () => {
                settings.update({ streaming: { capabilities: { filterUnsupportedEssentialProperties: false } } });
                const manifest = manifestOf([adaptationSet([
                    audioRepresentation({ EssentialProperty: thumbnailTile() }),
                    audioRepresentation({ EssentialProperty: thumbnailTile() })
                ])]);
                const check = supportEssentialProperties(false);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(check).not.toHaveBeenCalled();
                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(2);
            });

            it('keeps AdaptationSets and Representations whose EssentialProperties are supported', async () => {
                const fontDownload = property('urn:dvb:dash:fontdownload:2014', '1');
                const manifest = manifestOf([
                    adaptationSet([
                        audioRepresentation({ EssentialProperty: thumbnailTile() }),
                        audioRepresentation({ EssentialProperty: thumbnailTile() })
                    ]),
                    adaptationSet([{ mimeType: 'application/mp4', codecs: 'stpp.ttml.etd1|im1t', EssentialProperty: [fontDownload] }])
                ]);
                const check = supportEssentialProperties(true);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(check).toHaveBeenCalledWith(fontDownload);
                expect(period(manifest).AdaptationSet).toHaveLength(2);
                expect(period(manifest).AdaptationSet[0].Representation).toHaveLength(2);
                expect(period(manifest).AdaptationSet[1].Representation).toHaveLength(1);
            });

            it('removes an AdaptationSet when the EssentialProperty of all its Representations is not supported', async () => {
                const manifest = manifestOf([adaptationSet([
                    audioRepresentation({ EssentialProperty: thumbnailTile() }),
                    audioRepresentation({ EssentialProperty: thumbnailTile() })
                ])]);
                supportEssentialProperties(false);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(0);
            });

            it('removes an AdaptationSet whose own EssentialProperty is not supported', async () => {
                const manifest = manifestOf([adaptationSet(
                    [audioRepresentation(), audioRepresentation()],
                    { EssentialProperty: thumbnailTile() }
                )]);
                supportEssentialProperties(false);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(0);
            });

            it('removes only the Representation whose EssentialProperty is not supported', async () => {
                const withoutProperty = audioRepresentation();
                const manifest = manifestOf([adaptationSet([
                    audioRepresentation({ EssentialProperty: thumbnailTile() }),
                    withoutProperty
                ])]);
                supportEssentialProperties(false);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(period(manifest).AdaptationSet[0].Representation).toEqual([withoutProperty]);
            });
        });

        describe('custom filters', () => {
            let manifest;

            const atLeast720p = (representation) => representation.height >= 720;
            const atMost720pAsync = (representation) => Promise.resolve(representation.height <= 720);
            const alwaysRejects = () => Promise.reject('always rejected');

            function remainingHeights() {
                return period(manifest).AdaptationSet[0].Representation.map(({ height }) => height);
            }

            beforeEach(() => {
                manifest = manifestOf([adaptationSet([
                    { mimeType: 'video/mp4', height: 1080 },
                    { mimeType: 'video/mp4', height: 720 },
                    { mimeType: 'video/mp4', height: 480 }
                ])]);
            });

            it('keeps all Representations when no custom filter is registered', async () => {
                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(remainingHeights()).toEqual([1080, 720, 480]);
            });

            it('removes the Representations a custom filter returns false for', async () => {
                customParametersModel.registerCustomCapabilitiesFilter(atLeast720p);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(remainingHeights()).toEqual([1080, 720]);
            });

            it('removes the Representations a custom filter resolves false for', async () => {
                customParametersModel.registerCustomCapabilitiesFilter(atMost720pAsync);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(remainingHeights()).toEqual([720, 480]);
            });

            it('keeps only the Representations that all custom filters accept', async () => {
                customParametersModel.registerCustomCapabilitiesFilter(atMost720pAsync);
                customParametersModel.registerCustomCapabilitiesFilter(atLeast720p);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(remainingHeights()).toEqual([720]);
            });

            it('applies no custom filter when one of them rejects', async () => {
                customParametersModel.registerCustomCapabilitiesFilter(atLeast720p);
                customParametersModel.registerCustomCapabilitiesFilter(alwaysRejects);

                await capabilitiesFilter.filterUnsupportedFeatures(manifest);

                expect(period(manifest).AdaptationSet).toHaveLength(1);
                expect(remainingHeights()).toEqual([1080, 720, 480]);
            });
        });
    });
});
