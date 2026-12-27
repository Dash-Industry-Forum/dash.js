import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ISOBoxer from 'codem-isoboxer';
import MssFragmentMoovProcessor from '../../../../src/mss/MssFragmentMoovProcessor.js';
import MssErrors from '../../../../src/mss/errors/MssErrors.js';
import Constants from '../../../../src/streaming/constants/Constants.js';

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
    const fourCC = (str) => str.split('').reduce((code, char) => (code << 8) | char.charCodeAt(0), 0) >>> 0;

    function createUnderTest(overrides = {}) {
        return MssFragmentMoovProcessor(context).create({
            protectionController,
            constants: Constants,
            ISOBoxer,
            ...overrides
        });
    }

    function createRepresentation({
        type = 'video',
        codecs = 'avc1.4D401F',
        codecPrivateData = nalus(SPS, PPS),
        contentProtection,
        periodDuration = 120,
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
            audioSamplingRate: 48000,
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
        return ISOBoxer.parseBuffer(moov);
    }

    function stsdEntry(isoFile) {
        return isoFile.fetch('stsd').entries[0];
    }

    // encv/enca: codem-isoboxer reads the codec configuration and the sinf box as one data field
    function parseSinf(data) {
        return ISOBoxer.parseBuffer(data.slice().buffer);
    }

    function createPsshBox(systemId, data) {
        const isoFile = ISOBoxer.createFile();
        const pssh = ISOBoxer.createFullBox('pssh', isoFile);
        pssh.SystemID = systemId;
        pssh.DataSize = data.length;
        pssh.Data = data;
        return isoFile.write();
    }

    function createFreeBox() {
        const isoFile = ISOBoxer.createFile();
        ISOBoxer.createBox('free', isoFile);
        return isoFile.write();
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
            const ftyp = generate().fetch('ftyp');

            expect(ftyp.major_brand).toBe('iso6');
            expect(ftyp.minor_version).toBe(1);
            expect(ftyp.compatible_brands).toEqual(['isom', 'iso6', 'msdh']);
        });

        it('writes the box structure of a video track', () => {
            const isoFile = generate();

            expect(isoFile.boxes.map((box) => box.type)).toEqual(['ftyp', 'moov']);
            expect(isoFile.fetch('moov').boxes.map((box) => box.type)).toEqual(['mvhd', 'trak', 'mvex']);
            expect(isoFile.fetch('minf').boxes.map((box) => box.type)).toEqual(['vmhd', 'dinf', 'stbl']);
            expect(isoFile.fetch('stbl').boxes.map((box) => box.type)).toEqual(['stts', 'stsc', 'stco', 'stsz', 'stsd']);
            expect(isoFile.fetch('dref').entries.map((entry) => [entry.type, entry.flags])).toEqual([['url ', 1]]);
        });

        it('writes the timescale, the period duration and the track id derived from the adaptation index', () => {
            const isoFile = generate({ adaptationIndex: 2, periodDuration: 120.5 });

            expect(isoFile.fetch('mvhd')).toMatchObject({
                version: 1,
                timescale: TIMESCALE,
                duration: 1205000000,
                next_track_ID: 4
            });
            expect(isoFile.fetch('tkhd')).toMatchObject({
                version: 1,
                flags: 7,
                track_ID: 3,
                duration: 1205000000,
                width: 1280,
                height: 720
            });
            expect(isoFile.fetch('mdhd')).toMatchObject({ version: 1, timescale: TIMESCALE, duration: 1205000000 });
            expect(isoFile.fetch('trex')).toMatchObject({ track_ID: 3, default_sample_description_index: 1 });
        });

        it('writes the duration of a live period (infinite duration)', () => {
            const isoFile = generate({ periodDuration: Infinity });

            // Current behaviour, not the intended one (#5283): the code sets 0xFFFFFFFFFFFFFFFF (all 1s) but that value
            // is not representable as a Number, so codem-isoboxer writes 0.
            expect(isoFile.fetch('mvhd').duration).toBe(0);
            expect(isoFile.fetch('tkhd').duration).toBe(0);
            expect(isoFile.fetch('mdhd').duration).toBe(0);
        });

        [
            { lang: undefined, expected: 'und' },
            { lang: 'fra', expected: 'fra' }
        ].forEach(({ lang, expected }) => {
            it(`writes the language ${expected} for the adaptation language ${lang}`, () => {
                expect(generate({ lang }).fetch('mdhd').language).toBe(expected);
            });
        });

        [
            { type: 'video', codecs: 'avc1.4D401F', handler: 'vide', mediaHeader: 'vmhd', entries: ['avc1'] },
            { type: 'audio', codecs: 'mp4a.40.2', handler: 'soun', mediaHeader: 'smhd', entries: ['mp4a'] },
            { type: 'text', codecs: 'stpp', handler: 'meta', mediaHeader: undefined, entries: [] }
        ].forEach(({ type, codecs, handler, mediaHeader, entries }) => {
            it(`writes the handler, media header and sample entries of a ${type} track`, () => {
                const isoFile = generate({ type, codecs, codecPrivateData: '1190' });

                expect(isoFile.fetch('hdlr').handler_type).toBe(handler);
                expect(isoFile.fetch('hdlr').name).toBe(`${type}_0`);
                expect(isoFile.fetch('minf').boxes.map((box) => box.type)).toEqual(
                    mediaHeader ? [mediaHeader, 'dinf', 'stbl'] : ['dinf', 'stbl']
                );
                expect(isoFile.fetch('stsd').entry_count).toBe(entries.length);
                expect(isoFile.fetch('stsd').entries.map((entry) => entry.type)).toEqual(entries);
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
                data_reference_index: 1,
                frame_count: 1,
                depth: 0x18
            });
            expect(Array.from(avc1.config)).toEqual([
                0, 0, 0, 27, 0x61, 0x76, 0x63, 0x43, // size, 'avcC'
                1, 0x4D, 0x40, 0x1F, // configurationVersion, profile, compatibility and level from the SPS
                0xFF, // lengthSizeMinusOne = 3
                0xE1, 0, 4, ...SPS, // 1 SPS
                1, 0, 4, ...PPS // 1 PPS
            ]);
        });

        it('writes an empty avcC box when the codec private data has no SPS and PPS', () => {
            const avc1 = stsdEntry(generate({ codecPrivateData: '' }));

            expect(Array.from(avc1.config)).toEqual([0, 0, 0, 15, 0x61, 0x76, 0x63, 0x43, 1, 0, 0, 0, 0xFF, 0xE0, 0]);
        });
    });

    describe('AAC sample entry', () => {
        it('writes the channel count and the esds box with the AudioSpecificConfig', () => {
            const mp4a = stsdEntry(generate({ type: 'audio', codecs: 'mp4a.40.2', codecPrivateData: '1190', adaptationIndex: 1 }));

            expect(mp4a).toMatchObject({ channelcount: 2, samplesize: 16, data_reference_index: 1 });
            expect(Array.from(mp4a.esds)).toEqual([
                0, 0, 0, 36, 0x65, 0x73, 0x64, 0x73, 0, 0, 0, 0, // size, 'esds', version and flags
                0x03, 22, 0, 2, 0, // ES_Descriptor, ES_ID = track id 2
                0x04, 17, 0x40, 0x15, 0xFF, 0xFF, 0xFF, // DecoderConfigDescriptor: AAC, audio stream
                0, 0x01, 0xF4, 0x00, 0, 0x01, 0xF4, 0x00, // max and average bitrate = 128000
                0x05, 2, 0x11, 0x90 // DecoderSpecificInfo = AudioSpecificConfig
            ]);
        });

        it('writes the sample rate', () => {
            const mp4a = stsdEntry(generate({ type: 'audio', codecs: 'mp4a.40.2', codecPrivateData: '1190' }));

            // Current behaviour, not the intended one (#5283): the sample rate is shifted by 16 bits before it is
            // written as a 16.16 fixed-point value, so the integer part overflows and the field is 0 instead of 48000.
            expect(mp4a.samplerate).toBe(0);
        });
    });

    describe('protected content', () => {
        function protectedContent(kid = new Uint8Array(KID)) {
            return [{ schemeIdUri: 'urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95', 'cenc:default_KID': kid }];
        }

        [
            { type: 'video', codecs: 'avc1.4D401F', entryType: 'encv', configField: 'config', format: 'avc1' },
            { type: 'audio', codecs: 'mp4a.40.2', entryType: 'enca', configField: 'esds', format: 'mp4a' }
        ].forEach(({ type, codecs, entryType, configField, format }) => {
            it(`writes an ${entryType} sample entry with a cenc sinf box for ${type}`, () => {
                const isoFile = generate({ type, codecs, codecPrivateData: '1190', contentProtection: protectedContent() });

                const entry = stsdEntry(isoFile);
                expect(entry.type).toBe(entryType);
                const sinf = parseSinf(entry[configField]);
                expect(sinf.fetch('sinf').boxes.map((box) => box.type)).toEqual(['frma', 'schm', 'schi']);
                expect(sinf.fetch('frma').data_format).toBe(fourCC(format));
                expect(sinf.fetch('schm')).toMatchObject({ scheme_type: fourCC('cenc'), scheme_version: 0x00010000 });
                expect(sinf.fetch('tenc')).toMatchObject({ default_IsEncrypted: 1, default_IV_size: 8, default_KID: KID });
            });
        });

        it('writes a zero default KID when the content protection has no KID', () => {
            const isoFile = generate({ contentProtection: protectedContent(null) });

            expect(parseSinf(stsdEntry(isoFile).config).fetch('tenc').default_KID).toEqual(new Array(16).fill(0));
        });

        it('writes a zero default KID when the content protection list is empty', () => {
            const isoFile = generate({ contentProtection: [] });

            expect(stsdEntry(isoFile).type).toBe('encv');
            expect(parseSinf(stsdEntry(isoFile).config).fetch('tenc').default_KID).toEqual(new Array(16).fill(0));
        });

        it('appends the pssh boxes of the supported key systems to the moov box', () => {
            const contentProtection = protectedContent();
            protectionController.getSupportedKeySystemMetadataFromContentProtection.mockReturnValue([
                { initData: createPsshBox(WIDEVINE_SYSTEM_ID, [0x12, 0x10]) },
                { initData: null },
                { initData: createFreeBox() }
            ]);

            const isoFile = generate({ contentProtection });

            expect(protectionController.getSupportedKeySystemMetadataFromContentProtection)
                .toHaveBeenCalledWith(contentProtection);
            expect(isoFile.fetch('moov').boxes.map((box) => box.type)).toEqual(['mvhd', 'trak', 'mvex', 'pssh']);
            expect(isoFile.fetch('pssh')).toMatchObject({ SystemID: WIDEVINE_SYSTEM_ID, DataSize: 2, Data: [0x12, 0x10] });
        });

        it('writes no pssh box without a protection controller', () => {
            const isoFile = generate({ contentProtection: protectedContent() }, { protectionController: undefined });

            expect(stsdEntry(isoFile).type).toBe('encv');
            expect(isoFile.fetch('pssh')).toBeNull();
        });

        it('does not query the protection controller for clear content', () => {
            const isoFile = generate();

            expect(stsdEntry(isoFile).type).toBe('avc1');
            expect(protectionController.getSupportedKeySystemMetadataFromContentProtection).not.toHaveBeenCalled();
        });
    });
});
