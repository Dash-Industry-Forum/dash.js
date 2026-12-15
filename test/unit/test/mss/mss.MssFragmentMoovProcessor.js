import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import { createDefaultWriterConfig, writeIsoBoxes } from '@svta/cml-iso-bmff';
import MssFragmentMoovProcessor from '../../../../src/mss/MssFragmentMoovProcessor.js';
import MssErrors from '../../../../src/mss/errors/MssErrors.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import { readBoxes } from '../../helpers/MssFragmentBuilder.js';

describe('MssFragmentMoovProcessor', () => {
    const TIMESCALE = 10000000;
    const SPS = [0x67, 0x4D, 0x40, 0x1F];
    const PPS = [0x68, 0xEF, 0xBC, 0x80];
    const SEI = [0x06, 0x05, 0x10];
    const KID = [0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0x1F];
    const WIDEVINE_SYSTEM_ID = [
        0xED, 0xEF, 0x8B, 0xA9, 0x79, 0xD6, 0x4A, 0xCE, 0xA3, 0xC8, 0x27, 0xDC, 0xD5, 0x1D, 0x21, 0xED
    ];
    let context;
    let protectionController;

    const toHex = (bytes) => bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
    const nalus = (...units) => units.map((unit) => '00000001' + toHex(unit)).join('');

    function createUnderTest(overrides = {}) {
        return MssFragmentMoovProcessor(context).create({
            protectionController,
            constants: Constants,
            ...overrides
        });
    }

    function createRepresentation({
        type = 'video',
        codecs = 'avc1.4D401F',
        codecPrivateData = nalus(SPS, PPS),
        contentProtection,
        periodDuration = 120,
        audioSamplingRate = 48000,
        lang,
        adaptationIndex = 0
    } = {}) {
        const AdaptationSet = [];
        AdaptationSet[adaptationIndex] = {
            SegmentTemplate: { timescale: TIMESCALE },
            ContentProtection: contentProtection
        };
        return {
            id: `${type}_0`,
            codecs,
            codecPrivateData,
            width: 1280,
            height: 720,
            audioChannels: 2,
            audioSamplingRate,
            bandwidth: 128000,
            adaptation: {
                type,
                lang,
                index: adaptationIndex,
                period: { index: 0, duration: periodDuration, mpd: { manifest: { Period: [{ AdaptationSet }] } } }
            }
        };
    }

    function generate(representationOptions, overrides) {
        const moov = createUnderTest(overrides).generateMoov(createRepresentation(representationOptions));
        return readBoxes(moov);
    }

    function stsdEntry(init) {
        return init.find('stsd').boxes[0];
    }

    function writeBox(box) {
        return writeIsoBoxes([box], createDefaultWriterConfig()).buffer;
    }

    function createPsshBox(systemId, data) {
        return writeBox({
            type: 'pssh',
            version: 0,
            flags: 0,
            systemId: new Uint8Array(systemId),
            kid: [],
            data: new Uint8Array(data)
        });
    }

    function createFreeBox() {
        return writeBox({ type: 'free', data: new Uint8Array(0) });
    }

    beforeEach(() => {
        context = {};
        protectionController = { getSupportedKeySystemMetadataFromContentProtection: vi.fn(() => []) };
    });

    describe('generateMoov', () => {
        [
            { description: 'no representation', rep: undefined },
            { description: 'a representation without adaptation', rep: { id: 'video_0' } }
        ].forEach(({ description, rep }) => {
            it(`returns undefined for ${description}`, () => {
                expect(createUnderTest().generateMoov(rep)).toBeUndefined();
            });
        });

        it('writes an ftyp box with the iso6 brand', () => {
            expect(generate().find('ftyp')).toEqual({
                type: 'ftyp',
                majorBrand: 'iso6',
                minorVersion: 1,
                compatibleBrands: ['isom', 'iso6', 'msdh']
            });
        });

        it('writes the box structure of a video track', () => {
            const init = generate();

            expect(init.boxes.map((box) => box.type)).toEqual(['ftyp', 'moov']);
            expect(init.childTypes('moov')).toEqual(['mvhd', 'trak', 'mvex']);
            expect(init.childTypes('trak')).toEqual(['tkhd', 'mdia']);
            expect(init.childTypes('mdia')).toEqual(['mdhd', 'hdlr', 'minf']);
            expect(init.childTypes('minf')).toEqual(['vmhd', 'dinf', 'stbl']);
            expect(init.childTypes('stbl')).toEqual(['stts', 'stsc', 'stco', 'stsz', 'stsd']);
            expect(init.find('dref').boxes.map((entry) => [entry.type, entry.flags])).toEqual([['url ', 1]]);
        });

        it('writes the timescale, the period duration and the track id derived from the adaptation index', () => {
            const init = generate({ adaptationIndex: 2, periodDuration: 120.5 });

            expect(init.find('mvhd')).toMatchObject({
                version: 1,
                timescale: TIMESCALE,
                duration: 1205000000,
                nextTrackId: 4
            });
            expect(init.find('tkhd')).toMatchObject({
                version: 1,
                flags: 7,
                trackId: 3,
                duration: 1205000000,
                width: 1280,
                height: 720
            });
            expect(init.find('mdhd')).toMatchObject({ version: 1, timescale: TIMESCALE, duration: 1205000000 });
            expect(init.find('trex')).toMatchObject({ trackId: 3, defaultSampleDescriptionIndex: 1 });
        });

        it('writes the duration of a live period (infinite duration)', () => {
            const init = generate({ periodDuration: Infinity });

            // Current behaviour, not the intended one (#5283): the duration of a live period is written as 0, not as
            // 0xFFFFFFFFFFFFFFFF (all 1s).
            expect(init.find('mvhd').duration).toBe(0);
            expect(init.find('tkhd').duration).toBe(0);
            expect(init.find('mdhd').duration).toBe(0);
        });

        [
            { lang: undefined, expected: 'und' },
            { lang: 'fra', expected: 'fra' },
            { lang: 'fr', expected: 'und' },
            { lang: 'FRA', expected: 'und' }
        ].forEach(({ lang, expected }) => {
            it(`writes the language ${expected} for the adaptation language ${lang}`, () => {
                expect(generate({ lang }).find('mdhd').language).toBe(expected);
            });
        });

        [
            { type: 'video', codecs: 'avc1.4D401F', handler: 'vide', mediaHeader: 'vmhd', entries: ['avc1'] },
            { type: 'audio', codecs: 'mp4a.40.2', handler: 'soun', mediaHeader: 'smhd', entries: ['mp4a'] },
            { type: 'text', codecs: 'stpp', handler: 'meta', mediaHeader: undefined, entries: [] }
        ].forEach(({ type, codecs, handler, mediaHeader, entries }) => {
            it(`writes the handler, media header and sample entries of a ${type} track`, () => {
                const init = generate({ type, codecs, codecPrivateData: '1190' });

                expect(init.find('hdlr')).toMatchObject({ handlerType: handler, name: `${type}_0` });
                expect(init.childTypes('minf')).toEqual(mediaHeader ? [mediaHeader, 'dinf', 'stbl'] : ['dinf', 'stbl']);
                expect(init.childTypes('stsd')).toEqual(entries);
            });
        });

        [
            { type: 'audio', codecs: 'mp7a.40.2', codec: 'mp7a' },
            { type: 'video', codecs: 'hev1.1.6.L93.B0', codec: 'hev1' }
        ].forEach(({ type, codecs, codec }) => {
            it(`throws MSS_UNSUPPORTED_CODEC with the codec ${codec}`, () => {
                const moovProcessor = createUnderTest();

                expect(() => moovProcessor.generateMoov(createRepresentation({ type, codecs }))).toThrow(
                    expect.objectContaining({
                        code: MssErrors.MSS_UNSUPPORTED_CODEC_CODE,
                        message: MssErrors.MSS_UNSUPPORTED_CODEC_MESSAGE,
                        data: { codec }
                    })
                );
            });
        });
    });

    describe('AVC sample entry', () => {
        it('writes the avcC box with the SPS and PPS of the codec private data', () => {
            const avc1 = stsdEntry(generate({ codecPrivateData: nalus(SEI, SPS, PPS) }));

            expect(avc1).toMatchObject({
                width: 1280,
                height: 720,
                dataReferenceIndex: 1,
                frameCount: 1,
                depth: 0x18
            });
            expect(avc1.boxes).toHaveLength(1);
            expect(Array.from(avc1.boxes[0].bytes)).toEqual([
                0, 0, 0, 27, 0x61, 0x76, 0x63, 0x43, // size, 'avcC'
                1, 0x4D, 0x40, 0x1F, // configurationVersion, profile, compatibility and level from the SPS
                0xFF, // lengthSizeMinusOne = 3
                0xE1, 0, 4, ...SPS, // 1 SPS
                1, 0, 4, ...PPS // 1 PPS
            ]);
        });

        it('writes an empty avcC box when the codec private data has no SPS and PPS', () => {
            const avc1 = stsdEntry(generate({ codecPrivateData: '' }));

            expect(Array.from(avc1.boxes[0].bytes)).toEqual([
                0, 0, 0, 15, 0x61, 0x76, 0x63, 0x43, // size, 'avcC'
                1, 0, 0, 0, 0xFF, 0xE0, 0 // no SPS and no PPS
            ]);
        });
    });

    describe('AAC sample entry', () => {
        it('writes the channel count and the esds box with the AudioSpecificConfig', () => {
            const mp4a = stsdEntry(generate({ type: 'audio', codecs: 'mp4a.40.2', codecPrivateData: '1190', adaptationIndex: 1 }));

            expect(mp4a).toMatchObject({ channelCount: 2, sampleSize: 16, dataReferenceIndex: 1 });
            expect(mp4a.boxes).toHaveLength(1);
            expect(Array.from(mp4a.boxes[0].bytes)).toEqual([
                0, 0, 0, 36, 0x65, 0x73, 0x64, 0x73, 0, 0, 0, 0, // size, 'esds', version and flags
                0x03, 22, 0, 2, 0, // ES_Descriptor, ES_ID = track id 2
                0x04, 17, 0x40, 0x15, 0xFF, 0xFF, 0xFF, // DecoderConfigDescriptor: AAC, audio stream
                0, 0x01, 0xF4, 0x00, 0, 0x01, 0xF4, 0x00, // max and average bitrate = 128000
                0x05, 2, 0x11, 0x90 // DecoderSpecificInfo = AudioSpecificConfig
            ]);
        });

        [
            { audioSamplingRate: 48000, expected: 48000 },
            { audioSamplingRate: 65535, expected: 65535 },
            { audioSamplingRate: 65536, expected: 0 },
            { audioSamplingRate: 96000, expected: 0 },
            { audioSamplingRate: NaN, expected: 0 },
            { audioSamplingRate: null, expected: 0 }
        ].forEach(({ audioSamplingRate, expected }) => {
            it(`writes the sample rate ${expected} for the sampling rate ${audioSamplingRate}`, () => {
                const mp4a = stsdEntry(generate({
                    type: 'audio',
                    codecs: 'mp4a.40.2',
                    codecPrivateData: '1190',
                    audioSamplingRate
                }));

                expect(mp4a.sampleRate).toBe(expected);
            });
        });

        it('writes the sample rate in the sample entry of protected audio', () => {
            const enca = stsdEntry(generate({
                type: 'audio',
                codecs: 'mp4a.40.2',
                codecPrivateData: '1190',
                contentProtection: [{ schemeIdUri: 'urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95' }]
            }));

            expect(enca).toMatchObject({ type: 'enca', sampleRate: 48000 });
        });
    });

    describe('protected content', () => {
        function protectedContent(kid = new Uint8Array(KID)) {
            return [{ schemeIdUri: 'urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95', 'cenc:default_KID': kid }];
        }

        [
            { type: 'video', codecs: 'avc1.4D401F', entryType: 'encv', configType: 'avcC', format: 'avc1' },
            { type: 'audio', codecs: 'mp4a.40.2', entryType: 'enca', configType: 'esds', format: 'mp4a' }
        ].forEach(({ type, codecs, entryType, configType, format }) => {
            it(`writes an ${entryType} sample entry with a cenc sinf box for ${type}`, () => {
                const init = generate({ type, codecs, codecPrivateData: '1190', contentProtection: protectedContent() });

                const entry = stsdEntry(init);
                expect(entry.type).toBe(entryType);
                expect(entry.boxes.map((box) => box.type)).toEqual([configType, 'sinf']);
                expect(init.childTypes('sinf')).toEqual(['frma', 'schm', 'schi']);
                expect(init.find('frma').dataFormat).toBe(format);
                expect(init.find('schm')).toMatchObject({ schemeType: 'cenc', schemeVersion: 0x00010000 });
                expect(init.find('tenc')).toMatchObject({ defaultIsProtected: 1, defaultPerSampleIvSize: 8 });
                expect(Array.from(init.find('tenc').defaultKid)).toEqual(KID);
            });
        });

        it('writes a zero default KID when the content protection has no KID', () => {
            const init = generate({ contentProtection: protectedContent(null) });

            expect(Array.from(init.find('tenc').defaultKid)).toEqual(new Array(16).fill(0));
        });

        it('writes a zero default KID when the content protection list is empty', () => {
            const init = generate({ contentProtection: [] });

            expect(stsdEntry(init).type).toBe('encv');
            expect(Array.from(init.find('tenc').defaultKid)).toEqual(new Array(16).fill(0));
        });

        it('appends the pssh boxes of the supported key systems to the moov box', () => {
            const contentProtection = protectedContent();
            protectionController.getSupportedKeySystemMetadataFromContentProtection.mockReturnValue([
                { initData: createPsshBox(WIDEVINE_SYSTEM_ID, [0x12, 0x10]) },
                { initData: null },
                { initData: createFreeBox() }
            ]);

            const init = generate({ contentProtection });

            expect(protectionController.getSupportedKeySystemMetadataFromContentProtection)
                .toHaveBeenCalledWith(contentProtection);
            expect(init.childTypes('moov')).toEqual(['mvhd', 'trak', 'mvex', 'pssh']);
            const pssh = init.find('pssh');
            expect(Array.from(pssh.systemId)).toEqual(WIDEVINE_SYSTEM_ID);
            expect(Array.from(pssh.data)).toEqual([0x12, 0x10]);
        });

        it('writes no pssh box without a protection controller', () => {
            const init = generate({ contentProtection: protectedContent() }, { protectionController: undefined });

            expect(stsdEntry(init).type).toBe('encv');
            expect(init.find('pssh')).toBeNull();
        });

        it('does not query the protection controller for clear content', () => {
            const init = generate();

            expect(stsdEntry(init).type).toBe('avc1');
            expect(protectionController.getSupportedKeySystemMetadataFromContentProtection).not.toHaveBeenCalled();
        });
    });
});
