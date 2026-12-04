import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import MssParser from '../../../../src/mss/parser/MssParser.js';
import BASE64 from '../../../../externals/base64.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import Settings from '../../../../src/core/Settings.js';
import DebugMock from '../../mocks/DebugMock.js';
import FileLoader from '../../helpers/FileLoader.js';

describe('MssParser', () => {
    const TIMESCALE = 10000000;
    const ts = (seconds) => Math.round(seconds * TIMESCALE);
    const AVC_CODEC_PRIVATE_DATA = '00000001674D401FE9808009360294141815000003000100000300329C91C31380' + '0000000168EFBC80';
    // KID as little-endian GUID bytes, as it is stored in the PlayReady header
    const KID_LE = [0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0x1F];
    const KID_BE = [0x13, 0x12, 0x11, 0x10, 0x15, 0x14, 0x17, 0x16, 0x18, 0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0x1F];
    let context;
    let settings;
    let manifestModel;

    function createUnderTest() {
        return MssParser(context).create({
            manifestModel,
            settings,
            debug: new DebugMock(),
            BASE64,
            constants: Constants
        });
    }

    async function parseFile(name) {
        const xml = await FileLoader.loadTextFile(`/data/mss/${name}`);
        return createUnderTest().parse(xml);
    }

    // chunks: [[t, d, r], ...] in seconds; a null t or d leaves the attribute out
    function chunks(list) {
        return list.map(([t, d, r]) => {
            const attributes = [
                t !== null && t !== undefined ? `t="${typeof t === 'string' ? t : ts(t)}"` : '',
                d !== null && d !== undefined ? `d="${ts(d)}"` : '',
                r ? `r="${r}"` : ''
            ].filter(Boolean).join(' ');
            return `<c ${attributes}/>`;
        }).join('');
    }

    function videoStream({ attributes = '', qualityLevel = '', content = chunks([[100, 2, 3]]) } = {}) {
        return `<StreamIndex Type="video" Url="QualityLevels({bitrate})/Fragments(video={start time})" ${attributes}>` +
            (qualityLevel || `<QualityLevel Index="0" Bitrate="3000000" FourCC="AVC1" MaxWidth="1280" MaxHeight="720"
                CodecPrivateData="${AVC_CODEC_PRIVATE_DATA}"/>`) +
            `${content}</StreamIndex>`;
    }

    function audioStream({ attributes = '', qualityLevel = '', content = chunks([[100, 2, 3]]) } = {}) {
        return `<StreamIndex Type="audio" Url="QualityLevels({bitrate})/Fragments(audio={start time})" ${attributes}>` +
            (qualityLevel ||
                '<QualityLevel Index="0" Bitrate="128000" FourCC="AACL" SamplingRate="48000" Channels="2" CodecPrivateData="1190"/>') +
            `${content}</StreamIndex>`;
    }

    function textStream({ subType = 'CAPT', content = chunks([[100, 2, 3]]) } = {}) {
        return `<StreamIndex Type="text" Subtype="${subType}" Url="QualityLevels({bitrate})/Fragments(text={start time})">` +
            `<QualityLevel Index="0" Bitrate="1000" FourCC="TTML"/>${content}</StreamIndex>`;
    }

    function manifestXml(attributes, ...streams) {
        return `<?xml version="1.0" encoding="UTF-8"?><SmoothStreamingMedia MajorVersion="2" MinorVersion="0" ${attributes}>` +
            `${streams.join('')}</SmoothStreamingMedia>`;
    }

    function parse(attributes, ...streams) {
        return createUnderTest().parse(manifestXml(attributes, ...streams));
    }

    function adaptationOfType(manifest, type) {
        return manifest.Period[0].AdaptationSet.find((adaptation) => adaptation.contentType === type);
    }

    function timeline(adaptation) {
        return adaptation.SegmentTemplate.SegmentTimeline.S;
    }

    // A PlayReady header object: Length (32 bits LE), record count (16 bits LE), records (type, length, value)
    function playReadyHeader(kid, { leadingRecord } = {}) {
        const wrmHeader = '<WRMHEADER xmlns="http://schemas.microsoft.com/DRM/2007/03/PlayReadyHeader" version="4.0.0.0">' +
            `<DATA><PROTECTINFO><KEYLEN>16</KEYLEN><ALGID>AESCTR</ALGID></PROTECTINFO><KID>${kid}</KID></DATA></WRMHEADER>`;
        const wrmBytes = [];
        for (let i = 0; i < wrmHeader.length; i++) {
            wrmBytes.push(wrmHeader.charCodeAt(i) & 0xFF, wrmHeader.charCodeAt(i) >> 8);
        }
        const records = (leadingRecord ? [leadingRecord] : []).concat([{ type: 1, value: wrmBytes }]);
        const length = records.reduce((sum, record) => sum + 4 + record.value.length, 6);
        const bytes = [length & 0xFF, (length >> 8) & 0xFF, 0, 0, records.length, 0];
        records.forEach(({ type, value }) => {
            bytes.push(type, 0, value.length & 0xFF, value.length >> 8, ...value);
        });
        return btoa(String.fromCharCode(...bytes));
    }

    function protection(header) {
        return `<Protection><ProtectionHeader SystemID="9a04f079-9840-4286-ab92-e65be0885f95">${header}</ProtectionHeader></Protection>`;
    }

    beforeEach(() => {
        context = {};
        settings = Settings(context).getInstance();
        manifestModel = { getValue: vi.fn(() => null) };
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    describe('parse', () => {
        it('maps each StreamIndex to an AdaptationSet and names its representations "<adaptation id>_<index>"', async () => {
            const manifest = await parseFile('manifest.xml');

            expect(manifest.protocol).toBe('MSS');
            const adaptations = manifest.Period[0].AdaptationSet;
            expect(adaptations.map((adaptation) => adaptation.contentType)).toEqual(['video', 'audio']);
            expect(adaptations.map((adaptation) => adaptation.Representation.length)).toEqual([6, 1]);
            adaptations.forEach((adaptation) => {
                expect(adaptation.id).toEqual(expect.any(String));
                expect(adaptation.id).not.toBe('');
                expect(adaptation.Representation.map((representation) => representation.id))
                    .toEqual(adaptation.Representation.map((representation, idx) => `${adaptation.id}_${idx}`));
            });
        });

        it('skips a video StreamIndex whose QualityLevel has no FourCC', async () => {
            const manifest = await parseFile('manifestFourCCError.xml');

            expect(manifest.protocol).toBe('MSS');
            expect(manifest.Period[0].AdaptationSet.map((adaptation) => adaptation.contentType)).toEqual(['audio']);
        });

        it('throws when the manifest is not well-formed XML', () => {
            const mssParser = createUnderTest();

            expect(() => mssParser.parse('<SmoothStreamingMedia')).toThrow('parsing the manifest failed');
        });

        it('returns null when the browser has no DOMParser', () => {
            vi.stubGlobal('DOMParser', undefined);
            const mssParser = createUnderTest();

            expect(mssParser.parse(manifestXml('Duration="60000000"', videoStream()))).toBeNull();
        });

        it('maps the CAPT subtype to the DASH role "main"', async () => {
            const manifest = await parseFile('manifestSubtype.xml');

            const captions = manifest.Period[0].AdaptationSet.filter((adaptation) => adaptation.subType === 'CAPT');
            expect(captions).toHaveLength(1);
            expect(captions[0].Role).toEqual([{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'main' }]);
        });
    });

    describe('getIron', () => {
        it('returns null', () => {
            expect(createUnderTest().getIron()).toBeNull();
        });
    });

    describe('VOD manifest', () => {
        it('maps the presentation properties of a static manifest', () => {
            const manifest = parse('Duration="60000000"', videoStream({ content: chunks([[0, 2, 3]]) }),
                audioStream({ content: chunks([[0, 2, 3]]) }));

            expect(manifest).toMatchObject({
                protocol: 'MSS',
                profiles: 'urn:mpeg:dash:profile:isoff-live:2011',
                type: 'static',
                timescale: TIMESCALE,
                minBufferTime: 2,
                ttmlTimeIsRelative: true,
                mediaPresentationDuration: 6
            });
            expect(manifest.timeShiftBufferDepth).toBeUndefined();
            expect(manifest.timestampOffset).toBeUndefined();
            expect(manifest.ContentProtection).toBeUndefined();
            expect(manifest.Period[0]).toMatchObject({ start: 0, duration: 6 });
        });

        it('uses the Duration attribute when it is shorter than the timelines and floors it to milliseconds', () => {
            const manifest = parse('Duration="40001234"', videoStream({ content: chunks([[0, 2, 3]]) }));

            expect(manifest.mediaPresentationDuration).toBe(4);
            expect(manifest.Period[0].duration).toBe(4);
        });

        it('maps the SegmentTemplate of a StreamIndex', () => {
            const manifest = parse('Duration="60000000"', videoStream());

            expect(adaptationOfType(manifest, 'video').SegmentTemplate).toMatchObject({
                media: 'QualityLevels($Bandwidth$)/Fragments(video=$Time$)',
                initialization: '$Bandwidth$',
                timescale: TIMESCALE,
                availabilityTimeOffset: 'INF'
            });
        });

        it('takes the timescale of the manifest and of the StreamIndex', () => {
            const manifest = parse('TimeScale="1000" Duration="6000"',
                videoStream({ content: '<c t="0" d="2000" r="3"/>' }),
                audioStream({ attributes: 'TimeScale="48000"', content: '<c t="0" d="96000" r="3"/>' }));

            expect(manifest.timescale).toBe(1000);
            expect(manifest.mediaPresentationDuration).toBe(6);
            expect(adaptationOfType(manifest, 'video').SegmentTemplate.timescale).toBe(1000);
            expect(adaptationOfType(manifest, 'audio').SegmentTemplate.timescale).toBe(48000);
            expect(adaptationOfType(manifest, 'audio').SegmentTemplate.SegmentTimeline.duration).toBe(6);
        });

        it('sets the minBufferTime to the duration of the first video segment', () => {
            const manifest = parse('Duration="600000000"', audioStream({ content: chunks([[0, 2, 30]]) }),
                videoStream({ content: chunks([[0, 4, 15]]) }));

            expect(manifest.minBufferTime).toBe(4);
        });

        it('sets an infinite DVR window for a seekable manifest with DVRWindowLength 0', () => {
            const manifest = parse('Duration="60000000" DVRWindowLength="0" CanSeek="TRUE"', videoStream());

            expect(manifest.type).toBe('static');
            expect(manifest.timeShiftBufferDepth).toBe(Infinity);
        });

        it('does not change the player settings', () => {
            const before = JSON.stringify(settings.get());

            parse('Duration="60000000"', videoStream());

            expect(JSON.stringify(settings.get())).toBe(before);
        });

        describe('timestamp offset (delinearized live content)', () => {
            it('rebases the timelines on the lowest audio/video start time and sets the period start', () => {
                const manifest = parse('Duration="60000000"',
                    videoStream({ content: chunks([[100.5, 2, 3]]) }),
                    audioStream({ content: chunks([[100, 2, 3]]) }),
                    textStream({ content: chunks([[99, 2]]) }));

                expect(manifest.timestampOffset).toBe(ts(100));
                expect(manifest.Period[0].start).toBe(0.5);
                const video = adaptationOfType(manifest, 'video');
                const audio = adaptationOfType(manifest, 'audio');
                const text = adaptationOfType(manifest, 'text');
                expect(timeline(video).map((segment) => [segment.t, segment.tManifest])).toEqual([
                    [ts(0.5), String(ts(100.5))], [ts(2.5), String(ts(102.5))], [ts(4.5), String(ts(104.5))]
                ]);
                expect(timeline(audio).map((segment) => segment.t)).toEqual([0, ts(2), ts(4)]);
                expect(timeline(text).map((segment) => [segment.t, segment.tManifest]))
                    .toEqual([[-ts(1), String(ts(99))]]);
                expect(video.SegmentTemplate.presentationTimeOffset).toBe(ts(0.5));
                expect(audio.SegmentTemplate.presentationTimeOffset).toBe(ts(0.5));
                expect(text.SegmentTemplate.presentationTimeOffset).toBeUndefined();
                expect(manifest.mediaPresentationDuration).toBe(6);
            });

            it('sets the presentationTimeOffset of each audio/video adaptation in StreamIndex order', () => {
                const manifest = parse('Duration="60000000"',
                    audioStream({ content: chunks([[100, 2, 3]]) }),
                    videoStream({ content: chunks([[100.5, 2, 3]]) }));

                // Current behaviour, not the intended one (#5282): the presentationTimeOffset depends on the
                // StreamIndex order. An audio StreamIndex before the video one keeps 0 while the period starts at
                // 0.5 s.
                expect(manifest.Period[0].start).toBe(0.5);
                expect(adaptationOfType(manifest, 'audio').SegmentTemplate.presentationTimeOffset).toBe(0);
                expect(adaptationOfType(manifest, 'video').SegmentTemplate.presentationTimeOffset).toBe(ts(0.5));
            });

            it('reuses the timestamp offset of the previous manifest (start-over reload)', () => {
                manifestModel.getValue.mockReturnValue({ timestampOffset: ts(90) });

                const manifest = parse('Duration="70000000"', videoStream({ content: chunks([[100, 2, 3]]) }));

                expect(manifest.timestampOffset).toBe(ts(90));
                expect(timeline(adaptationOfType(manifest, 'video'))[0].t).toBe(ts(10));
                expect(manifest.Period[0].start).toBe(10);
                expect(manifest.mediaPresentationDuration).toBe(7);
            });

            it('keeps the timelines when they start at 0', () => {
                const manifest = parse('Duration="60000000"', videoStream({ content: chunks([[0, 2, 3]]) }));

                expect(timeline(adaptationOfType(manifest, 'video'))[0]).toEqual({ t: 0, d: ts(2) });
                expect(adaptationOfType(manifest, 'video').SegmentTemplate.presentationTimeOffset).toBeUndefined();
            });

            it('keeps the exact original timestamp of segments above Number.MAX_SAFE_INTEGER', () => {
                const manifest = parse('Duration="60000000"', videoStream({
                    content: chunks([['92233720368547000000', 2, 2]])
                }));

                const segments = timeline(adaptationOfType(manifest, 'video'));
                expect(segments.map((segment) => segment.tManifest)).toEqual(['92233720368547000000', '92233720368567000000']);
                expect(segments[0].t).toBe(0);
                expect(manifest.timestampOffset).toBe(parseFloat('92233720368547000000'));
            });
        });
    });

    describe('segment timeline', () => {
        function parseTimeline(content, attributes = 'Duration="0" IsLive="TRUE"') {
            const manifest = parse(attributes, videoStream({ content }));
            return adaptationOfType(manifest, 'video').SegmentTemplate.SegmentTimeline;
        }

        it('repeats a chunk r times', () => {
            const segmentTimeline = parseTimeline(chunks([[100, 2, 3], [null, 3]]));

            expect(segmentTimeline.S).toEqual([
                { t: ts(100), d: ts(2) }, { t: ts(102), d: ts(2) }, { t: ts(104), d: ts(2) }, { t: ts(106), d: ts(3) }
            ]);
            expect(segmentTimeline.duration).toBe(9);
        });

        it('starts at 0 when the first chunk has no time', () => {
            const segmentTimeline = parseTimeline(chunks([[null, 2], [null, 2]]));

            expect(segmentTimeline.S).toEqual([{ t: 0, d: ts(2) }, { t: ts(2), d: ts(2) }]);
        });

        it('derives a missing duration from the time of the next chunk', () => {
            const segmentTimeline = parseTimeline(chunks([[100, null], [102.5, 2]]));

            expect(segmentTimeline.S).toEqual([{ t: ts(100), d: ts(2.5) }, { t: ts(102.5), d: ts(2) }]);
            expect(segmentTimeline.duration).toBe(4.5);
        });

        it('keeps timestamps above Number.MAX_SAFE_INTEGER as exact strings', () => {
            const segmentTimeline = parseTimeline(chunks([
                ['92233720368547000000', null],
                ['92233720368547020000', 2],
                [null, 2, 2]
            ]));

            expect(segmentTimeline.S.map((segment) => [segment.tManifest, segment.d])).toEqual([
                ['92233720368547000000', 20000],
                ['92233720368547020000', ts(2)],
                ['92233720368567020000', ts(2)],
                ['92233720368587020000', ts(2)]
            ]);
            expect(segmentTimeline.S[0].t).toBe(parseFloat('92233720368547000000'));
        });
    });

    describe('live manifest', () => {
        const LIVE = 'IsLive="TRUE" Duration="0"';
        // 20 video segments of 2 s => 40 s timeline
        const liveVideo = () => videoStream({ content: chunks([[1000, 2, 20]]) });

        it('maps a live manifest to a dynamic manifest', () => {
            const manifest = parse(`${LIVE} DVRWindowLength="${ts(30)}"`, liveVideo(), audioStream());

            expect(manifest).toMatchObject({
                type: 'dynamic',
                timeShiftBufferDepth: 30,
                mediaPresentationDuration: Infinity,
                refreshManifestOnSwitchTrack: true,
                doNotUpdateDVRWindowOnBufferUpdated: true,
                ignorePostponeTimePeriod: true,
                minBufferTime: 2
            });
            expect(manifest.availabilityStartTime.getTime()).toBe(0);
            expect(manifest.timestampOffset).toBeUndefined();
            expect(timeline(adaptationOfType(manifest, 'video'))[0].t).toBe(ts(1000));
            expect(manifest.Period[0]).toMatchObject({ start: 0, duration: Infinity });
        });

        [
            { value: 'true', type: 'dynamic' },
            { value: 'TRUE', type: 'dynamic' },
            { value: 'false', type: 'static' }
        ].forEach(({ value, type }) => {
            it(`maps IsLive="${value}" to the type ${type}`, () => {
                expect(parse(`IsLive="${value}" Duration="0"`, liveVideo()).type).toBe(type);
            });
        });

        [
            { description: 'the DVR window is omitted', attributes: '', timeShiftBufferDepth: Infinity },
            { description: 'the DVR window is 0', attributes: 'DVRWindowLength="0"', timeShiftBufferDepth: Infinity },
            { description: 'the DVR window is longer than the video timeline', attributes: `DVRWindowLength="${ts(60)}"`,
                timeShiftBufferDepth: 40 },
            { description: 'the DVR window is shorter than the video timeline', attributes: `DVRWindowLength="${ts(30)}"`,
                timeShiftBufferDepth: 30 }
        ].forEach(({ description, attributes, timeShiftBufferDepth }) => {
            it(`sets the timeShiftBufferDepth to ${timeShiftBufferDepth} s when ${description}`, () => {
                const manifest = parse(`${LIVE} ${attributes}`, liveVideo());

                expect(manifest.timeShiftBufferDepth).toBe(timeShiftBufferDepth);
            });
        });

        it('caps the minBufferTime to the DVR window', () => {
            const manifest = parse(`${LIVE} DVRWindowLength="${ts(1)}"`, liveVideo());

            expect(manifest.minBufferTime).toBe(1);
        });

        [
            {
                description: '4 segments by default',
                dvr: 30, delaySettings: {}, liveDelay: 8, bufferTime: 5
            },
            {
                description: 'the liveDelayFragmentCount setting',
                dvr: 30, delaySettings: { liveDelayFragmentCount: 3 }, liveDelay: 6, bufferTime: 3
            },
            {
                description: 'the liveDelay setting',
                dvr: 30, delaySettings: { liveDelay: 12 }, liveDelay: 12, bufferTime: 9
            },
            {
                description: 'the DVR window minus 10 s when the target delay is longer',
                dvr: 30, delaySettings: { liveDelay: 25 }, liveDelay: 20, bufferTime: 17
            },
            {
                description: 'half the DVR window when the DVR window is short',
                dvr: 8, delaySettings: {}, liveDelay: 4, bufferTime: 1
            },
            {
                description: 'the target delay when the DVR window is infinite',
                dvr: 0, delaySettings: { liveDelay: 100 }, liveDelay: 100, bufferTime: 97
            }
        ].forEach(({ description, dvr, delaySettings, liveDelay, bufferTime }) => {
            it(`sets the live delay to ${description} and the buffer time to the live delay minus 1.5 segments`, () => {
                settings.update({ streaming: { delay: delaySettings } });

                parse(`${LIVE} DVRWindowLength="${ts(dvr)}"`, liveVideo());

                expect(settings.get().streaming.delay.liveDelay).toBe(liveDelay);
                expect(settings.get().streaming.buffer).toMatchObject({
                    bufferTimeDefault: bufferTime,
                    bufferTimeAtTopQuality: bufferTime,
                    bufferTimeAtTopQualityLongForm: bufferTime
                });
                expect(settings.get().streaming.timeShiftBuffer.calcFromSegmentTimeline).toBe(true);
            });
        });

        it('restores the initial player settings on reset', () => {
            const initial = JSON.stringify(settings.get());
            const mssParser = createUnderTest();
            mssParser.parse(manifestXml(`${LIVE} DVRWindowLength="${ts(30)}"`, liveVideo()));
            expect(JSON.stringify(settings.get())).not.toBe(initial);

            mssParser.reset();

            expect(JSON.stringify(settings.get())).toBe(initial);
        });

        it('does not change the settings on reset of a parser that parsed no live manifest', () => {
            const updateSpy = vi.spyOn(settings, 'update');

            createUnderTest().reset();

            expect(updateSpy).not.toHaveBeenCalled();
        });

        describe('start-over (live manifest with a Duration)', () => {
            it('maps it to a static manifest whose DVR window is the initial duration', () => {
                const manifest = parse('IsLive="TRUE" Duration="600000000" DVRWindowLength="0"',
                    videoStream({ content: chunks([[1000, 2, 3]]) }),
                    audioStream({ content: chunks([[1000, 2, 3]]) }));

                expect(manifest.type).toBe('static');
                expect(manifest.timeShiftBufferDepth).toBe(60);
                expect(manifest.mediaPresentationDuration).toBe(6);
                expect(manifest.timestampOffset).toBe(ts(1000));
                expect(manifest.Period[0].start).toBe(0);
                expect(timeline(adaptationOfType(manifest, 'video')).map((segment) => [segment.t, segment.tManifest]))
                    .toEqual([[0, String(ts(1000))], [ts(2), String(ts(1002))], [ts(4), String(ts(1004))]]);
                expect(manifest.refreshManifestOnSwitchTrack).toBeUndefined();
                expect(settings.get().streaming.timeShiftBuffer.calcFromSegmentTimeline).toBe(false);
            });
        });
    });

    describe('protection', () => {
        function parseProtected(header) {
            return parse('Duration="60000000"', videoStream(), audioStream(), protection(header));
        }

        it('adds PlayReady and Widevine ContentProtection elements with the KID to each adaptation', () => {
            const header = playReadyHeader(btoa(String.fromCharCode(...KID_LE)));

            const manifest = parseProtected(header);

            expect(manifest.ContentProtection).toBeUndefined();
            manifest.Period[0].AdaptationSet.forEach((adaptation) => {
                const [playReady, widevine] = adaptation.ContentProtection;
                expect(playReady).toEqual({
                    schemeIdUri: `urn:uuid:${ProtectionConstants.PLAYREADY_UUID}`,
                    value: ProtectionConstants.PLAYREADY_KEYSTEM_STRING,
                    pro: { __text: header, __prefix: 'mspr' },
                    'cenc:default_KID': new Uint8Array(KID_BE)
                });
                expect(widevine).toMatchObject({
                    schemeIdUri: `urn:uuid:${ProtectionConstants.WIDEVINE_UUID}`,
                    value: ProtectionConstants.WIDEVINE_KEYSTEM_STRING,
                    'cenc:default_KID': new Uint8Array(KID_BE)
                });
            });
        });

        it('creates a Widevine pssh box with the KID', () => {
            const manifest = parseProtected(playReadyHeader(btoa(String.fromCharCode(...KID_LE))));

            const widevine = adaptationOfType(manifest, 'video').ContentProtection[1];
            expect(Array.from(BASE64.decodeArray(widevine.pssh.__text))).toEqual([
                0, 0, 0, 50, 0x70, 0x73, 0x73, 0x68, 0, 0, 0, 0, // size, 'pssh', version and flags
                0xED, 0xEF, 0x8B, 0xA9, 0x79, 0xD6, 0x4A, 0xCE, 0xA3, 0xC8, 0x27, 0xDC, 0xD5, 0x1D, 0x21, 0xED,
                0, 0, 0, 18, 0x12, 0x10, ...KID_BE
            ]);
        });

        it('removes line breaks from the protection header', () => {
            const header = playReadyHeader(btoa(String.fromCharCode(...KID_LE)));
            const headerWithBreaks = `${header.substring(0, 20)}\r\n${header.substring(20, 40)}\n${header.substring(40)}`;

            const manifest = parseProtected(headerWithBreaks);

            const playReady = adaptationOfType(manifest, 'video').ContentProtection[0];
            expect(playReady.pro.__text).toBe(header);
            expect(playReady['cenc:default_KID']).toEqual(new Uint8Array(KID_BE));
        });

        it('creates a Widevine ContentProtection without pssh when the header has no WRM header record', () => {
            const bytes = [10, 0, 0, 0, 1, 0, 3, 0, 0, 0];
            const header = btoa(String.fromCharCode(...bytes));

            const manifest = parseProtected(header);

            const [playReady, widevine] = adaptationOfType(manifest, 'video').ContentProtection;
            expect(playReady['cenc:default_KID']).toBeUndefined();
            expect(widevine.pssh).toBeUndefined();
            expect(widevine['cenc:default_KID']).toBeUndefined();
        });

        it('finds the WRM header record after another record', () => {
            const header = playReadyHeader(btoa(String.fromCharCode(...KID_LE)), {
                leadingRecord: { type: 3, value: [0xAA, 0xBB, 0xCC] }
            });

            const manifest = parseProtected(header);

            // Current behaviour, not the intended one (#5281): records before the WRM header record are not skipped by
            // their length, so a record of odd length hides the WRM header record and the KID is lost.
            expect(adaptationOfType(manifest, 'video').ContentProtection[0]['cenc:default_KID']).toBeUndefined();
        });
    });

    describe('adaptation sets', () => {
        [
            { attributes: 'Name="main-video" Language="fra"', id: 'main-video', lang: 'fra' },
            { attributes: 'Language="fra"', id: 'video_fra', lang: 'fra' },
            { attributes: '', id: 'video', lang: 'und' }
        ].forEach(({ attributes, id, lang }) => {
            it(`sets the id ${id} and the language ${lang} for the attributes [${attributes}]`, () => {
                const adaptation = adaptationOfType(parse('Duration="60000000"', videoStream({ attributes })), 'video');

                expect(adaptation.id).toBe(id);
                expect(adaptation.lang).toBe(lang);
            });
        });

        it('maps the StreamIndex attributes', () => {
            const manifest = parse('Duration="60000000"', videoStream({ attributes: 'MaxWidth="1920" MaxHeight="1080"' }));

            expect(adaptationOfType(manifest, 'video')).toMatchObject({
                contentType: 'video',
                mimeType: 'video/mp4',
                maxWidth: '1920',
                maxHeight: '1080',
                subType: null
            });
        });

        [
            { subType: 'CAPT', role: 'main', accessibility: undefined },
            { subType: 'SUBT', role: 'alternate', accessibility: undefined },
            { subType: 'DESC', role: 'main', accessibility: '2' },
            { subType: 'CHAP', role: undefined, accessibility: undefined }
        ].forEach(({ subType, role, accessibility }) => {
            it(`maps the subtype ${subType} to the role ${role} and the accessibility ${accessibility}`, () => {
                const manifest = parse('Duration="60000000"', textStream({ subType }));

                const text = adaptationOfType(manifest, 'text');
                expect(text.Role).toEqual(role ? [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: role }] : undefined);
                expect(text.Accessibility).toEqual(accessibility
                    ? [{ schemeIdUri: 'urn:tva:metadata:cs:AudioPurposeCS:2007', value: accessibility }]
                    : undefined);
            });
        });

        it('omits a StreamIndex without supported QualityLevel', () => {
            const manifest = parse('Duration="60000000"', videoStream(),
                videoStream({ attributes: 'Name="zoetrope" FourCC="JPEG"', qualityLevel: '<QualityLevel Index="0" Bitrate="0"/>' }));

            expect(manifest.Period[0].AdaptationSet.map((adaptation) => adaptation.id)).toEqual(['video']);
        });
    });

    describe('representations', () => {
        function parseRepresentation(stream) {
            const manifest = parse('Duration="60000000"', stream);
            return manifest.Period[0].AdaptationSet[0].Representation[0];
        }

        it('maps a video QualityLevel', () => {
            const representation = parseRepresentation(videoStream());

            expect(representation).toMatchObject({
                id: 'video_0',
                bandwidth: 3000000,
                width: 1280,
                height: 720,
                mimeType: 'video/mp4',
                codecs: 'avc1.4D401F',
                codecPrivateData: AVC_CODEC_PRIVATE_DATA
            });
            expect(representation.BaseURL).toBeUndefined();
        });

        it('shares the SegmentTemplate of the adaptation', () => {
            const manifest = parse('Duration="60000000"', videoStream());

            const adaptation = manifest.Period[0].AdaptationSet[0];
            expect(adaptation.Representation[0].SegmentTemplate).toBe(adaptation.SegmentTemplate);
        });

        it('uses the adaptation id as representation id when the QualityLevel has no Index', () => {
            const representation = parseRepresentation(videoStream({
                qualityLevel: `<QualityLevel Bitrate="1000" FourCC="H264" CodecPrivateData="${AVC_CODEC_PRIVATE_DATA}"/>`
            }));

            expect(representation.id).toBe('video');
            expect(representation.width).toBeUndefined();
            expect(representation.height).toBeUndefined();
        });

        it('takes the FourCC of the StreamIndex when the QualityLevel has none', () => {
            const representation = parseRepresentation(videoStream({
                attributes: 'FourCC="H264"',
                qualityLevel: `<QualityLevel Index="0" Bitrate="1000" FourCC="" CodecPrivateData="${AVC_CODEC_PRIVATE_DATA}"/>`
            }));

            expect(representation.codecs).toBe('avc1.4D401F');
        });

        it('builds the codecs string without profile when the codec private data has no SPS', () => {
            const representation = parseRepresentation(videoStream({
                qualityLevel: '<QualityLevel Index="0" Bitrate="1000" FourCC="AVC1" CodecPrivateData="0000000168EFBC80"/>'
            }));

            // Current behaviour, not the intended one (#5281): the codecs string is 'avc1.undefined'
            expect(representation.codecs).toBe('avc1.undefined');
        });

        it('maps the codec of a lower-case video FourCC', () => {
            const representation = parseRepresentation(videoStream({
                qualityLevel: `<QualityLevel Index="0" Bitrate="1000" FourCC="avc1" CodecPrivateData="${AVC_CODEC_PRIVATE_DATA}"/>`
            }));

            // Current behaviour, not the intended one (#5281): the supported-codec check ignores the case but the
            // mapping does not, so a lower-case avc1 FourCC falls through to the TTML branch and becomes 'stpp'.
            expect(representation.codecs).toBe('stpp');
        });

        [
            { fourCC: 'AACL', codecPrivateData: '1190', codecs: 'mp4a.40.2' },
            { fourCC: 'AACH', codecPrivateData: '2B118800', codecs: 'mp4a.40.5' },
            { fourCC: 'AACL', codecPrivateData: '2B118800', codecs: 'mp4a.40.5' }
        ].forEach(({ fourCC, codecPrivateData, codecs }) => {
            it(`maps the codecs ${codecs} for the FourCC ${fourCC} and the codec private data ${codecPrivateData}`, () => {
                const representation = parseRepresentation(audioStream({
                    qualityLevel: `<QualityLevel Index="0" Bitrate="128000" FourCC="${fourCC}" SamplingRate="24000"
                        Channels="2" CodecPrivateData="${codecPrivateData}"/>`
                }));

                expect(representation).toMatchObject({
                    codecs,
                    codecPrivateData,
                    audioSamplingRate: 24000,
                    audioChannels: 2,
                    mimeType: 'audio/mp4'
                });
            });
        });

        it('assumes AAC for an audio QualityLevel without FourCC', () => {
            const representation = parseRepresentation(audioStream({
                qualityLevel: '<QualityLevel Index="0" Bitrate="128000" SamplingRate="48000" Channels="2" CodecPrivateData="1190"/>'
            }));

            expect(representation.codecs).toBe('mp4a.40.2');
        });

        [
            { samplingRate: 48000, channels: 2, codecPrivateData: '1190' },
            { samplingRate: 44100, channels: 1, codecPrivateData: '1208' }
        ].forEach(({ samplingRate, channels, codecPrivateData }) => {
            it(`builds the AAC-LC codec private data ${codecPrivateData} for ${samplingRate} Hz and ${channels} channels`, () => {
                const representation = parseRepresentation(audioStream({
                    qualityLevel: `<QualityLevel Index="0" Bitrate="128000" FourCC="AACL" SamplingRate="${samplingRate}"
                        Channels="${channels}" CodecPrivateData=""/>`
                }));

                expect(representation.codecs).toBe('mp4a.40.2');
                expect(representation.codecPrivateData).toBe(codecPrivateData);
            });
        });

        // Intended values: 2B118800 for 24000 Hz, 29900800 for 48000 Hz
        [
            { samplingRate: 24000, codecPrivateData: '2B018800' },
            { samplingRate: 48000, codecPrivateData: '2980800' }
        ].forEach(({ samplingRate, codecPrivateData }) => {
            it(`builds the HE-AAC codec private data for ${samplingRate} Hz and 2 channels`, () => {
                const representation = parseRepresentation(audioStream({
                    qualityLevel: `<QualityLevel Index="0" Bitrate="64000" FourCC="AACH" SamplingRate="${samplingRate}"
                        Channels="2" CodecPrivateData=""/>`
                }));

                expect(representation.codecs).toBe('mp4a.40.5');
                // Current behaviour, not the intended one (#5281): the channel count is read from a missing property
                // (always 0) and the second 16-bit word is not zero-padded (see the intended values above).
                expect(representation.codecPrivateData).toBe(codecPrivateData);
            });
        });

        it('throws for a text QualityLevel without FourCC', () => {
            const mssParser = createUnderTest();
            const xml = manifestXml('Duration="60000000"', videoStream(),
                textStream().replace(' FourCC="TTML"', ''));

            // Current behaviour, not the intended one (#5281): only audio and video have a fallback for a missing
            // FourCC; for text toUpperCase() is called on null and the whole manifest fails to parse.
            expect(() => mssParser.parse(xml)).toThrow(TypeError);
        });

        it('throws for an AAC QualityLevel without CodecPrivateData attribute', () => {
            const mssParser = createUnderTest();
            const xml = manifestXml('Duration="60000000"', audioStream({
                qualityLevel: '<QualityLevel Index="0" Bitrate="128000" FourCC="AACL" SamplingRate="48000" Channels="2"/>'
            }));

            // Current behaviour, not the intended one (#5281): a missing attribute is not treated like an empty one
            // (which builds the codec private data); toString() on null throws.
            expect(() => mssParser.parse(xml)).toThrow(TypeError);
        });

        [
            { fourCC: 'TTML' },
            { fourCC: 'DFXP' }
        ].forEach(({ fourCC }) => {
            it(`maps the text FourCC ${fourCC} to the codecs stpp`, () => {
                const manifest = parse('Duration="60000000"', textStream().replace('FourCC="TTML"', `FourCC="${fourCC}"`));

                const representation = adaptationOfType(manifest, 'text').Representation[0];
                expect(representation.codecs).toBe('stpp');
                expect(representation.mimeType).toBe('application/mp4');
            });
        });
    });
});
