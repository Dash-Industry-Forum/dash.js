import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import TextSourceBuffer from '../../../../src/streaming/text/TextSourceBuffer.js';
import TTMLParser from '../../../../src/streaming/utils/TTMLParser.js';
import Errors from '../../../../src/core/errors/Errors.js';
import CustomTimeRanges from '../../../../src/streaming/utils/CustomTimeRanges.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import Settings from '../../../../src/core/Settings.js';
import BoxParser from '../../../../src/streaming/utils/BoxParser.js';
import EmbeddedTextHtmlRender from '../../../../src/streaming/text/EmbeddedTextHtmlRender.js';

const TIMESCALE = 1000;
const BASE_MEDIA_DECODE_TIME = 10000; // 10s in media (period-local) time
const SAMPLE_DURATION = 2000;
const TIMESTAMP_OFFSET = 100; // MSE offset for a later period

function u16(v) {
    return [(v >>> 8) & 0xFF, v & 0xFF];
}

function u32(v) {
    return [(v >>> 24) & 0xFF, (v >>> 16) & 0xFF, (v >>> 8) & 0xFF, v & 0xFF];
}

function stringToBytes(str) {
    return Array.from(str, c => c.charCodeAt(0));
}

function box(type, ...payloads) {
    const payload = [].concat(...payloads);
    return [...u32(8 + payload.length), ...stringToBytes(type), ...payload];
}

function fullBox(type, version, flags, ...payloads) {
    return box(type, [version, (flags >>> 16) & 0xFF, (flags >>> 8) & 0xFF, flags & 0xFF], ...payloads);
}

function createInitSegment(timescale = TIMESCALE) {
    const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(0), u16(0), u16(0));
    return new Uint8Array(box('moov', box('trak', box('mdia', mdhd)))).buffer;
}

// A media segment with one moof and one mdat. Every sample has a duration, its data and optionally a composition
// time offset (cto).
function createFragment({ sequenceNumber = 1, baseMediaDecodeTime = BASE_MEDIA_DECODE_TIME, samples }) {
    const hasCto = samples.some(sample => sample.cto !== undefined);

    function createMoof(dataOffset) {
        const tfhd = fullBox('tfhd', 0, 0, u32(1));
        const tfdt = fullBox('tfdt', 1, 0, u32(0), u32(baseMediaDecodeTime));
        const entries = samples.map(({ duration, data, cto }) => [
            ...u32(duration),
            ...u32(data.length),
            ...(hasCto ? u32(cto || 0) : [])
        ]);
        // trun flags: data-offset, sample-duration and sample-size present, optionally sample-composition-time-offset
        const trun = fullBox('trun', 0, 0x000301 | (hasCto ? 0x000800 : 0), u32(samples.length), u32(dataOffset), ...entries);
        return box('moof', fullBox('mfhd', 0, 0, u32(sequenceNumber)), box('traf', tfhd, tfdt, trun));
    }

    const moofSize = createMoof(0).length;
    const moof = createMoof(moofSize + 8); // sample data starts after the mdat header
    return new Uint8Array([...moof, ...box('mdat', ...samples.map(sample => sample.data))]).buffer;
}

// One sample at BASE_MEDIA_DECODE_TIME with SAMPLE_DURATION, carrying cueText in a vttc/payl box
function createMediaSegment(cueText) {
    return createFragment({
        samples: [{ duration: SAMPLE_DURATION, data: box('vttc', box('payl', stringToBytes(cueText))) }]
    });
}

// CEA-608 byte pairs of channel 1 of a field
const RCL = [0x14, 0x20]; // resume caption loading (pop-on)
const EOC = [0x14, 0x2F]; // end of caption: displays the loaded caption
const EDM = [0x14, 0x2C]; // erase displayed memory: ends the displayed caption

// A video sample with one H.264 SEI NAL unit that carries the CEA-608 byte pairs in the cc_data of the given field.
// field2Pairs adds byte pairs of field 2 to the same cc_data.
function createCea608Sample(pairs, field = 1, field2Pairs = []) {
    const triplets = [];
    for (let i = 0; i < pairs.length; i += 2) {
        triplets.push(field === 1 ? 0xFC : 0xFD, pairs[i], pairs[i + 1]);
    }
    for (let i = 0; i < field2Pairs.length; i += 2) {
        triplets.push(0xFD, field2Pairs[i], field2Pairs[i + 1]);
    }
    // ATSC A/53 user data: ITU-T T.35 country code, provider code, 'GA94', cc_data with process_cc_data_flag
    const userData = [0xB5, 0x00, 0x31, ...stringToBytes('GA94'), 0x03, 0x40 | (triplets.length / 3), 0xFF, ...triplets, 0xFF];
    const nalUnit = [0x06, 0x04, userData.length, ...userData, 0x80];
    return [...u32(nalUnit.length), ...nalUnit];
}

describe('TextSourceBuffer', () => {
    let context;
    let eventBus;
    let errHandler;

    function createUnderTest(overrides = {}) {
        return TextSourceBuffer(context).create({
            errHandler,
            ...overrides
        });
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        errHandler = { error: vi.fn() };
    });

    describe('append', () => {
        it('dispatches a parse error when the TTML data is invalid', () => {
            const textTracks = { addCaptions: vi.fn(), getCurrentTrackIdx: vi.fn(() => 0) };
            const textSourceBuffer = createUnderTest({ textTracks, ttmlParser: TTMLParser(context).getInstance() });

            textSourceBuffer.append(new ArrayBuffer(8), {
                representation: {
                    mediaInfo: {
                        type: 'text',
                        mimeType: 'application/ttml+xml',
                        codec: 'application/ttml+xml;codecs=\'undefined\''
                    }
                }
            });

            expect(errHandler.error).toHaveBeenLastCalledWith(
                expect.objectContaining({ code: Errors.TIMED_TEXT_ERROR_ID_PARSE_CODE })
            );
            expect(textTracks.addCaptions).not.toHaveBeenCalled();
        });

        describe('fragmented text', () => {
            it('applies the timestamp offset to the cues and the buffered range of fragmented WebVTT', () => {
                const mediaInfo = {
                    type: 'text',
                    mimeType: 'application/mp4',
                    codec: 'application/mp4;codecs="wvtt"'
                };
                const textTracks = { addCaptions: vi.fn(), getTextTrackInfos: () => [] };
                const buffer = createUnderTest({ textTracks });
                buffer.buffered = CustomTimeRanges(context).create();
                buffer.timestampOffset = TIMESTAMP_OFFSET;

                buffer.append(createInitSegment(), { segmentType: 'InitializationSegment', representation: { mediaInfo } });
                buffer.append(createMediaSegment('Hello'), { segmentType: 'MediaSegment', representation: { mediaInfo } });

                expect(textTracks.addCaptions).toHaveBeenCalledOnce();
                const [, timeOffset, captionArray] = textTracks.addCaptions.mock.calls[0];
                expect(timeOffset).toBe(TIMESTAMP_OFFSET);
                expect(captionArray).toHaveLength(1);
                expect(captionArray[0].data).toBe('Hello');
                expect(captionArray[0].start).toBe(BASE_MEDIA_DECODE_TIME / TIMESCALE);
                expect(captionArray[0].end).toBe((BASE_MEDIA_DECODE_TIME + SAMPLE_DURATION) / TIMESCALE);
                // Buffered range is in presentation time: timestampOffset + cts / timescale
                expect(buffer.buffered.start(0)).toBe(TIMESTAMP_OFFSET + BASE_MEDIA_DECODE_TIME / TIMESCALE);
                expect(buffer.buffered.end(0))
                    .toBe(TIMESTAMP_OFFSET + (BASE_MEDIA_DECODE_TIME + SAMPLE_DURATION) / TIMESCALE);
            });

            it('adds the cues to the text track of the current fragmented track', () => {
                const englishTrack = {
                    type: 'text',
                    id: 'eng',
                    index: 0,
                    lang: 'en',
                    isFragmented: true,
                    mimeType: 'application/mp4',
                    codec: 'application/mp4;codecs="wvtt"'
                };
                // A non fragmented track between the fragmented ones shifts the index of every
                // following fragmented track in the list of all text tracks
                const sideloadedTrack = {
                    type: 'text',
                    id: 'side',
                    index: 1,
                    lang: 'fr',
                    isFragmented: false,
                    mimeType: 'text/vtt'
                };
                const germanTrack = {
                    ...englishTrack,
                    id: 'deu',
                    index: 2,
                    lang: 'de'
                };
                const allTracks = [englishTrack, sideloadedTrack, germanTrack];
                const textTrackInfos = [];
                const textTracks = {
                    addCaptions: vi.fn(),
                    addTextTrackInfo: (info) => textTrackInfos.push(info),
                    getTextTrackInfos: () => textTrackInfos
                };
                const buffer = createUnderTest({
                    mediaController: {
                        getTracksFor: () => allTracks,
                        getCurrentTrackFor: () => germanTrack
                    },
                    streamInfo: { id: 'stream' },
                    textTracks
                });
                buffer.initialize();
                buffer.addMediaInfos('text', allTracks, {});
                const representation = { mediaInfo: germanTrack };

                buffer.append(createInitSegment(), { segmentType: 'InitializationSegment', representation });
                buffer.append(createMediaSegment('Hallo'), { segmentType: 'MediaSegment', representation });

                expect(textTracks.addCaptions.mock.calls.map(([idx]) => idx)).toEqual([2]);
            });

            it('keeps the cues of other segments when a fragmented STPP sample cannot be parsed', () => {
                const track = {
                    type: 'text',
                    id: 'eng',
                    index: 0,
                    isFragmented: true,
                    mimeType: 'application/mp4',
                    codec: 'application/mp4;codecs="stpp"'
                };
                const textTrackInfos = [];
                const textTracks = {
                    addCaptions: vi.fn(),
                    addTextTrackInfo: (info) => textTrackInfos.push(info),
                    getTextTrackInfos: () => textTrackInfos,
                    deleteCuesFromTrackIdx: vi.fn()
                };
                const buffer = createUnderTest({
                    manifestModel: { getValue: () => ({}) },
                    mediaController: {
                        getTracksFor: () => [track],
                        getCurrentTrackFor: () => track
                    },
                    streamInfo: { id: 'stream' },
                    textTracks,
                    ttmlParser: {
                        parse: () => {
                            throw new Error('invalid TTML');
                        }
                    }
                });
                buffer.initialize();
                buffer.addMediaInfos('text', [track], { removeExecutedRequestsBeforeTime: vi.fn() });
                // Cues of earlier segments are already parsed up to the start of the failing sample
                buffer.buffered.add(0, BASE_MEDIA_DECODE_TIME / TIMESCALE);
                const representation = { mediaInfo: track };

                buffer.append(createInitSegment(), { segmentType: 'InitializationSegment', representation });
                buffer.append(createMediaSegment('<tt'), { segmentType: 'MediaSegment', representation });

                expect(textTracks.deleteCuesFromTrackIdx).not.toHaveBeenCalled();
                expect(buffer.buffered.length).toBe(1);
                expect(buffer.buffered.start(0)).toBe(0);
                expect(buffer.buffered.end(0)).toBe(BASE_MEDIA_DECODE_TIME / TIMESCALE);
            });
        });
    });

    describe('remove', () => {
        let textTracks;
        let buffer;

        beforeEach(() => {
            textTracks = { deleteCuesFromTrackIdx: vi.fn() };
            buffer = createUnderTest({ textTracks });
            buffer.buffered = CustomTimeRanges(context).create();
        });

        it('deletes no cues when no range is given and nothing is buffered', () => {
            buffer.remove();

            expect(textTracks.deleteCuesFromTrackIdx).not.toHaveBeenCalled();
        });

        it('removes the range from the buffered ranges and deletes its cues', () => {
            buffer.buffered.add(0, 30);

            buffer.remove(0, 20);

            expect(buffer.buffered.start(0)).toBe(20);
            expect(buffer.buffered.end(0)).toBe(30);
            expect(textTracks.deleteCuesFromTrackIdx).toHaveBeenCalledOnce();
            expect(textTracks.deleteCuesFromTrackIdx).toHaveBeenCalledWith(expect.any(Number), 0, 20);
        });
    });

    describe('setCurrentFragmentedTrackIdx', () => {
        const sideloadedTrack = { id: 'side', isFragmented: false, isEmbedded: false };
        const firstTrack = { id: 'first', isFragmented: true, isEmbedded: false };
        const secondTrack = { id: 'second', isFragmented: true, isEmbedded: false };
        let textTracks;
        let buffer;

        beforeEach(() => {
            textTracks = {
                addTextTrackInfo: vi.fn(),
                getTextTrackInfos: () => [sideloadedTrack, firstTrack, secondTrack],
                deleteCuesFromTrackIdx: vi.fn()
            };
            buffer = createUnderTest({
                mediaController: {
                    getTracksFor: () => [firstTrack, secondTrack],
                    getCurrentTrackFor: () => firstTrack
                },
                streamInfo: { id: 'stream' },
                textTracks
            });
            buffer.initialize();
            buffer.addMediaInfos('text', [firstTrack, secondTrack], {});
        });

        it('deletes all cues of the previously loaded fragmented track when another track is loaded', () => {
            buffer.setCurrentFragmentedTrackIdx(1);

            expect(textTracks.deleteCuesFromTrackIdx).toHaveBeenCalledOnce();
            expect(textTracks.deleteCuesFromTrackIdx).toHaveBeenCalledWith(1);
        });

        it('keeps the cues when the loaded fragmented track is selected again', () => {
            buffer.setCurrentFragmentedTrackIdx(0);

            expect(textTracks.deleteCuesFromTrackIdx).not.toHaveBeenCalled();
        });
    });

    describe('embedded CEA-608 tracks on BUFFER_CLEARED', () => {
        const CURRENT_TIME = 20;
        const VIDEO_FILTER = { streamId: 'stream', mediaType: 'video' };
        let textTracks;

        function createWithEmbeddedTrack(isDynamic) {
            const buffer = createUnderTest({
                streamInfo: { id: 'stream', manifestInfo: { isDynamic } },
                videoModel: { getTime: () => CURRENT_TIME },
                textTracks
            });
            buffer.initialize();
            buffer.addEmbeddedTrack({ id: 'CC1' });
            return buffer;
        }

        beforeEach(() => {
            textTracks = {
                getTrackIdxForId: () => 0,
                deleteCuesFromTrackIdx: vi.fn()
            };
        });

        [
            {
                title: 'deletes the embedded cues when the video buffer of a dynamic stream is cleared',
                isDynamic: true, cleared: { from: 0, to: 10 }, deleted: [[0, 0, 10]]
            },
            {
                title: 'keeps the embedded cues when the video buffer of a static stream is cleared',
                isDynamic: false, cleared: { from: 0, to: 10 }, deleted: []
            },
            {
                title: 'deletes the embedded cues from the playhead on when the whole video buffer of a static stream ' +
                    'is replaced',
                isDynamic: false, cleared: { from: 0, to: 30 }, deleted: [[0, CURRENT_TIME, 30]]
            },
            {
                title: 'deletes the embedded cues when the video buffer of a static stream is cleared ahead of the ' +
                    'playhead',
                isDynamic: false, cleared: { from: 25, to: 30 }, deleted: [[0, 25, 30]]
            }
        ].forEach(({ title, isDynamic, cleared, deleted }) => {
            it(title, () => {
                createWithEmbeddedTrack(isDynamic);

                eventBus.trigger(Events.BUFFER_CLEARED, cleared, VIDEO_FILTER);

                expect(textTracks.deleteCuesFromTrackIdx.mock.calls).toEqual(deleted);
            });
        });

        it('keeps the embedded cues when the video buffer is cleared after the stream became static', () => {
            createWithEmbeddedTrack(true);

            eventBus.trigger(MediaPlayerEvents.DYNAMIC_TO_STATIC);
            eventBus.trigger(Events.BUFFER_CLEARED, { from: 0, to: 10 }, VIDEO_FILTER);

            expect(textTracks.deleteCuesFromTrackIdx).not.toHaveBeenCalled();
        });

        it('keeps the embedded cues when the audio or text buffer is cleared', () => {
            createWithEmbeddedTrack(true);

            eventBus.trigger(Events.BUFFER_CLEARED, { from: 0, to: 10 }, { streamId: 'stream', mediaType: 'audio' });
            eventBus.trigger(Events.BUFFER_CLEARED, { from: 0, to: 10 }, { streamId: 'stream', mediaType: 'text' });

            expect(textTracks.deleteCuesFromTrackIdx).not.toHaveBeenCalled();
        });
    });

    describe('getStreamId', () => {
        it('returns the id of the stream given in the config', () => {
            const buffer = createUnderTest({ streamInfo: { id: 'stream' } });

            expect(buffer.getStreamId()).toBe('stream');
        });
    });

    describe('addMediaInfos', () => {
        let textTracks;

        function createInitialized(overrides = {}) {
            const buffer = createUnderTest({
                streamInfo: { id: 'stream' },
                textTracks,
                mediaController: { getTracksFor: () => [], getCurrentTrackFor: () => null },
                ...overrides
            });
            buffer.initialize();
            return buffer;
        }

        function addedTrackInfos() {
            return textTracks.addTextTrackInfo.mock.calls.map(([info]) => info);
        }

        beforeEach(() => {
            textTracks = { addTextTrackInfo: vi.fn() };
        });

        it('adds a text track info with the properties of each media info', () => {
            const buffer = createInitialized();
            const mediaInfos = [
                { id: 'eng', index: 0, lang: 'en', mimeType: 'text/vtt', codec: 'text/vtt' },
                { id: 'deu', index: 1, lang: 'de', mimeType: 'text/vtt', codec: 'text/vtt' }
            ];

            buffer.addMediaInfos('text', mediaInfos, null);

            expect(addedTrackInfos()).toEqual([
                expect.objectContaining({ id: 'eng', lang: 'en', defaultTrack: true, isTTML: false, kind: 'captions' }),
                expect.objectContaining({ id: 'deu', lang: 'de', defaultTrack: false, isTTML: false, kind: 'captions' })
            ]);
        });

        [
            { title: 'subtitle', roles: [{ value: 'subtitle' }], kind: 'subtitles' },
            { title: 'forced-subtitle', roles: [{ value: 'forced-subtitle' }], kind: 'subtitles' },
            { title: 'caption', roles: [{ value: 'caption' }], kind: 'captions' },
            { title: 'an unknown role', roles: [{ value: 'main' }], kind: 'captions' },
            { title: 'an empty role list', roles: [], kind: 'captions' },
            { title: 'no roles', roles: undefined, kind: 'captions' }
        ].forEach(({ title, roles, kind }) => {
            it(`sets the kind ${kind} for ${title}`, () => {
                const buffer = createInitialized();

                buffer.addMediaInfos('text', [{ index: 0, roles, codec: 'text/vtt' }], null);

                expect(addedTrackInfos()[0].kind).toBe(kind);
            });
        });

        [
            { title: 'the codec is stpp', mediaInfo: { codec: 'application/mp4;codecs="stpp"' }, isTTML: true },
            { title: 'the MIME type is TTML', mediaInfo: { mimeType: 'application/ttml+xml' }, isTTML: true },
            { title: 'the codec is wvtt', mediaInfo: { codec: 'application/mp4;codecs="wvtt"' }, isTTML: false },
            { title: 'neither codec nor MIME type are given', mediaInfo: {}, isTTML: false }
        ].forEach(({ title, mediaInfo, isTTML }) => {
            it(`marks the track as ${isTTML ? '' : 'not '}TTML when ${title}`, () => {
                const buffer = createInitialized();

                buffer.addMediaInfos('text', [{ index: 0, ...mediaInfo }], null);

                expect(!!addedTrackInfos()[0].isTTML).toBe(isTTML);
            });
        });

        [
            {
                title: 'one embedded track: the CC track',
                embedded: ['CC1'],
                mediaInfos: [{ id: 'CC1', index: 101, isEmbedded: true }, { id: 'eng', index: 0 }, { id: 7, index: 1 }],
                defaults: [true, false, false]
            },
            {
                title: 'two embedded tracks: CC1',
                embedded: ['CC1', 'CC3'],
                mediaInfos: [
                    { id: 'CC3', index: 103, isEmbedded: true },
                    { id: 'CC1', index: 101, isEmbedded: true },
                    { id: 'eng', index: 0 }
                ],
                defaults: [false, true, false]
            }
        ].forEach(({ title, embedded, mediaInfos, defaults }) => {
            it(`marks the default track for ${title}`, () => {
                const buffer = createInitialized();
                embedded.forEach(id => buffer.addEmbeddedTrack({ id }));

                buffer.addMediaInfos('text', mediaInfos, null);

                expect(addedTrackInfos().map(info => info.defaultTrack)).toEqual(defaults);
            });
        });

        it('marks the first media info of all added ones as default when there are no embedded tracks', () => {
            const buffer = createInitialized();
            buffer.addMediaInfos('text', [{ id: 'a', index: 0 }], null);

            buffer.addMediaInfos('text', [{ id: 'b', index: 1 }], null);

            expect(addedTrackInfos().map(info => info.defaultTrack)).toEqual([true, false]);
        });

        it('stores the fragment model and the fragmented tracks for fragmented text', () => {
            const fragmented = { id: 'eng', index: 0, isFragmented: true };
            const sideloaded = { id: 'side', index: 1, isFragmented: false };
            const fragmentModel = { id: 'fragmentModel' };
            const videoModel = { id: 'videoModel' };
            const buffer = createInitialized({
                videoModel,
                mediaController: { getTracksFor: () => [fragmented, sideloaded], getCurrentTrackFor: () => fragmented }
            });

            buffer.addMediaInfos('text', [fragmented], fragmentModel);

            expect(buffer.getConfig()).toEqual({ fragmentModel, fragmentedTracks: [fragmented], videoModel });
            expect(buffer.buffered.length).toBe(0);
        });

        [
            { title: 'not fragmented', type: 'text', mediaInfo: { id: 'side', index: 0, isFragmented: false } },
            { title: 'embedded', type: 'text', mediaInfo: { id: 'CC1', index: 101, isFragmented: true, isEmbedded: true } },
            { title: 'not of type text', type: 'video', mediaInfo: { id: 'v', index: 0, isFragmented: true } }
        ].forEach(({ title, type, mediaInfo }) => {
            it(`stores no fragment model when the media info is ${title}`, () => {
                const buffer = createInitialized();

                buffer.addMediaInfos(type, [mediaInfo], { id: 'fragmentModel' });

                expect(buffer.getConfig().fragmentModel).toBeNull();
                expect(buffer.getConfig().fragmentedTracks).toEqual([]);
                expect(buffer.buffered).toBeUndefined();
            });
        });
    });

    describe('resetMediaInfos', () => {
        it('marks the first media info added afterwards as default', () => {
            const textTracks = { addTextTrackInfo: vi.fn() };
            const buffer = createUnderTest({ streamInfo: { id: 'stream' }, textTracks });
            buffer.initialize();
            buffer.addMediaInfos('text', [{ id: 'a', index: 0 }], null);

            buffer.resetMediaInfos();
            buffer.addMediaInfos('text', [{ id: 'b', index: 1 }], null);

            expect(textTracks.addTextTrackInfo.mock.calls.map(([info]) => info.defaultTrack)).toEqual([true, true]);
        });
    });

    describe('reset', () => {
        it('forgets the fragment model, the fragmented tracks and the media infos', () => {
            const track = { id: 'eng', index: 0, isFragmented: true };
            const textTracks = { addTextTrackInfo: vi.fn() };
            const buffer = createUnderTest({
                streamInfo: { id: 'stream' },
                textTracks,
                mediaController: { getTracksFor: () => [track], getCurrentTrackFor: () => track }
            });
            buffer.initialize();
            buffer.addMediaInfos('text', [track], { id: 'fragmentModel' });

            buffer.reset();

            expect(buffer.getConfig().fragmentModel).toBeNull();
            expect(buffer.getConfig().fragmentedTracks).toEqual([]);
            buffer.addMediaInfos('text', [{ id: 'side', index: 3 }], null);
            expect(textTracks.addTextTrackInfo)
                .toHaveBeenLastCalledWith(expect.objectContaining({ defaultTrack: true }));
        });
    });

    describe('append of non fragmented text', () => {
        const CONTENT = 'WEBVTT';
        const RESULT = [{ start: 0, end: 1, data: 'cue' }];
        let textTracks;
        let parsers;

        function appendText(buffer, codec, chunk = {}) {
            buffer.append(new TextEncoder().encode(CONTENT).buffer, {
                start: 10,
                end: 20,
                ...chunk,
                representation: { mediaInfo: { type: 'text', codec, mimeType: codec } }
            });
        }

        function createWithParsers(overrides = {}) {
            return createUnderTest({ textTracks, settings: Settings(context).getInstance(), ...parsers, ...overrides });
        }

        beforeEach(() => {
            textTracks = { addCaptions: vi.fn(), getCurrentTrackIdx: vi.fn(() => 2) };
            parsers = {
                vttParser: { parse: vi.fn(() => RESULT) },
                vttCustomRenderingParser: { parse: vi.fn(() => RESULT) },
                ttmlParser: { parse: vi.fn(() => RESULT) }
            };
        });

        [
            { title: 'WebVTT', codec: 'text/vtt', customRenderingEnabled: false, parser: 'vttParser' },
            {
                title: 'WebVTT with custom rendering',
                codec: 'text/vtt',
                customRenderingEnabled: true,
                parser: 'vttCustomRenderingParser'
            },
            { title: 'TTML', codec: 'application/ttml+xml', customRenderingEnabled: false, parser: 'ttmlParser' }
        ].forEach(({ title, codec, customRenderingEnabled, parser }) => {
            it(`parses ${title} with the ${parser} and adds the cues to the current track`, () => {
                Settings(context).getInstance().update({ streaming: { text: { webvtt: { customRenderingEnabled } } } });
                const buffer = createWithParsers();

                appendText(buffer, codec);

                expect(parsers[parser].parse).toHaveBeenCalledOnce();
                expect(parsers[parser].parse).toHaveBeenCalledWith(CONTENT, 0);
                Object.keys(parsers).filter(name => name !== parser)
                    .forEach(name => expect(parsers[name].parse).not.toHaveBeenCalled());
                expect(textTracks.addCaptions).toHaveBeenCalledWith(2, 0, RESULT);
                expect(errHandler.error).not.toHaveBeenCalled();
            });
        });

        it('parses WebVTT with the default parser when custom rendering is enabled without a custom parser', () => {
            Settings(context).getInstance()
                .update({ streaming: { text: { webvtt: { customRenderingEnabled: true } } } });
            const buffer = createWithParsers({ vttCustomRenderingParser: undefined });

            appendText(buffer, 'text/vtt');

            expect(parsers.vttParser.parse).toHaveBeenCalledOnce();
        });

        it('adds the time range of the chunk to the buffered ranges when there are buffered ranges', () => {
            const buffer = createWithParsers();
            buffer.buffered = CustomTimeRanges(context).create();

            appendText(buffer, 'text/vtt');

            expect(buffer.buffered.length).toBe(1);
            expect(buffer.buffered.start(0)).toBe(10);
            expect(buffer.buffered.end(0)).toBe(20);
        });

        it('dispatches a parse error with the content when no parser supports the codec', () => {
            const buffer = createWithParsers();

            appendText(buffer, 'text/plain');

            expect(errHandler.error).toHaveBeenCalledOnce();
            expect(errHandler.error).toHaveBeenCalledWith(expect.objectContaining({
                code: Errors.TIMED_TEXT_ERROR_ID_PARSE_CODE,
                data: CONTENT
            }));
            expect(textTracks.addCaptions).not.toHaveBeenCalled();
        });

        it('parses nothing and dispatches no error when neither codec nor MIME type are given', () => {
            const buffer = createWithParsers();

            appendText(buffer, '');

            Object.values(parsers).forEach(parser => expect(parser.parse).not.toHaveBeenCalled());
            expect(errHandler.error).not.toHaveBeenCalled();
        });
    });

    describe('append of fragmented text', () => {
        const STPP_TRACK = {
            type: 'text',
            id: 'eng',
            index: 0,
            isFragmented: true,
            mimeType: 'application/mp4',
            codec: 'application/mp4;codecs="stpp"'
        };
        const WVTT_TRACK = { ...STPP_TRACK, codec: 'application/mp4;codecs="wvtt"' };
        let textTracks;
        let fragmentModel;
        let manifest;
        let ttmlParser;
        let vttParser;

        function createFragmented(track) {
            const textTrackInfos = [];
            textTracks = {
                addCaptions: vi.fn(),
                addTextTrackInfo: (info) => textTrackInfos.push(info),
                getTextTrackInfos: () => textTrackInfos
            };
            const buffer = createUnderTest({
                manifestModel: { getValue: () => manifest },
                mediaController: { getTracksFor: () => [track], getCurrentTrackFor: () => track },
                streamInfo: { id: 'stream' },
                textTracks,
                ttmlParser,
                vttParser
            });
            buffer.initialize();
            buffer.addMediaInfos('text', [track], fragmentModel);
            return buffer;
        }

        function appendSegments(buffer, track, ...mediaSegments) {
            const representation = { mediaInfo: track };
            buffer.append(createInitSegment(), { segmentType: 'InitializationSegment', representation });
            mediaSegments.forEach(segment => buffer.append(segment, { segmentType: 'MediaSegment', representation }));
        }

        function createVttSegment(...boxes) {
            return createFragment({ samples: [{ duration: SAMPLE_DURATION, data: [].concat(...boxes) }] });
        }

        beforeEach(() => {
            fragmentModel = { removeExecutedRequestsBeforeTime: vi.fn() };
            manifest = {};
            ttmlParser = { parse: vi.fn(() => ['ttml cue']) };
            vttParser = { getCaptionStyles: vi.fn(() => ({ align: 'start' })) };
        });

        it('ignores media segments before the init segment', () => {
            const buffer = createFragmented(WVTT_TRACK);

            buffer.append(createMediaSegment('Hello'), { segmentType: 'MediaSegment', representation: { mediaInfo: WVTT_TRACK } });

            expect(textTracks.addCaptions).not.toHaveBeenCalled();
            expect(buffer.buffered.length).toBe(0);
        });

        it('parses every STPP sample with its times and adds the cues with the timestamp offset', () => {
            const buffer = createFragmented(STPP_TRACK);
            buffer.timestampOffset = TIMESTAMP_OFFSET;
            const segment = createFragment({
                samples: [
                    { duration: SAMPLE_DURATION, data: stringToBytes('<tt>1</tt>') },
                    { duration: SAMPLE_DURATION, data: stringToBytes('<tt>2</tt>') }
                ]
            });

            appendSegments(buffer, STPP_TRACK, segment);

            const start = BASE_MEDIA_DECODE_TIME / TIMESCALE;
            const duration = SAMPLE_DURATION / TIMESCALE;
            expect(ttmlParser.parse.mock.calls).toEqual([
                ['<tt>1</tt>', 0, start, start + duration, []],
                ['<tt>2</tt>', 0, start + duration, start + 2 * duration, []]
            ]);
            expect(textTracks.addCaptions.mock.calls).toEqual([
                [0, TIMESTAMP_OFFSET, ['ttml cue']],
                [0, TIMESTAMP_OFFSET, ['ttml cue']]
            ]);
            expect(buffer.buffered.start(0)).toBe(TIMESTAMP_OFFSET + start);
            expect(buffer.buffered.end(0)).toBe(TIMESTAMP_OFFSET + start + 2 * duration);
        });

        it('parses the samples of every segment', () => {
            const buffer = createFragmented(STPP_TRACK);

            appendSegments(buffer, STPP_TRACK,
                createFragment({ samples: [{ duration: SAMPLE_DURATION, data: stringToBytes('<tt>1</tt>') }] }),
                createFragment({
                    baseMediaDecodeTime: BASE_MEDIA_DECODE_TIME + SAMPLE_DURATION,
                    samples: [{ duration: SAMPLE_DURATION, data: stringToBytes('<tt>2</tt>') }]
                }));

            expect(ttmlParser.parse.mock.calls.map(([content]) => content)).toEqual(['<tt>1</tt>', '<tt>2</tt>']);
            expect(textTracks.addCaptions).toHaveBeenCalledTimes(2);
        });

        it('passes the sample time as offset to the TTML parser when the TTML times are relative (MSS)', () => {
            manifest = { ttmlTimeIsRelative: true };
            const buffer = createFragmented(STPP_TRACK);

            appendSegments(buffer, STPP_TRACK, createFragment({
                samples: [{ duration: SAMPLE_DURATION, data: stringToBytes('<tt/>') }]
            }));

            expect(ttmlParser.parse.mock.calls[0][1]).toBe(BASE_MEDIA_DECODE_TIME / TIMESCALE);
        });

        it('passes the subsamples after the first one as images to the TTML parser', () => {
            const buffer = createFragmented(STPP_TRACK);
            vi.spyOn(BoxParser(context).getInstance(), 'getSamplesInfo').mockReturnValue({
                sampleList: [
                    { cts: BASE_MEDIA_DECODE_TIME, duration: SAMPLE_DURATION, offset: 0, size: 13, subSizes: [5, 4, 4] }
                ]
            });

            appendSegments(buffer, STPP_TRACK, new Uint8Array(stringToBytes('<tt/>IMG1IMG2')).buffer);

            expect(ttmlParser.parse).toHaveBeenCalledWith('<tt/>', 0, 10, 12, ['IMG1', 'IMG2']);
        });

        it('drops the executed requests when a STPP sample cannot be parsed', () => {
            ttmlParser.parse.mockImplementation(() => {
                throw new Error('invalid TTML');
            });
            const buffer = createFragmented(STPP_TRACK);

            appendSegments(buffer, STPP_TRACK, createFragment({
                samples: [{ duration: SAMPLE_DURATION, data: stringToBytes('<tt') }]
            }));

            expect(fragmentModel.removeExecutedRequestsBeforeTime).toHaveBeenCalledOnce();
            expect(textTracks.addCaptions).not.toHaveBeenCalled();
            expect(buffer.buffered.length).toBe(0);
        });

        it('takes the styles of a WebVTT cue from its settings box', () => {
            const buffer = createFragmented(WVTT_TRACK);

            appendSegments(buffer, WVTT_TRACK, createVttSegment(
                box('vttc', box('sttg', stringToBytes('align:start line:10%')), box('payl', stringToBytes('Hello')))
            ));

            expect(vttParser.getCaptionStyles).toHaveBeenCalledWith(['align:start', 'line:10%']);
            expect(textTracks.addCaptions.mock.calls[0][2]).toEqual([{
                start: BASE_MEDIA_DECODE_TIME / TIMESCALE,
                end: (BASE_MEDIA_DECODE_TIME + SAMPLE_DURATION) / TIMESCALE,
                data: 'Hello',
                styles: { align: 'start' }
            }]);
        });

        it('keeps empty styles when the settings box of a WebVTT cue is empty', () => {
            const buffer = createFragmented(WVTT_TRACK);

            appendSegments(buffer, WVTT_TRACK, createVttSegment(
                box('vttc', box('sttg'), box('payl', stringToBytes('Hello')))
            ));

            expect(vttParser.getCaptionStyles).not.toHaveBeenCalled();
            expect(textTracks.addCaptions.mock.calls[0][2][0].styles).toEqual({});
        });

        it('keeps empty styles when the settings of a WebVTT cue cannot be parsed', () => {
            vttParser.getCaptionStyles.mockImplementation(() => {
                throw new Error('invalid settings');
            });
            const buffer = createFragmented(WVTT_TRACK);

            appendSegments(buffer, WVTT_TRACK, createVttSegment(
                box('vttc', box('sttg', stringToBytes('line:')), box('payl', stringToBytes('Hello')))
            ));

            expect(textTracks.addCaptions.mock.calls[0][2]).toEqual([expect.objectContaining({ data: 'Hello', styles: {} })]);
        });

        [
            { title: 'an empty WebVTT box', boxes: [box('vtte')] },
            { title: 'a WebVTT cue without payload', boxes: [box('vttc', box('sttg', stringToBytes('align:start')))] },
            { title: 'an unknown box', boxes: [box('free')] }
        ].forEach(({ title, boxes }) => {
            it(`adds no cues for a sample with ${title}`, () => {
                const buffer = createFragmented(WVTT_TRACK);

                appendSegments(buffer, WVTT_TRACK, createVttSegment(...boxes));

                expect(textTracks.addCaptions).not.toHaveBeenCalled();
                expect(buffer.buffered.length).toBe(1);
            });
        });

        it('adds the cues of all WebVTT cue boxes of a sample and skips the empty boxes', () => {
            const buffer = createFragmented(WVTT_TRACK);

            appendSegments(buffer, WVTT_TRACK, createVttSegment(
                box('vtte'),
                box('vttc', box('payl', stringToBytes('One'))),
                box('vttc', box('payl', stringToBytes('Two')))
            ));

            expect(textTracks.addCaptions).toHaveBeenCalledOnce();
            expect(textTracks.addCaptions.mock.calls[0][2].map(cue => cue.data)).toEqual(['One', 'Two']);
        });
    });

    describe('remove without range', () => {
        it('removes all buffered ranges and deletes their cues', () => {
            const textTracks = { deleteCuesFromTrackIdx: vi.fn() };
            const buffer = createUnderTest({ textTracks });
            buffer.buffered = CustomTimeRanges(context).create();
            buffer.buffered.add(0, 10);
            buffer.buffered.add(20, 30);

            buffer.remove();

            expect(buffer.buffered.length).toBe(0);
            expect(textTracks.deleteCuesFromTrackIdx).toHaveBeenCalledWith(-1, 0, 30);
        });
    });

    describe('setCurrentFragmentedTrackIdx without track ids', () => {
        it('finds the text track of the previously loaded fragmented track by its index', () => {
            const sideloadedTrack = { index: 5, isFragmented: false };
            const firstTrack = { index: 0, isFragmented: true };
            const secondTrack = { index: 1, isFragmented: true };
            const textTracks = {
                addTextTrackInfo: vi.fn(),
                getTextTrackInfos: () => [sideloadedTrack, firstTrack, secondTrack],
                deleteCuesFromTrackIdx: vi.fn()
            };
            const buffer = createUnderTest({
                mediaController: {
                    getTracksFor: () => [firstTrack, secondTrack],
                    getCurrentTrackFor: () => secondTrack
                },
                streamInfo: { id: 'stream' },
                textTracks
            });
            buffer.initialize();
            buffer.addMediaInfos('text', [firstTrack, secondTrack], {});

            buffer.setCurrentFragmentedTrackIdx(0);

            expect(textTracks.deleteCuesFromTrackIdx).toHaveBeenCalledWith(2);
        });

        it('deletes no cues when no fragmented track was loaded before', () => {
            const track = { index: 0, isFragmented: true };
            const textTracks = {
                addTextTrackInfo: vi.fn(),
                getTextTrackInfos: () => [track],
                deleteCuesFromTrackIdx: vi.fn()
            };
            const buffer = createUnderTest({
                mediaController: { getTracksFor: () => [track], getCurrentTrackFor: () => null },
                streamInfo: { id: 'stream' },
                textTracks
            });
            buffer.initialize();
            buffer.addMediaInfos('text', [track], {});

            buffer.setCurrentFragmentedTrackIdx(0);

            expect(textTracks.deleteCuesFromTrackIdx).not.toHaveBeenCalled();
        });
    });

    describe('initialize', () => {
        it('keeps the embedded tracks when it is called again', () => {
            const textTracks = { getTrackIdxForId: () => 3, deleteCuesFromTrackIdx: vi.fn() };
            const buffer = createUnderTest({ streamInfo: { id: 'stream', manifestInfo: { isDynamic: true } }, textTracks });
            buffer.initialize();
            buffer.addEmbeddedTrack({ id: 'CC1' });

            buffer.initialize();
            eventBus.trigger(Events.BUFFER_CLEARED, { from: 0, to: 10 }, { streamId: 'stream', mediaType: 'video' });

            expect(textTracks.deleteCuesFromTrackIdx.mock.calls).toEqual([[3, 0, 10]]);
        });
    });

    describe('abort', () => {
        it('keeps the buffered ranges', () => {
            const buffer = createUnderTest();
            buffer.buffered = CustomTimeRanges(context).create();
            buffer.buffered.add(0, 10);

            buffer.abort();

            expect(buffer.buffered.length).toBe(1);
        });
    });

    describe('addEmbeddedTrack', () => {
        let textTracks;

        function createDynamic() {
            const buffer = createUnderTest({ streamInfo: { id: 'stream', manifestInfo: { isDynamic: true } }, textTracks });
            buffer.initialize();
            return buffer;
        }

        function clearVideoBuffer() {
            eventBus.trigger(Events.BUFFER_CLEARED, { from: 0, to: 10 }, { streamId: 'stream', mediaType: 'video' });
        }

        beforeEach(() => {
            textTracks = {
                getTrackIdxForId: vi.fn(id => ({ CC1: 3, CC2: 5, CC3: 4, CC4: 6 })[id] ?? -1),
                deleteCuesFromTrackIdx: vi.fn(),
                deleteAllTextTracks: vi.fn()
            };
        });

        it('adds the CC1 and CC3 tracks once each', () => {
            const buffer = createDynamic();

            ['CC1', 'CC3', 'CC1'].forEach(id => buffer.addEmbeddedTrack({ id }));
            clearVideoBuffer();

            expect(textTracks.deleteCuesFromTrackIdx.mock.calls).toEqual([[3, 0, 10], [4, 0, 10]]);
        });

        [
            { title: 'the channels CC2 and CC4', mediaInfos: [{ id: 'CC2' }, { id: 'CC4' }] },
            { title: 'a missing media info', mediaInfos: [undefined] }
        ].forEach(({ title, mediaInfos }) => {
            it(`ignores ${title}`, () => {
                const buffer = createDynamic();

                mediaInfos.forEach(mediaInfo => buffer.addEmbeddedTrack(mediaInfo));
                clearVideoBuffer();

                expect(textTracks.deleteCuesFromTrackIdx).not.toHaveBeenCalled();
            });
        });

        it('ignores tracks that are added before initialize', () => {
            const buffer = createUnderTest({ streamInfo: { id: 'stream', manifestInfo: { isDynamic: true } }, textTracks });

            buffer.addEmbeddedTrack({ id: 'CC1' });
            buffer.initialize();
            clearVideoBuffer();

            expect(textTracks.deleteCuesFromTrackIdx).not.toHaveBeenCalled();
        });

        it('deletes no cues on BUFFER_CLEARED when the text track of the embedded track does not exist', () => {
            textTracks.getTrackIdxForId.mockReturnValue(-1);
            const buffer = createDynamic();
            buffer.addEmbeddedTrack({ id: 'CC1' });

            clearVideoBuffer();

            expect(textTracks.deleteCuesFromTrackIdx).not.toHaveBeenCalled();
        });
    });

    describe('embedded CEA-608 captions', () => {
        const PERIOD_START = 50;
        const VIDEO_REPRESENTATION = {
            id: 'v1',
            mediaInfo: { type: 'video', codec: 'video/mp4;codecs="avc1.4d401f"', embeddedCaptions: true }
        };
        const CAPTION_HI = [...RCL, ...stringToBytes('HI')];
        const CAPTION_OK = [...RCL, ...stringToBytes('OK')];
        let textTracks;
        let videoModel;
        let videoElement;
        let timelineConverter;

        function createWithEmbeddedTracks(ids = ['CC1'], overrides = {}) {
            const buffer = createUnderTest({
                streamInfo: { id: 'stream' },
                textTracks,
                videoModel,
                timelineConverter,
                ...overrides
            });
            buffer.initialize();
            ids.forEach(id => buffer.addEmbeddedTrack({ id }));
            return buffer;
        }

        function createChunk(bytes, segmentType, start, end, representation = VIDEO_REPRESENTATION) {
            return { bytes, segmentType, start, end, representation };
        }

        function appendChunk(buffer, chunk) {
            buffer.append(chunk.bytes, chunk);
        }

        // Loads the caption HI at 0 s and displays it at 1 s
        function createCaptionStart({ sequenceNumber = 1, field = 1 } = {}) {
            return createFragment({
                sequenceNumber,
                baseMediaDecodeTime: 0,
                samples: [
                    { duration: 1000, data: createCea608Sample(CAPTION_HI, field) },
                    { duration: 1000, data: createCea608Sample(EOC, field) }
                ]
            });
        }

        // Erases the displayed caption at 2 s
        function createCaptionEnd({ sequenceNumber = 2, field = 1 } = {}) {
            return createFragment({
                sequenceNumber,
                baseMediaDecodeTime: 2000,
                samples: [{ duration: 1000, data: createCea608Sample(EDM, field) }]
            });
        }

        // Appends the init segment and a caption that is displayed from 1 s to 2 s (media time)
        function appendCaption(buffer, { field = 1, endSequenceNumber = 2, endChunkStart = 2 } = {}) {
            appendChunk(buffer, createChunk(createInitSegment(), 'InitializationSegment'));
            appendChunk(buffer, createChunk(createCaptionStart({ field }), 'MediaSegment', 0, 2));
            appendChunk(buffer, createChunk(createCaptionEnd({ field, sequenceNumber: endSequenceNumber }),
                'MediaSegment', endChunkStart, endChunkStart + 1));
        }

        // The cue of the caption (HI by default) in presentation time, for its start and end in media time
        function expectedCaption(start, end, data = 'HI') {
            return [{ start: PERIOD_START + start, end: PERIOD_START + end, data, styles: {} }];
        }

        beforeEach(() => {
            textTracks = {
                getTrackIdxForId: vi.fn(id => ({ CC1: 3, CC3: 4 })[id] ?? -1),
                addCaptions: vi.fn(),
                deleteCuesFromTrackIdx: vi.fn(),
                deleteAllTextTracks: vi.fn()
            };
            videoElement = document.createElement('video');
            videoModel = { getTTMLRenderingDiv: () => null, getElement: () => videoElement, getTime: () => 0 };
            timelineConverter = { calcPresentationTimeFromMediaTime: vi.fn(time => PERIOD_START + time) };
        });

        it('adds a cue in presentation time for a caption that is displayed and erased', () => {
            const buffer = createWithEmbeddedTracks();

            appendCaption(buffer);

            expect(textTracks.addCaptions).toHaveBeenCalledOnce();
            expect(textTracks.addCaptions).toHaveBeenCalledWith(3, 0, expectedCaption(1, 2));
            expect(timelineConverter.calcPresentationTimeFromMediaTime).toHaveBeenCalledWith(1, VIDEO_REPRESENTATION);
        });

        it('adds the timestamp offset to the media time of the caption data', () => {
            const buffer = createWithEmbeddedTracks();
            buffer.timestampOffset = 10;

            appendCaption(buffer);

            expect(textTracks.addCaptions).toHaveBeenCalledWith(3, 0, expectedCaption(11, 12));
        });

        it('keeps the timescale of the first init segment', () => {
            const buffer = createWithEmbeddedTracks();
            appendChunk(buffer, createChunk(createInitSegment(), 'InitializationSegment'));
            appendChunk(buffer, createChunk(createInitSegment(90000), 'InitializationSegment'));

            appendChunk(buffer, createChunk(createCaptionStart(), 'MediaSegment', 0, 2));
            appendChunk(buffer, createChunk(createCaptionEnd(), 'MediaSegment', 2, 3));

            expect(textTracks.addCaptions).toHaveBeenCalledWith(3, 0, expectedCaption(1, 2));
        });

        [
            { field: 1, trackIdx: 3 },
            { field: 2, trackIdx: 4 }
        ].forEach(({ field, trackIdx }) => {
            it(`adds the captions of field ${field} to the text track ${trackIdx} when CC1 and CC3 are signaled`, () => {
                const buffer = createWithEmbeddedTracks(['CC1', 'CC3']);

                appendCaption(buffer, { field });

                expect(textTracks.addCaptions).toHaveBeenCalledOnce();
                expect(textTracks.addCaptions.mock.calls[0][0]).toBe(trackIdx);
            });
        });

        [
            { field: 1, calls: [4] },
            { field: 2, calls: [] }
        ].forEach(({ field, calls }) => {
            it(`adds the captions of field ${field} ${calls.length ? 'to the CC3 track' : 'nowhere'} when only CC3 is signaled`, () => {
                // Current behaviour, not the intended one (#5266): the parsers are assigned to the fields by the order
                // of the embedded tracks, not by their channel, so the only CC3 track shows the CC1 data of field 1
                const buffer = createWithEmbeddedTracks(['CC3']);

                appendCaption(buffer, { field });

                expect(textTracks.addCaptions.mock.calls.map(([idx]) => idx)).toEqual(calls);
            });
        });

        it('renders the caption screen as HTML when a TTML rendering div is set', () => {
            videoModel.getTTMLRenderingDiv = () => document.createElement('div');
            const htmlCaptions = [{ type: 'html', start: 0, end: 1 }];
            const renderedScreens = [];
            const htmlRender = EmbeddedTextHtmlRender(context).getInstance();
            // The parser reuses the screen object, so read its text while it is rendered
            const createHTMLCaptionsFromScreen = vi.spyOn(htmlRender, 'createHTMLCaptionsFromScreen')
                .mockImplementation((element, start, end, screen) => {
                    renderedScreens.push({ element, start, end, text: screen.getDisplayText() });
                    return htmlCaptions;
                });
            const buffer = createWithEmbeddedTracks();

            appendCaption(buffer);

            expect(createHTMLCaptionsFromScreen).toHaveBeenCalledOnce();
            expect(renderedScreens).toEqual([
                { element: videoElement, start: PERIOD_START + 1, end: PERIOD_START + 2, text: 'HI' }
            ]);
            expect(textTracks.addCaptions).toHaveBeenCalledWith(3, 0, htmlCaptions);
        });

        it('adds no cues when the HTML renderer returns no captions', () => {
            videoModel.getTTMLRenderingDiv = () => document.createElement('div');
            vi.spyOn(EmbeddedTextHtmlRender(context).getInstance(), 'createHTMLCaptionsFromScreen').mockReturnValue(null);
            const buffer = createWithEmbeddedTracks();

            appendCaption(buffer);

            expect(textTracks.addCaptions).not.toHaveBeenCalled();
        });

        it('ignores media segments before the init segment', () => {
            const buffer = createWithEmbeddedTracks();

            appendChunk(buffer, createChunk(createCaptionStart(), 'MediaSegment', 0, 2));
            appendChunk(buffer, createChunk(createCaptionEnd(), 'MediaSegment', 2, 3));

            expect(textTracks.addCaptions).not.toHaveBeenCalled();
            expect(timelineConverter.calcPresentationTimeFromMediaTime).not.toHaveBeenCalled();
        });

        it('adds no cues while the text track of the embedded track does not exist', () => {
            textTracks.getTrackIdxForId.mockReturnValue(-1);
            const buffer = createWithEmbeddedTracks();

            appendCaption(buffer);

            expect(textTracks.addCaptions).not.toHaveBeenCalled();
        });

        it('starts parsing with the first media segment after the text track was created', () => {
            textTracks.getTrackIdxForId.mockReturnValue(-1);
            const buffer = createWithEmbeddedTracks();
            appendChunk(buffer, createChunk(createInitSegment(), 'InitializationSegment'));
            appendChunk(buffer, createChunk(createCaptionEnd({ sequenceNumber: 1 }), 'MediaSegment', 0, 1));
            textTracks.getTrackIdxForId.mockReturnValue(3);

            appendChunk(buffer, createChunk(createCaptionStart({ sequenceNumber: 2 }), 'MediaSegment', 1, 3));
            appendChunk(buffer, createChunk(createCaptionEnd({ sequenceNumber: 3 }), 'MediaSegment', 3, 4));

            expect(textTracks.addCaptions).toHaveBeenCalledOnce();
            expect(textTracks.addCaptions.mock.calls[0][0]).toBe(3);
        });

        [
            { title: 'the next segment follows', endSequenceNumber: 2, endChunkStart: 2, added: true },
            { title: 'a segment is missing', endSequenceNumber: 3, endChunkStart: 2, added: false },
            { title: 'the next low latency chunk of the segment follows', endSequenceNumber: 1, endChunkStart: 2, added: true },
            { title: 'there is a gap before the next low latency chunk', endSequenceNumber: 1, endChunkStart: 4, added: false }
        ].forEach(({ title, endSequenceNumber, endChunkStart, added }) => {
            it(`${added ? 'keeps' : 'drops'} the displayed caption when ${title}`, () => {
                const buffer = createWithEmbeddedTracks();

                appendCaption(buffer, { endSequenceNumber, endChunkStart });

                expect(textTracks.addCaptions).toHaveBeenCalledTimes(added ? 1 : 0);
            });
        });

        it('adds no cues for a video chunk that is not fragmented ISOBMFF', () => {
            const buffer = createWithEmbeddedTracks();
            appendChunk(buffer, createChunk(createInitSegment(), 'InitializationSegment'));

            appendChunk(buffer, createChunk(new Uint8Array(box('mdat', createCea608Sample(EDM))).buffer, 'MediaSegment', 0, 1));

            expect(textTracks.addCaptions).not.toHaveBeenCalled();
            expect(timelineConverter.calcPresentationTimeFromMediaTime).not.toHaveBeenCalled();
        });

        it('parses the caption data of a segment in composition time order', () => {
            // Decode order: the sample that displays the caption comes before the sample that loads it
            const buffer = createWithEmbeddedTracks();
            const reordered = createFragment({
                sequenceNumber: 1,
                baseMediaDecodeTime: 0,
                samples: [
                    { duration: 1000, cto: 2000, data: createCea608Sample(EOC) },
                    { duration: 1000, cto: 0, data: createCea608Sample(CAPTION_HI) }
                ]
            });
            appendChunk(buffer, createChunk(createInitSegment(), 'InitializationSegment'));

            appendChunk(buffer, createChunk(reordered, 'MediaSegment', 0, 3));
            appendChunk(buffer, createChunk(createFragment({
                sequenceNumber: 2,
                baseMediaDecodeTime: 3000,
                samples: [{ duration: 1000, data: createCea608Sample(EDM) }]
            }), 'MediaSegment', 3, 4));

            expect(textTracks.addCaptions).toHaveBeenCalledWith(3, 0, expectedCaption(2, 3));
        });

        it('keeps the order in which caption data with the same composition time was received', () => {
            const buffer = createWithEmbeddedTracks();
            const sameTime = createFragment({
                sequenceNumber: 1,
                baseMediaDecodeTime: 0,
                samples: [
                    { duration: 1000, cto: 1000, data: createCea608Sample(CAPTION_HI) },
                    { duration: 1000, cto: 0, data: createCea608Sample(EOC) }
                ]
            });
            appendChunk(buffer, createChunk(createInitSegment(), 'InitializationSegment'));

            appendChunk(buffer, createChunk(sameTime, 'MediaSegment', 0, 2));
            appendChunk(buffer, createChunk(createCaptionEnd(), 'MediaSegment', 2, 3));

            expect(textTracks.addCaptions).toHaveBeenCalledOnce();
            expect(textTracks.addCaptions.mock.calls[0][2][0].data).toBe('HI');
        });

        it('adds the caption of each field of the same samples to the track of that field', () => {
            const buffer = createWithEmbeddedTracks(['CC1', 'CC3']);
            appendChunk(buffer, createChunk(createInitSegment(), 'InitializationSegment'));

            appendChunk(buffer, createChunk(createFragment({
                sequenceNumber: 1,
                baseMediaDecodeTime: 0,
                samples: [
                    { duration: 1000, data: createCea608Sample(CAPTION_HI, 1, CAPTION_OK) },
                    { duration: 1000, data: createCea608Sample(EOC, 1, EOC) }
                ]
            }), 'MediaSegment', 0, 2));
            appendChunk(buffer, createChunk(createFragment({
                sequenceNumber: 2,
                baseMediaDecodeTime: 2000,
                samples: [{ duration: 1000, data: createCea608Sample(EDM, 1, EDM) }]
            }), 'MediaSegment', 2, 3));

            expect(textTracks.addCaptions.mock.calls).toEqual([
                [3, 0, expectedCaption(1, 2, 'HI')],
                [4, 0, expectedCaption(1, 2, 'OK')]
            ]);
        });

        it('adds no cues when the init segment has no timescale', () => {
            const buffer = createWithEmbeddedTracks();
            appendChunk(buffer, createChunk(new Uint8Array(box('moov', box('trak'))).buffer, 'InitializationSegment'));

            appendChunk(buffer, createChunk(createCaptionStart(), 'MediaSegment', 0, 2));
            appendChunk(buffer, createChunk(createCaptionEnd(), 'MediaSegment', 2, 3));

            expect(textTracks.addCaptions).not.toHaveBeenCalled();
        });

        it('ignores video chunks that are neither init nor media segments', () => {
            const buffer = createWithEmbeddedTracks();
            appendChunk(buffer, createChunk(createInitSegment(), 'InitializationSegment'));

            appendChunk(buffer, createChunk(createCaptionStart(), 'IndexSegment', 0, 2));
            appendChunk(buffer, createChunk(createCaptionEnd(), 'IndexSegment', 2, 3));

            expect(timelineConverter.calcPresentationTimeFromMediaTime).not.toHaveBeenCalled();
        });

        describe('VIDEO_CHUNK_RECEIVED', () => {
            function triggerCaptionChunks(representation) {
                [
                    createChunk(createInitSegment(), 'InitializationSegment', 0, 0, representation),
                    createChunk(createCaptionStart(), 'MediaSegment', 0, 2, representation),
                    createChunk(createCaptionEnd(), 'MediaSegment', 2, 3, representation)
                ].forEach(chunk => eventBus.trigger(Events.VIDEO_CHUNK_RECEIVED, { chunk }));
            }

            it('parses the captions of video chunks with embedded captions', () => {
                createWithEmbeddedTracks();

                triggerCaptionChunks(VIDEO_REPRESENTATION);

                expect(textTracks.addCaptions).toHaveBeenCalledWith(3, 0, expectedCaption(1, 2));
            });

            it('ignores video chunks without embedded captions', () => {
                createWithEmbeddedTracks();

                triggerCaptionChunks({
                    ...VIDEO_REPRESENTATION,
                    mediaInfo: { ...VIDEO_REPRESENTATION.mediaInfo, embeddedCaptions: false }
                });

                expect(textTracks.addCaptions).not.toHaveBeenCalled();
            });

            it('does not parse video chunks after resetEmbedded', () => {
                const buffer = createWithEmbeddedTracks();
                const boxParser = BoxParser(context).getInstance();
                const getMediaTimescaleFromMoov = vi.spyOn(boxParser, 'getMediaTimescaleFromMoov');
                const getSamplesInfo = vi.spyOn(boxParser, 'getSamplesInfo');

                buffer.resetEmbedded();
                triggerCaptionChunks(VIDEO_REPRESENTATION);

                expect(getMediaTimescaleFromMoov).not.toHaveBeenCalled();
                expect(getSamplesInfo).not.toHaveBeenCalled();
                expect(textTracks.addCaptions).not.toHaveBeenCalled();
            });

            it('parses the captions of video chunks again after resetEmbedded and initialize', () => {
                const buffer = createWithEmbeddedTracks();
                buffer.resetEmbedded();

                buffer.initialize();
                buffer.addEmbeddedTrack({ id: 'CC1' });
                triggerCaptionChunks(VIDEO_REPRESENTATION);

                expect(textTracks.addCaptions).toHaveBeenCalledOnce();
            });
        });
    });

    describe('resetEmbedded', () => {
        it('deletes all text tracks', () => {
            const textTracks = { deleteAllTextTracks: vi.fn() };
            const buffer = createUnderTest({ streamInfo: { id: 'stream' }, textTracks });
            buffer.initialize();

            buffer.resetEmbedded();

            expect(textTracks.deleteAllTextTracks).toHaveBeenCalledOnce();
        });

        it('does not fail without text tracks', () => {
            const buffer = createUnderTest({ streamInfo: { id: 'stream' } });
            buffer.initialize();

            expect(() => buffer.resetEmbedded()).not.toThrow();
        });

        it('stops deleting embedded cues on BUFFER_CLEARED and stops handling DYNAMIC_TO_STATIC', () => {
            const textTracks = {
                deleteAllTextTracks: vi.fn(),
                getTrackIdxForId: () => 0,
                deleteCuesFromTrackIdx: vi.fn()
            };
            const buffer = createUnderTest({ streamInfo: { id: 'stream', manifestInfo: { isDynamic: true } }, textTracks });
            buffer.initialize();
            buffer.addEmbeddedTrack({ id: 'CC1' });

            buffer.resetEmbedded();
            eventBus.trigger(MediaPlayerEvents.DYNAMIC_TO_STATIC);
            eventBus.trigger(Events.BUFFER_CLEARED, { from: 0, to: 10 }, { streamId: 'stream', mediaType: 'video' });
            expect(textTracks.deleteCuesFromTrackIdx).not.toHaveBeenCalled();
            buffer.initialize();
            buffer.addEmbeddedTrack({ id: 'CC1' });
            eventBus.trigger(Events.BUFFER_CLEARED, { from: 0, to: 10 }, { streamId: 'stream', mediaType: 'video' });

            // The stream is still dynamic, so all cues of the cleared range are deleted
            expect(textTracks.deleteCuesFromTrackIdx).toHaveBeenCalledWith(0, 0, 10);
        });

        it('stops handling BUFFER_CLEARED of the video buffer', () => {
            const textTracks = {
                deleteAllTextTracks: vi.fn(),
                getTrackIdxForId: () => 0,
                deleteCuesFromTrackIdx: vi.fn()
            };
            // In a static stream the handler reads the playhead before it looks at the embedded tracks
            const videoModel = { getTime: vi.fn(() => 0) };
            const buffer = createUnderTest({
                streamInfo: { id: 'stream', manifestInfo: { isDynamic: false } },
                textTracks,
                videoModel
            });
            buffer.initialize();
            buffer.addEmbeddedTrack({ id: 'CC1' });

            buffer.resetEmbedded();
            eventBus.trigger(Events.BUFFER_CLEARED, { from: 0, to: 10 }, { streamId: 'stream', mediaType: 'video' });

            expect(videoModel.getTime).not.toHaveBeenCalled();
            expect(textTracks.deleteCuesFromTrackIdx).not.toHaveBeenCalled();
        });
    });
});
