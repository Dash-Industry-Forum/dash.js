import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import TextSourceBuffer from '../../../../src/streaming/text/TextSourceBuffer.js';
import TTMLParser from '../../../../src/streaming/utils/TTMLParser.js';
import Errors from '../../../../src/core/errors/Errors.js';
import CustomTimeRanges from '../../../../src/streaming/utils/CustomTimeRanges.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';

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

function createInitSegment() {
    const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(TIMESCALE), u32(0), u16(0), u16(0));
    return new Uint8Array(box('moov', box('trak', box('mdia', mdhd)))).buffer;
}

// One sample at BASE_MEDIA_DECODE_TIME with SAMPLE_DURATION, carrying cueText in a vttc/payl box
function createMediaSegment(cueText) {
    const vttc = box('vttc', box('payl', stringToBytes(cueText)));

    function createMoof(dataOffset) {
        const tfhd = fullBox('tfhd', 0, 0, u32(1));
        const tfdt = fullBox('tfdt', 1, 0, u32(0), u32(BASE_MEDIA_DECODE_TIME));
        // trun flags: data-offset, sample-duration and sample-size present
        const trun = fullBox('trun', 0, 0x000301, u32(1), u32(dataOffset), u32(SAMPLE_DURATION), u32(vttc.length));
        return box('moof', fullBox('mfhd', 0, 0, u32(1)), box('traf', tfhd, tfdt, trun));
    }

    const moofSize = createMoof(0).length;
    const moof = createMoof(moofSize + 8); // sample data starts after the mdat header
    return new Uint8Array([...moof, ...box('mdat', vttc)]).buffer;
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
});
