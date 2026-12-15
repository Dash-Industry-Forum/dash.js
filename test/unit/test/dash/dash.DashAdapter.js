import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import DashAdapter from '../../../../src/dash/DashAdapter.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import DescriptorType from '../../../../src/dash/vo/DescriptorType.js';
import Event from '../../../../src/dash/vo/Event.js';
import VoHelper from '../../helpers/VOHelper.js';
import PatchHelper from '../../helpers/PatchHelper.js';
import DashManifestModel from '../../../../src/dash/models/DashManifestModel.js';
import PatchManifestModel from '../../../../src/dash/models/PatchManifestModel.js';
import Settings from '../../../../src/core/Settings.js';
import Debug from '../../../../src/core/Debug.js';
import MediaInfo from '../../../../src/dash/vo/MediaInfo.js';
import Representation from '../../../../src/dash/vo/Representation.js';

describe('DashAdapter', () => {
    const STREAM_INFO = { id: 'defaultId_0', index: 0 };
    const voHelper = new VoHelper();
    let context;

    function createUnderTest(config = { constants: Constants, errHandler: { error: vi.fn() }, cea608parser: {} }) {
        const dashAdapter = DashAdapter(context).getInstance();
        if (config) {
            dashAdapter.setConfig(config);
        }
        return dashAdapter;
    }

    function createManifest(adaptationSets, periodProperties = {}) {
        return {
            loadedTime: new Date(),
            mediaPresentationDuration: 10,
            Period: [{ ...periodProperties, AdaptationSet: adaptationSets }]
        };
    }

    function createAudioManifest() {
        return createManifest([
            {
                id: undefined,
                mimeType: Constants.AUDIO,
                lang: 'eng',
                Role: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'main' }]
            },
            {
                id: undefined,
                mimeType: Constants.AUDIO,
                lang: 'deu',
                Role: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'main' }]
            }
        ]);
    }

    function createVideoWithEmbeddedSubtitlesManifest() {
        return createManifest([
            {
                id: 0,
                mimeType: Constants.VIDEO,
                Accessibility: [{ schemeIdUri: 'urn:scte:dash:cc:cea-608:2015', value: 'CC1=eng;CC3=swe' }]
            },
            { id: 1, mimeType: Constants.VIDEO }
        ]);
    }

    function createRepresentationsWithDescriptors(descriptorName, valuesPerRepresentation) {
        return valuesPerRepresentation.map(({ id, bandwidth, values }) => {
            const representation = { id, bandwidth };
            if (values) {
                representation[descriptorName] = values.map((value) => ({ schemeIdUri: 'test:scheme', value }));
            }
            return representation;
        });
    }

    function createTwoPeriodManifest() {
        return {
            loadedTime: new Date(),
            mediaPresentationDuration: 10,
            Period: [
                {
                    id: 'p0',
                    start: 0,
                    duration: 5,
                    AdaptationSet: [{
                        id: 'v0',
                        mimeType: Constants.VIDEO,
                        Representation: [{ id: 'r0', bandwidth: 1000 }, { id: 'r1', bandwidth: 2000 }]
                    }]
                },
                {
                    id: 'p1',
                    start: 5,
                    duration: 5,
                    AdaptationSet: [{
                        id: 'a0',
                        mimeType: Constants.AUDIO,
                        Representation: [{ id: 'r2', bandwidth: 64000 }]
                    }]
                }
            ]
        };
    }

    function createLoadedAdapter(manifest) {
        const dashAdapter = createUnderTest();
        dashAdapter.updatePeriods(manifest);
        return dashAdapter;
    }

    beforeEach(() => {
        context = {};
    });

    describe('setConfig', () => {
        [
            { method: 'getStreamsInfo', args: [{}] },
            { method: 'getAllMediaInfoForType', args: [null, null, {}] },
            { method: 'updatePeriods', args: [{}] }
        ].forEach(({ method, args }) => {
            it(`${method} throws when an external manifest is given before setConfig`, () => {
                const dashAdapter = createUnderTest(null);

                expect(() => dashAdapter[method](...args)).toThrow('setConfig function has to be called previously');
            });
        });

        it('stays unconfigured when no config is given', () => {
            const dashAdapter = createUnderTest(null);

            dashAdapter.setConfig(undefined);

            expect(() => dashAdapter.getStreamsInfo({})).toThrow('setConfig function has to be called previously');
        });

        it('forwards errHandler and BASE64 to the DashManifestModel', () => {
            const dashAdapter = createUnderTest(null);
            const setConfigSpy = vi.spyOn(DashManifestModel(context).getInstance(), 'setConfig');
            const errHandler = { error: vi.fn() };
            const BASE64 = { decode: vi.fn() };

            dashAdapter.setConfig({ errHandler, BASE64 });

            expect(setConfigSpy).toHaveBeenCalledTimes(2);
            expect(setConfigSpy).toHaveBeenCalledWith({ errHandler });
            expect(setConfigSpy).toHaveBeenCalledWith({ BASE64 });
        });

        it('does not configure the DashManifestModel when neither errHandler nor BASE64 is given', () => {
            const dashAdapter = createUnderTest(null);
            const setConfigSpy = vi.spyOn(DashManifestModel(context).getInstance(), 'setConfig');

            dashAdapter.setConfig({ constants: Constants });

            expect(setConfigSpy).not.toHaveBeenCalled();
        });
    });

    describe('updatePeriods', () => {
        it('returns null when no manifest is given', () => {
            const dashAdapter = createUnderTest(null);

            expect(dashAdapter.updatePeriods()).toBeNull();
        });

        it('replaces the loaded periods with the periods of the new manifest', () => {
            const dashAdapter = createLoadedAdapter(createAudioManifest());

            dashAdapter.updatePeriods(createTwoPeriodManifest());

            expect(dashAdapter.getStreamsInfo().map((streamInfo) => streamInfo.id)).toEqual(['p0', 'p1']);
        });

        it('removes all loaded periods on reset', () => {
            const dashAdapter = createLoadedAdapter(createTwoPeriodManifest());

            dashAdapter.reset();

            expect(dashAdapter.getStreamsInfo()).toEqual([]);
        });
    });

    describe('getEventsFor', () => {
        it('returns an empty array when no periods are loaded', () => {
            const dashAdapter = createUnderTest(null);

            expect(dashAdapter.getEventsFor()).toEqual([]);
        });

        it('returns an empty array when no info is given', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createAudioManifest());

            expect(dashAdapter.getEventsFor()).toEqual([]);
        });

        describe('with events in the manifest', () => {
            let dashAdapter;
            let streamInfo;

            beforeEach(() => {
                dashAdapter = createLoadedAdapter(createManifest([{
                    id: 'v0',
                    mimeType: Constants.VIDEO,
                    InbandEventStream: [{ schemeIdUri: 'urn:adaptation:scheme', value: 'a' }],
                    Representation: [{
                        id: 'r0',
                        bandwidth: 1000,
                        InbandEventStream: [{ schemeIdUri: 'urn:representation:scheme', value: 'r' }]
                    }]
                }], {
                    EventStream: [{
                        schemeIdUri: 'urn:period:scheme',
                        value: 'p',
                        Event: [{ id: 1, presentationTime: 2 }]
                    }]
                }));
                streamInfo = dashAdapter.getStreamsInfo()[0];
            });

            it('returns the events of the period for a StreamInfo', () => {
                const events = dashAdapter.getEventsFor(streamInfo);

                expect(events).toHaveLength(1);
                expect(events[0]).toBeInstanceOf(Event);
                expect(events[0].eventStream).toEqual(expect.objectContaining({
                    schemeIdUri: 'urn:period:scheme',
                    value: 'p'
                }));
            });

            it('returns the inband event streams of the AdaptationSet for a MediaInfo', () => {
                const mediaInfo = dashAdapter.getMediaInfoForType(streamInfo, Constants.VIDEO);

                const eventStreams = dashAdapter.getEventsFor(mediaInfo, null, streamInfo);

                expect(eventStreams).toHaveLength(1);
                expect(eventStreams[0].schemeIdUri).toBe('urn:adaptation:scheme');
                expect(eventStreams[0].period.id).toBe(streamInfo.id);
            });

            it('returns the inband event streams of the Representation for a Representation', () => {
                const mediaInfo = dashAdapter.getMediaInfoForType(streamInfo, Constants.VIDEO);
                const voRepresentation = dashAdapter.getVoRepresentations(mediaInfo)[0];

                const eventStreams = dashAdapter.getEventsFor(voRepresentation, voRepresentation, streamInfo);

                expect(voRepresentation).toBeInstanceOf(Representation);
                expect(eventStreams).toHaveLength(1);
                expect(eventStreams[0].schemeIdUri).toBe('urn:representation:scheme');
                expect(eventStreams[0].representation).toBe(voRepresentation);
            });
        });
    });

    describe('getMediaInfoForType', () => {
        it('returns null when no periods are loaded', () => {
            const dashAdapter = createUnderTest(null);

            expect(dashAdapter.getMediaInfoForType()).toBeNull();
        });

        it('returns null when no streamInfo is given', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createAudioManifest());

            expect(dashAdapter.getMediaInfoForType()).toBeNull();
        });

        it('returns null when the streamInfo is not part of the loaded manifest', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createAudioManifest());
            const streamInfo = voHelper.getDummyStreamInfo();
            streamInfo.index = 0;

            expect(dashAdapter.getMediaInfoForType(streamInfo, Constants.AUDIO)).toBeNull();
        });

        it('returns a mediaInfo when the streamInfo is part of the loaded manifest', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createAudioManifest());

            const mediaInfo = dashAdapter.getMediaInfoForType({ ...STREAM_INFO }, Constants.AUDIO);

            expect(mediaInfo).not.toBeNull();
        });

        it('returns null when the period has no AdaptationSet of the type', () => {
            const dashAdapter = createLoadedAdapter(createAudioManifest());

            expect(dashAdapter.getMediaInfoForType({ ...STREAM_INFO }, Constants.VIDEO)).toBeNull();
        });

        it('returns the mediaInfo of the AdaptationSet with the main role', () => {
            const dashAdapter = createLoadedAdapter(createManifest([
                { id: 'a0', mimeType: Constants.AUDIO, lang: 'en' },
                {
                    id: 'a1',
                    mimeType: Constants.AUDIO,
                    lang: 'de',
                    Role: [{ schemeIdUri: Constants.DASH_ROLE_SCHEME_ID, value: DashConstants.MAIN }]
                }
            ]));

            const mediaInfo = dashAdapter.getMediaInfoForType({ ...STREAM_INFO }, Constants.AUDIO);

            expect(mediaInfo).toBeInstanceOf(MediaInfo);
            expect(mediaInfo).toEqual(expect.objectContaining({
                id: 'a1',
                index: 1,
                lang: 'de',
                type: Constants.AUDIO
            }));
            expect(mediaInfo.streamInfo.id).toBe('defaultId_0');
        });
    });

    describe('getEvent', () => {
        [
            { title: 'no parameter is given', args: [] },
            { title: 'the eventStreams are missing', args: [{}] },
            { title: 'the eventBox is empty', args: [{}, []] },
            {
                title: 'the media start time is missing',
                args: [{ scheme_id_uri: 'id', value: 'value' }, { 'id/value': {} }]
            },
            {
                title: 'the representation is missing',
                args: [{ scheme_id_uri: 'id', value: 'value' }, { 'id/value': {} }, 0]
            },
            {
                title: 'the representation has no period',
                args: [{ scheme_id_uri: 'id', value: 'value' }, { 'id/value': {} }, 0, {}]
            }
        ].forEach(({ title, args }) => {
            it(`returns null when ${title}`, () => {
                const dashAdapter = createUnderTest();

                expect(dashAdapter.getEvent(...args)).toBeNull();
            });
        });

        it('returns an event when all parameters are set', () => {
            const dashAdapter = createUnderTest();
            const representation = { presentationTimeOffset: 0, adaptation: { period: { start: 0 } } };

            const event = dashAdapter.getEvent({ scheme_id_uri: 'id', value: 'value' }, { 'id/value': {} }, 0,
                representation);

            expect(event).toBeInstanceOf(Event);
        });

        [
            { title: 'a version 0 event without PTO', version: 0, eventStream: {}, expected: 27 },
            { title: 'a version 0 event with PTO', version: 0, representationPto: 5, eventStream: {}, expected: 22 },
            { title: 'a version 1 event without PTO', version: 1, eventStream: {}, expected: 22 },
            {
                title: 'a version 1 event with PTO in the representation',
                version: 1,
                representationPto: 10,
                eventStream: {},
                expected: 12
            },
            {
                title: 'a version 1 event with PTO in the eventStream and the representation',
                version: 1,
                representationPto: 10,
                eventStream: { presentationTimeOffset: 5 },
                expected: 12
            },
            {
                title: 'a version 1 event with timescale > 1 and PTO in the eventStream',
                version: 1,
                presentationTimeDelta: 90000,
                timescale: 45000,
                eventStream: { presentationTimeOffset: 5 },
                expected: 7
            }
        ].forEach(({ title, version, representationPto, presentationTimeDelta = 12, timescale, eventStream,
            expected }) => {
            it(`calculates the presentation time of ${title}`, () => {
                const dashAdapter = createUnderTest();
                const representation = { adaptation: { period: { start: 10 } } };
                if (representationPto !== undefined) {
                    representation.presentationTimeOffset = representationPto;
                }
                const eventBox = {
                    scheme_id_uri: 'id',
                    value: 'value',
                    presentation_time_delta: presentationTimeDelta,
                    version
                };
                if (timescale !== undefined) {
                    eventBox.timescale = timescale;
                }

                const event = dashAdapter.getEvent(eventBox, { 'id/value': eventStream }, 5, representation);

                expect(event.calculatedPresentationTime).toBe(expected);
            });
        });

        [
            { title: 'divides the event duration by the timescale', eventDuration: 100, expected: 10 },
            {
                title: 'sets the duration to NaN for an unknown duration of 0xFFFFFFFF',
                eventDuration: 0xFFFFFFFF,
                expected: NaN
            }
        ].forEach(({ title, eventDuration, expected }) => {
            it(title, () => {
                const dashAdapter = createUnderTest();
                const representation = { adaptation: { period: { start: 10 } } };
                const eventBox = {
                    scheme_id_uri: 'id',
                    value: 'value',
                    presentation_time_delta: 0,
                    event_duration: eventDuration,
                    version: 0,
                    timescale: 10
                };

                const event = dashAdapter.getEvent(eventBox, { 'id/value': {} }, 5, representation);

                expect(event.duration).toBe(expected);
            });
        });

        it('returns null when no event stream matches the scheme and value of the eventBox', () => {
            const dashAdapter = createUnderTest();
            const representation = { adaptation: { period: { start: 0 } } };

            const event = dashAdapter.getEvent({ scheme_id_uri: 'id', value: 'other' }, { 'id/value': {} }, 0,
                representation);

            expect(event).toBeNull();
        });

        it('fills the event from the eventBox and the matching event stream', () => {
            const dashAdapter = createUnderTest();
            const eventStream = {};
            const messageData = new Uint8Array([1, 2, 3]);
            const eventBox = {
                scheme_id_uri: 'id',
                value: 'value',
                presentation_time_delta: 20,
                event_duration: 30,
                timescale: 10,
                id: 7,
                message_data: messageData,
                version: 0
            };

            const event = dashAdapter.getEvent(eventBox, { 'id/value': eventStream }, 5,
                { adaptation: { period: { start: 0 } } });

            expect(event.eventStream).toBe(eventStream);
            expect(eventStream).toEqual({ value: 'value', timescale: 10 });
            expect(event).toEqual(expect.objectContaining({
                duration: 3,
                id: 7,
                messageData,
                presentationTimeDelta: 2,
                calculatedPresentationTime: 7,
                parsedMessageData: null
            }));
        });

        it('parses the message data of ID3 events', () => {
            const dashAdapter = createUnderTest();
            const text = [0x03, ...new TextEncoder().encode('hello')];
            const frame = [...new TextEncoder().encode('TIT2'), 0, 0, 0, text.length, 0, 0, ...text];
            const id3Tag = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, frame.length, ...frame]);
            const eventBox = {
                scheme_id_uri: Constants.ID3_SCHEME_ID_URI,
                value: '',
                presentation_time_delta: 0,
                event_duration: 0xFFFFFFFF,
                message_data: id3Tag,
                version: 1
            };

            const event = dashAdapter.getEvent(eventBox, { [Constants.ID3_SCHEME_ID_URI + '/']: {} }, 0,
                { adaptation: { period: { start: 0 } } });

            expect(event.parsedMessageData).toEqual([expect.objectContaining({ key: 'TIT2', data: 'hello' })]);
        });
    });

    describe('getRealAdaptation', () => {
        it('returns undefined when no periods are loaded and no streamInfo is given', () => {
            const dashAdapter = createUnderTest(null);

            expect(dashAdapter.getRealAdaptation(null, voHelper.getDummyMediaInfo(Constants.VIDEO))).toBeUndefined();
        });

        it('returns undefined when no periods are loaded and no mediaInfo is given', () => {
            const dashAdapter = createUnderTest(null);

            expect(dashAdapter.getRealAdaptation(voHelper.getDummyStreamInfo(), null)).toBeUndefined();
        });

        it('returns undefined when periods are loaded but no streamInfo is given', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createAudioManifest());

            expect(dashAdapter.getRealAdaptation(null, voHelper.getDummyMediaInfo(Constants.VIDEO))).toBeUndefined();
        });

        describe('with loaded periods', () => {
            let manifest;
            let dashAdapter;
            let streamInfos;

            beforeEach(() => {
                manifest = createTwoPeriodManifest();
                dashAdapter = createLoadedAdapter(manifest);
                streamInfos = dashAdapter.getStreamsInfo();
            });

            it('returns the AdaptationSet with the id of the mediaInfo', () => {
                const realAdaptation = dashAdapter.getRealAdaptation(streamInfos[1], { id: 'a0' });

                expect(realAdaptation).toBe(manifest.Period[1].AdaptationSet[0]);
            });

            it('returns the AdaptationSet at the index of the mediaInfo when it has no id', () => {
                const realAdaptation = dashAdapter.getRealAdaptation(streamInfos[0], { id: null, index: 0 });

                expect(realAdaptation).toBe(manifest.Period[0].AdaptationSet[0]);
            });

            it('returns null when no mediaInfo is given', () => {
                expect(dashAdapter.getRealAdaptation(streamInfos[0], null)).toBeNull();
            });
        });
    });

    describe('getMediaInfoListsContent', () => {
        function audioAdaptationSet(id, segments) {
            return {
                id,
                mimeType: 'audio/mp4',
                Representation: [{ id: `${id}r`, SegmentTemplate: { SegmentTimeline: { S: segments } } }]
            };
        }

        function createLoadedAudioAdapter() {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createManifest([
                audioAdaptationSet('withSegments', [{ t: 0, d: 2000 }]),
                audioAdaptationSet('empty', [])
            ]));
            return dashAdapter;
        }

        it('returns true for an AdaptationSet with segments', () => {
            const dashAdapter = createLoadedAudioAdapter();
            const streamInfo = dashAdapter.getStreamsInfo()[0];

            expect(dashAdapter.getMediaInfoListsContent({ id: 'withSegments', streamInfo })).toBe(true);
        });

        it('returns false for an AdaptationSet whose SegmentTimeline has no S element', () => {
            const dashAdapter = createLoadedAudioAdapter();
            const streamInfo = dashAdapter.getStreamsInfo()[0];

            expect(dashAdapter.getMediaInfoListsContent({ id: 'empty', streamInfo })).toBe(false);
        });

        it('returns true for a MediaInfo that does not map to one AdaptationSet', () => {
            const dashAdapter = createLoadedAudioAdapter();
            const streamInfo = dashAdapter.getStreamsInfo()[0];

            expect(dashAdapter.getMediaInfoListsContent(null)).toBe(true);
            expect(dashAdapter.getMediaInfoListsContent({ id: 'empty', streamInfo, isEmbedded: true })).toBe(true);
            expect(dashAdapter.getMediaInfoListsContent({ id: 'empty', streamInfo, isPreselection: true })).toBe(true);
            expect(dashAdapter.getMediaInfoListsContent({ id: 'empty', streamInfo: { id: 'unknown' } })).toBe(true);
            expect(dashAdapter.getMediaInfoListsContent({ id: 'unknown', streamInfo })).toBe(true);
        });

        it('returns true when no periods are loaded', () => {
            const dashAdapter = createUnderTest();

            expect(dashAdapter.getMediaInfoListsContent({ id: 'empty', streamInfo: STREAM_INFO })).toBe(true);
        });
    });

    describe('getProducerReferenceTimes', () => {
        it('returns an empty array when no periods are loaded and no streamInfo is given', () => {
            const dashAdapter = createUnderTest(null);

            expect(dashAdapter.getProducerReferenceTimes(null, voHelper.getDummyMediaInfo())).toEqual([]);
        });

        it('returns an empty array when no periods are loaded and no mediaInfo is given', () => {
            const dashAdapter = createUnderTest(null);

            expect(dashAdapter.getProducerReferenceTimes(voHelper.getDummyStreamInfo(), null)).toEqual([]);
        });

        describe('with loaded periods', () => {
            let dashAdapter;
            let streamInfo;

            beforeEach(() => {
                dashAdapter = createLoadedAdapter(createManifest([{
                    id: 'v0',
                    mimeType: Constants.VIDEO,
                    ProducerReferenceTime: [{
                        id: '3',
                        wallClockTime: '2026-01-01T00:00:00Z',
                        presentationTime: 10,
                        type: 'encoder'
                    }],
                    Representation: [{ id: 'r0', bandwidth: 1000 }]
                }]));
                streamInfo = dashAdapter.getStreamsInfo()[0];
            });

            [
                { title: 'with the id of the mediaInfo', mediaInfo: { id: 'v0' } },
                { title: 'at the index of the mediaInfo when it has no id', mediaInfo: { id: null, index: 0 } }
            ].forEach(({ title, mediaInfo }) => {
                it(`returns the ProducerReferenceTimes of the AdaptationSet ${title}`, () => {
                    const producerReferenceTimes = dashAdapter.getProducerReferenceTimes(streamInfo, mediaInfo);

                    expect(producerReferenceTimes).toEqual([expect.objectContaining({
                        id: 3,
                        wallClockTime: '2026-01-01T00:00:00Z',
                        presentationTime: 10,
                        type: 'encoder'
                    })]);
                });
            });

            [
                { title: 'no AdaptationSet has the id of the mediaInfo', mediaInfo: { id: 'unknown' } },
                { title: 'no mediaInfo is given', mediaInfo: null }
            ].forEach(({ title, mediaInfo }) => {
                it(`returns an empty array when ${title}`, () => {
                    expect(dashAdapter.getProducerReferenceTimes(streamInfo, mediaInfo)).toEqual([]);
                });
            });
        });
    });

    describe('manifest getters without loaded periods', () => {
        [
            { method: 'getUTCTimingSources', expected: [] },
            { method: 'getSuggestedPresentationDelay', expected: null },
            { method: 'getIsDynamic', expected: false },
            { method: 'getDuration', expected: Number.MAX_SAFE_INTEGER },
            { method: 'getAvailabilityStartTime', expected: null },
            { method: 'getRegularPeriods', expected: [] }
        ].forEach(({ method, expected }) => {
            it(`${method} returns ${JSON.stringify(expected)}`, () => {
                const dashAdapter = createUnderTest(null);

                expect(dashAdapter[method]()).toEqual(expected);
            });
        });
    });

    describe('manifest getters with loaded periods', () => {
        const AVAILABILITY_START_TIME = new Date('2026-01-01T00:00:00Z');

        function createLiveManifest() {
            return {
                ...createManifest([{ id: 'v0', mimeType: Constants.VIDEO }], { id: 'p0', start: 0 }),
                type: DashConstants.DYNAMIC,
                availabilityStartTime: AVAILABILITY_START_TIME,
                suggestedPresentationDelay: 5,
                UTCTiming: [{ schemeIdUri: 'urn:mpeg:dash:utc:http-xsdate:2014', value: 'https://time.example.com' }]
            };
        }

        it('reads the values of the loaded manifest', () => {
            const dashAdapter = createLoadedAdapter(createLiveManifest());

            expect(dashAdapter.getUTCTimingSources()).toEqual([expect.objectContaining({
                schemeIdUri: 'urn:mpeg:dash:utc:http-xsdate:2014',
                value: 'https://time.example.com'
            })]);
            expect(dashAdapter.getSuggestedPresentationDelay()).toBe(5);
            expect(dashAdapter.getIsDynamic()).toBe(true);
            expect(dashAdapter.getDuration()).toBe(10);
            expect(dashAdapter.getAvailabilityStartTime()).toBe(AVAILABILITY_START_TIME.getTime());
            expect(dashAdapter.getRegularPeriods().map((period) => period.id)).toEqual(['p0']);
        });

        it('reads the values of an external manifest instead of the loaded one', () => {
            const dashAdapter = createLoadedAdapter(createTwoPeriodManifest());
            const externalManifest = createLiveManifest();

            expect(dashAdapter.getIsDynamic(externalManifest)).toBe(true);
            expect(dashAdapter.getAvailabilityStartTime(externalManifest)).toBe(AVAILABILITY_START_TIME.getTime());
            expect(dashAdapter.getRegularPeriods(externalManifest).map((period) => period.id)).toEqual(['p0']);
            expect(dashAdapter.getMpd(externalManifest).manifest).toBe(externalManifest);
        });
    });

    describe('methods delegating to the manifest models', () => {
        const ADAPTATION = { id: 'adaptation' };
        const ADAPTATIONS = [ADAPTATION];
        const MANIFEST = { id: 'manifest' };
        const PRESELECTION = { id: 'preselection' };
        const RESULT = { result: true };

        [
            { method: 'getIsTextTrack', args: [ADAPTATION], target: 'getIsText' },
            { method: 'getContentSteering', args: [MANIFEST], target: 'getContentSteering' },
            { method: 'getLocation', args: [MANIFEST], target: 'getLocation' },
            { method: 'getManifestUpdatePeriod', args: [MANIFEST, 3], target: 'getManifestUpdatePeriod' },
            {
                method: 'getManifestUpdatePeriod',
                args: [MANIFEST],
                target: 'getManifestUpdatePeriod',
                expectedArgs: [MANIFEST, 0]
            },
            { method: 'getPublishTime', args: [MANIFEST], target: 'getPublishTime' },
            {
                method: 'getIsDVB',
                args: [MANIFEST],
                target: 'hasProfile',
                expectedArgs: [MANIFEST, 'urn:dvb:dash:profile:dvb-dash:2014']
            },
            { method: 'getBaseURLsFromElement', args: [ADAPTATION], target: 'getBaseURLsFromElement' },
            { method: 'getRepresentationSortFunction', args: [], target: 'getRepresentationSortFunction' },
            { method: 'getCodec', args: [ADAPTATION, 1, true], target: 'getCodec' },
            { method: 'getCodecForPreselection', args: [PRESELECTION, ADAPTATIONS], target: 'getCodecForPreselection' },
            { method: 'getFramerate', args: [ADAPTATION], target: 'getFramerate' },
            { method: 'getIsTypeOf', args: [ADAPTATION, Constants.VIDEO], target: 'getIsTypeOf' },
            {
                method: 'getPreselectionIsTypeOf',
                args: [PRESELECTION, ADAPTATIONS, Constants.AUDIO],
                target: 'getPreselectionIsTypeOf'
            },
            {
                method: 'getMainAdaptationSetForPreselection',
                args: [PRESELECTION, ADAPTATIONS],
                target: 'getMainAdaptationSetForPreselection'
            },
            {
                method: 'getCommonRepresentationForPreselection',
                args: [PRESELECTION, ADAPTATIONS],
                target: 'getCommonRepresentationForPreselection'
            },
            { method: 'getEssentialProperties', args: [ADAPTATION], target: 'getEssentialProperties' }
        ].forEach(({ method, args, target, expectedArgs = args }) => {
            it(`${method}(${args.length} arguments) returns the result of DashManifestModel.${target}`, () => {
                const dashAdapter = createUnderTest();
                const targetSpy = vi.spyOn(DashManifestModel(context).getInstance(), target).mockReturnValue(RESULT);

                const result = dashAdapter[method](...args);

                expect(result).toBe(RESULT);
                expect(targetSpy).toHaveBeenCalledWith(...expectedArgs);
            });
        });

        it('getIsPatch returns the result of PatchManifestModel.getIsPatch', () => {
            const dashAdapter = createUnderTest();
            const getIsPatchSpy = vi.spyOn(PatchManifestModel(context).getInstance(), 'getIsPatch')
                .mockReturnValue(true);

            const result = dashAdapter.getIsPatch(MANIFEST);

            expect(result).toBe(true);
            expect(getIsPatchSpy).toHaveBeenCalledWith(MANIFEST);
        });

        it('getEssentialProperties returns an empty array when the DashManifestModel throws', () => {
            const dashAdapter = createUnderTest();
            vi.spyOn(DashManifestModel(context).getInstance(), 'getEssentialProperties').mockImplementation(() => {
                throw new Error('invalid element');
            });

            expect(dashAdapter.getEssentialProperties(ADAPTATION)).toEqual([]);
        });
    });

    describe('getEssentialProperties', () => {
        it('returns the EssentialProperty descriptors of the element', () => {
            const dashAdapter = createUnderTest();

            const essentialProperties = dashAdapter.getEssentialProperties({
                EssentialProperty: [{ schemeIdUri: 'urn:scheme', value: 'v' }]
            });

            expect(essentialProperties).toEqual([expect.objectContaining({ schemeIdUri: 'urn:scheme', value: 'v' })]);
        });
    });

    describe('getSupplementalCodecs', () => {
        [
            { title: 'an empty array when the Representation has none', supplementalCodecs: undefined, expected: [] },
            {
                title: 'one MIME type per supplemental codec',
                supplementalCodecs: 'dvh1.08.07 ec-3',
                expected: ['video/mp4;codecs="dvh1.08.07"', 'video/mp4;codecs="ec-3"']
            }
        ].forEach(({ title, supplementalCodecs, expected }) => {
            it(`returns ${title}`, () => {
                const dashAdapter = createUnderTest();
                const representation = { mimeType: 'video/mp4' };
                if (supplementalCodecs) {
                    representation[DashConstants.SUPPLEMENTAL_CODECS] = supplementalCodecs;
                }

                expect(dashAdapter.getSupplementalCodecs(representation)).toEqual(expected);
            });
        });
    });

    describe('getRealPeriodByIndex', () => {
        it('returns the Period of the loaded manifest at the index', () => {
            const manifest = createTwoPeriodManifest();
            const dashAdapter = createLoadedAdapter(manifest);

            expect(dashAdapter.getRealPeriodByIndex(1)).toBe(manifest.Period[1]);
        });
    });

    describe('getPeriodById', () => {
        [
            { title: 'the period with the id', loaded: true, id: 'p1', expectedId: 'p1' },
            { title: 'null when no period has the id', loaded: true, id: 'unknown', expectedId: null },
            { title: 'null when no id is given', loaded: true, id: undefined, expectedId: null },
            { title: 'null when no periods are loaded', loaded: false, id: 'p1', expectedId: null }
        ].forEach(({ title, loaded, id, expectedId }) => {
            it(`returns ${title}`, () => {
                const dashAdapter = loaded ? createLoadedAdapter(createTwoPeriodManifest()) : createUnderTest();

                const period = dashAdapter.getPeriodById(id);

                expect(period ? period.id : null).toBe(expectedId);
            });
        });
    });

    describe('destroy', () => {
        it('keeps flagging embedded captions after the CEA-608 parser was released', () => {
            const dashAdapter = createUnderTest();

            dashAdapter.destroy();
            const mediaInfos = dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.VIDEO,
                createVideoWithEmbeddedSubtitlesManifest());

            // Current behaviour, not the intended one (#5287): destroy() sets the parser to null, but the check
            // typeof cea608parser !== 'undefined' still treats null as an available parser
            expect(mediaInfos[0].embeddedCaptions).toBe(true);
        });
    });

    describe('getVoRepresentations', () => {
        it('returns an empty array when no mediaInfo is given', () => {
            const dashAdapter = createUnderTest();

            expect(dashAdapter.getVoRepresentations()).toEqual([]);
        });

        it('returns the Representations of the AdaptationSet of the mediaInfo', () => {
            const dashAdapter = createLoadedAdapter(createTwoPeriodManifest());
            const streamInfo = dashAdapter.getStreamsInfo()[0];
            const mediaInfo = dashAdapter.getMediaInfoForType(streamInfo, Constants.VIDEO);

            const voRepresentations = dashAdapter.getVoRepresentations(mediaInfo);

            expect(voRepresentations.map((voRepresentation) => voRepresentation.id)).toEqual(['r0', 'r1']);
            expect(voRepresentations[0].mediaInfo).toBe(mediaInfo);
        });

        [
            { title: 'the streamInfo of the mediaInfo has no id', streamInfo: { index: 0 } },
            { title: 'the mediaInfo has no streamInfo', streamInfo: undefined }
        ].forEach(({ title, streamInfo }) => {
            it(`returns an empty array when ${title}`, () => {
                const dashAdapter = createLoadedAdapter(createTwoPeriodManifest());
                const mediaInfo = dashAdapter.getMediaInfoForType(dashAdapter.getStreamsInfo()[0], Constants.VIDEO);
                mediaInfo.streamInfo = streamInfo;

                expect(dashAdapter.getVoRepresentations(mediaInfo)).toEqual([]);
            });
        });
    });

    describe('getMainAdaptationForType', () => {
        it('returns the adaptation with the main role', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createManifest([
                {
                    id: 1,
                    mimeType: Constants.VIDEO,
                    Role: [{ schemeIdUri: Constants.DASH_ROLE_SCHEME_ID, value: 'alternate' }]
                },
                {
                    id: 2,
                    mimeType: Constants.VIDEO,
                    Role: [
                        { schemeIdUri: Constants.DASH_ROLE_SCHEME_ID, value: DashConstants.MAIN },
                        { schemeIdUri: Constants.DASH_ROLE_SCHEME_ID, value: 'dub' }
                    ]
                }
            ]));

            const adaptation = dashAdapter.getMainAdaptationForType(Constants.VIDEO, { index: 0 });

            expect(adaptation.id).toBe(2);
        });

        it('returns the first adaptation when no streamInfo is given', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createManifest([
                { id: 0, mimeType: Constants.VIDEO },
                { id: 1, mimeType: Constants.VIDEO }
            ]));

            const adaptation = dashAdapter.getMainAdaptationForType(Constants.VIDEO);

            expect(adaptation.id).toBe(0);
        });

        it('returns null when no AdaptationSet of the type exists', () => {
            const dashAdapter = createLoadedAdapter(createAudioManifest());

            expect(dashAdapter.getMainAdaptationForType(Constants.VIDEO, { index: 0 })).toBeNull();
        });

        it('returns the first AdaptationSet when none has the main role', () => {
            const dashAdapter = createLoadedAdapter(createManifest([
                {
                    id: 1,
                    mimeType: Constants.VIDEO,
                    Role: [{ schemeIdUri: Constants.DASH_ROLE_SCHEME_ID, value: 'alternate' }]
                },
                {
                    id: 2,
                    mimeType: Constants.VIDEO,
                    Role: [{ schemeIdUri: Constants.DASH_ROLE_SCHEME_ID, value: 'dub' }]
                }
            ]));

            const adaptation = dashAdapter.getMainAdaptationForType(Constants.VIDEO, { index: 0 });

            expect(adaptation.id).toBe(1);
        });

        it('ignores a main role of another scheme', () => {
            const dashAdapter = createLoadedAdapter(createManifest([
                { id: 1, mimeType: Constants.VIDEO },
                {
                    id: 2,
                    mimeType: Constants.VIDEO,
                    Role: [{ schemeIdUri: 'urn:other:role', value: DashConstants.MAIN }]
                }
            ]));

            const adaptation = dashAdapter.getMainAdaptationForType(Constants.VIDEO, { index: 0 });

            expect(adaptation.id).toBe(1);
        });
    });

    describe('getStreamsInfo', () => {
        it('returns an empty array when the external manifest is empty', () => {
            const dashAdapter = createUnderTest();

            expect(dashAdapter.getStreamsInfo({})).toEqual([]);
        });

        it('returns one streamInfo per period when maxStreamsInfo is larger than the number of periods', () => {
            const dashAdapter = createUnderTest();

            const streamInfos = dashAdapter.getStreamsInfo(createAudioManifest(), 10);

            expect(streamInfos).toHaveLength(1);
        });

        it('reads the service description attributes', () => {
            const dashAdapter = createUnderTest();
            const manifest = createManifest([{
                id: 0,
                mimeType: Constants.VIDEO,
                SupplementalProperty: [{ schemeIdUri: 'urn:dvb:dash:lowlatency:critical:2019', value: 'true' }]
            }]);
            manifest.ServiceDescription = [{
                Scope: { schemeIdUri: 'urn:dvb:dash:lowlatency:scope:2019' },
                Latency: { target: 3000, max: 5000, min: 2000, referenceId: 7 },
                PlaybackRate: { max: 1.5, min: 0.5 }
            }];

            const streamInfos = dashAdapter.getStreamsInfo(manifest, 10);

            expect(streamInfos).toHaveLength(1);
            const serviceDescriptions = streamInfos[0].manifestInfo.serviceDescriptions;
            expect(serviceDescriptions).toHaveLength(1);
            expect(serviceDescriptions[0].schemeIdUri).toBe('urn:dvb:dash:lowlatency:scope:2019');
            expect(serviceDescriptions[0].latency).toEqual(expect.objectContaining({
                target: 3000,
                max: 5000,
                min: 2000,
                referenceId: 7
            }));
            expect(serviceDescriptions[0].playbackRate).toEqual(expect.objectContaining({ max: 1.5, min: 0.5 }));
        });

        it('returns the streamInfos of the loaded periods when no external manifest is given', () => {
            const dashAdapter = createLoadedAdapter(createTwoPeriodManifest());

            const streamInfos = dashAdapter.getStreamsInfo();

            expect(streamInfos.map((streamInfo) => streamInfo.id)).toEqual(['p0', 'p1']);
        });

        it('limits the number of streamInfos to maxStreamsInfo', () => {
            const dashAdapter = createLoadedAdapter(createTwoPeriodManifest());

            const streamInfos = dashAdapter.getStreamsInfo(undefined, 1);

            expect(streamInfos.map((streamInfo) => streamInfo.id)).toEqual(['p0']);
        });

        it('marks only the streamInfo that ends with the presentation as last', () => {
            const dashAdapter = createLoadedAdapter(createTwoPeriodManifest());

            const streamInfos = dashAdapter.getStreamsInfo();

            expect(streamInfos.map((streamInfo) => streamInfo.isLast)).toEqual([false, true]);
        });

        it('converts the period and the MPD into the streamInfo', () => {
            const loadedTime = new Date('2026-01-01T00:00:00Z');
            const manifest = {
                ...createTwoPeriodManifest(),
                loadedTime,
                minBufferTime: 2,
                maxSegmentDuration: 4,
                timeShiftBufferDepth: 30,
                protocol: 'https'
            };
            const dashAdapter = createUnderTest();

            const streamInfo = dashAdapter.getStreamsInfo(manifest)[1];

            expect(streamInfo).toEqual(expect.objectContaining({ id: 'p1', index: 1, start: 5, duration: 5 }));
            expect(streamInfo.manifestInfo).toEqual(expect.objectContaining({
                loadedTime,
                minBufferTime: 2,
                maxFragmentDuration: 4,
                dvrWindowSize: 30,
                duration: 10,
                isDynamic: false,
                protocol: 'https'
            }));
        });
    });

    describe('getBandwidthForRepresentation', () => {
        it('returns null when representationId and periodIdx are undefined', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createAudioManifest());

            expect(dashAdapter.getBandwidthForRepresentation()).toBeNull();
        });

        [
            { title: 'the bandwidth of a Representation in period 1', id: 'r1', periodIdx: 0, expected: 2000 },
            { title: 'the bandwidth of a Representation in period 2', id: 'r2', periodIdx: 1, expected: 64000 },
            { title: 'null when the period has no Representation with the id', id: 'r2', periodIdx: 0, expected: null }
        ].forEach(({ title, id, periodIdx, expected }) => {
            it(`returns ${title}`, () => {
                const dashAdapter = createLoadedAdapter(createTwoPeriodManifest());

                expect(dashAdapter.getBandwidthForRepresentation(id, periodIdx)).toBe(expected);
            });
        });

        it('returns null when no periods are loaded', () => {
            const dashAdapter = createUnderTest();

            expect(dashAdapter.getBandwidthForRepresentation('r1', 0)).toBeNull();
        });

        it('throws when an AdaptationSet of the period has no Representation', () => {
            const dashAdapter = createLoadedAdapter(createAudioManifest());

            // Current behaviour, not the intended one (#5287): findRepresentation() reads Representation.length of
            // every AdaptationSet without checking that the AdaptationSet has Representations
            expect(() => dashAdapter.getBandwidthForRepresentation('r1', 0)).toThrow(TypeError);
        });
    });

    describe('getIndexForRepresentation', () => {
        it('returns -1 when representationId and periodIdx are undefined', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createAudioManifest());

            expect(dashAdapter.getIndexForRepresentation()).toBe(-1);
        });

        [
            { title: 'the index of the Representation in its AdaptationSet', id: 'r1', periodIdx: 0, expected: 1 },
            { title: 'the index of the first Representation', id: 'r0', periodIdx: 0, expected: 0 },
            { title: '-1 when the period has no Representation with the id', id: 'r2', periodIdx: 0, expected: -1 }
        ].forEach(({ title, id, periodIdx, expected }) => {
            it(`returns ${title}`, () => {
                const dashAdapter = createLoadedAdapter(createTwoPeriodManifest());

                expect(dashAdapter.getIndexForRepresentation(id, periodIdx)).toBe(expected);
            });
        });

        it('returns -1 when no periods are loaded', () => {
            const dashAdapter = createUnderTest();

            expect(dashAdapter.getIndexForRepresentation('r1', 0)).toBe(-1);
        });
    });

    describe('getAllMediaInfoForType', () => {
        it('returns an empty array when no periods are loaded', () => {
            const dashAdapter = createUnderTest(null);

            expect(dashAdapter.getAllMediaInfoForType()).toEqual([]);
        });

        it('returns an empty array when periods are loaded but no streamInfo and type are given', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createAudioManifest());

            expect(dashAdapter.getAllMediaInfoForType()).toEqual([]);
        });

        it('returns the mediaInfos of the loaded manifest for the given streamInfo and type', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods(createAudioManifest());

            const mediaInfos = dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.AUDIO);

            expect(mediaInfos).not.toHaveLength(0);
        });

        it('returns an empty array when an external manifest but no streamInfo and type are given', () => {
            const dashAdapter = createUnderTest();

            expect(dashAdapter.getAllMediaInfoForType(null, null, createAudioManifest())).toEqual([]);
        });

        it('returns the embedded CEA-608 tracks for type text and an external manifest', () => {
            const dashAdapter = createUnderTest();

            const mediaInfos = dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.TEXT,
                createVideoWithEmbeddedSubtitlesManifest());

            expect(mediaInfos).toHaveLength(2);
        });

        describe('mediaInfo populated from the manifest', () => {
            let dashAdapter;

            function getMediaInfos(type, manifest) {
                return dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, type, manifest);
            }

            beforeEach(() => {
                dashAdapter = createUnderTest();
            });

            it('fills the preselections', () => {
                const manifest = createManifest([
                    { id: '0', mimeType: Constants.VIDEO },
                    {
                        id: '1',
                        mimeType: Constants.AUDIO,
                        [DashConstants.REPRESENTATION]: [
                            { id: 101, mimeType: Constants.AUDIO, codecs: 'codec1', bandwidth: 128000 }
                        ]
                    },
                    {
                        id: '2',
                        mimeType: Constants.AUDIO,
                        [DashConstants.REPRESENTATION]: [
                            { id: 102, mimeType: Constants.AUDIO, codecs: 'codec2', bandwidth: 128000 }
                        ]
                    }
                ], {
                    Preselection: [
                        { id: '10', preselectionComponents: '1' },
                        {
                            id: '11',
                            preselectionComponents: '2',
                            codecs: 'codec3',
                            [DashConstants.ROLE]: [{ schemeIdUri: 'test:scheme', value: 'testvalue' }]
                        },
                        { id: '12', preselectionComponents: '1 2' }
                    ]
                });

                const mediaInfos = getMediaInfos(Constants.AUDIO, manifest);

                expect(mediaInfos).toHaveLength(4);
                expect(mediaInfos[0].isPreselection).toBe(false);
                expect(mediaInfos[2].isPreselection).toBe(true);
                expect(mediaInfos[2].codec).toBe('audio;codecs="codec1"');
                expect(mediaInfos[3].codec).toBe('audio;codecs="codec3"');
                expect(mediaInfos[3].roles).toHaveLength(1);
                expect(mediaInfos[3].roles[0].value).toBe('testvalue');
            });

            [
                { property: 'essentialProperties', descriptor: 'EssentialProperty' },
                { property: 'supplementalProperties', descriptor: 'SupplementalProperty' }
            ].forEach(({ property, descriptor }) => {
                it(`leaves ${property} empty when they are not defined`, () => {
                    const manifest = createManifest([{ id: 0, mimeType: Constants.VIDEO }]);

                    const mediaInfos = getMediaInfos(Constants.VIDEO, manifest);

                    expect(mediaInfos).toHaveLength(1);
                    expect(mediaInfos[0][property]).toEqual([]);
                });

                it(`fills ${property} when they are defined on the AdaptationSet`, () => {
                    const manifest = createManifest([{
                        id: 0,
                        mimeType: Constants.VIDEO,
                        [descriptor]: [
                            { schemeIdUri: 'test:scheme', value: 'value1' },
                            { schemeIdUri: 'test:scheme', value: 'value2' }
                        ]
                    }]);

                    const mediaInfos = getMediaInfos(Constants.VIDEO, manifest);

                    expect(mediaInfos).toHaveLength(1);
                    expect(mediaInfos[0].codec).toBeNull();
                    expect(mediaInfos[0][property]).toHaveLength(2);
                });
            });

            it('fills essentialProperties with the descriptors common to all Representations', () => {
                const manifest = createManifest([{
                    id: 0,
                    mimeType: Constants.VIDEO,
                    [DashConstants.REPRESENTATION]: createRepresentationsWithDescriptors(
                        DashConstants.ESSENTIAL_PROPERTY, [
                            { id: 10, bandwidth: 128000, values: ['value1', 'value2', 'value3'] },
                            { id: 11, bandwidth: 160000, values: ['value4', 'value3', 'value2', 'value0'] },
                            { id: 12, bandwidth: 192000, values: ['value3', 'value1'] }
                        ])
                }]);

                const mediaInfos = getMediaInfos(Constants.VIDEO, manifest);

                expect(mediaInfos).toHaveLength(1);
                expect(mediaInfos[0].representationCount).toBe(3);
                expect(mediaInfos[0].codec).not.toBeNull();
                expect(mediaInfos[0].essentialProperties).toHaveLength(1);
                expect(mediaInfos[0].essentialProperties[0].schemeIdUri).toBe('test:scheme');
                expect(mediaInfos[0].essentialProperties[0].value).toBe('value3');
            });

            it('fills supplementalProperties with the descriptors common to all Representations', () => {
                const manifest = createManifest([{
                    id: 0,
                    mimeType: Constants.VIDEO,
                    [DashConstants.REPRESENTATION]: createRepresentationsWithDescriptors(
                        DashConstants.SUPPLEMENTAL_PROPERTY, [
                            { id: 10, bandwidth: 128000, values: ['value1', 'value2', 'value3'] },
                            { id: 11, bandwidth: 160000, values: ['value1', 'value2', 'value4'] }
                        ])
                }]);

                const mediaInfos = getMediaInfos(Constants.VIDEO, manifest);

                expect(mediaInfos).toHaveLength(1);
                expect(mediaInfos[0].representationCount).toBe(2);
                expect(mediaInfos[0].codec).not.toBeNull();
                expect(mediaInfos[0].supplementalProperties).toHaveLength(2);
                expect(mediaInfos[0].supplementalProperties[1].schemeIdUri).toBe('test:scheme');
                expect(mediaInfos[0].supplementalProperties[1].value).toBe('value2');
            });

            [
                {
                    title: 'essentialProperties when only one of three Representations has them',
                    descriptor: DashConstants.ESSENTIAL_PROPERTY,
                    property: 'essentialProperties',
                    representations: [
                        { id: 10, bandwidth: 128000, values: ['value1', 'value2'] },
                        { id: 11, bandwidth: 160000 },
                        { id: 12, bandwidth: 96000 }
                    ]
                },
                {
                    title: 'supplementalProperties when one of two Representations has none',
                    descriptor: DashConstants.SUPPLEMENTAL_PROPERTY,
                    property: 'supplementalProperties',
                    representations: [
                        { id: 10, bandwidth: 128000, values: ['value1', 'value2', 'value3'] },
                        { id: 11, bandwidth: 160000 }
                    ]
                },
                {
                    title: 'supplementalProperties when only one of three Representations has them',
                    descriptor: DashConstants.SUPPLEMENTAL_PROPERTY,
                    property: 'supplementalProperties',
                    representations: [
                        { id: 10, bandwidth: 128000, values: ['value1', 'value2'] },
                        { id: 11, bandwidth: 160000 },
                        { id: 12, bandwidth: 96000 }
                    ]
                }
            ].forEach(({ title, descriptor, property, representations }) => {
                it(`leaves ${title}`, () => {
                    const manifest = createManifest([{
                        id: 0,
                        mimeType: Constants.VIDEO,
                        [DashConstants.REPRESENTATION]:
                            createRepresentationsWithDescriptors(descriptor, representations)
                    }]);

                    const mediaInfos = getMediaInfos(Constants.VIDEO, manifest);

                    expect(mediaInfos).toHaveLength(1);
                    expect(mediaInfos[0].representationCount).toBe(representations.length);
                    expect(mediaInfos[0].codec).not.toBeNull();
                    expect(mediaInfos[0][property]).toEqual([]);
                });
            });

            it('fills the audio channel configuration of the AdaptationSet', () => {
                const manifest = createManifest([{
                    id: 0,
                    mimeType: Constants.AUDIO,
                    [DashConstants.AUDIO_CHANNEL_CONFIGURATION]: [
                        { schemeIdUri: 'urn:mpeg:mpegB:cicp:ChannelConfiguration', value: '6' },
                        { schemeIdUri: 'tag:dolby.com,2014:dash:audio_channel_configuration:2011', value: '0xF801' }
                    ]
                }]);

                const mediaInfos = getMediaInfos(Constants.AUDIO, manifest);

                expect(mediaInfos).toHaveLength(1);
                const audioChannelConfiguration = mediaInfos[0].audioChannelConfiguration;
                expect(audioChannelConfiguration).toHaveLength(2);
                expect(audioChannelConfiguration[0]).toBeInstanceOf(DescriptorType);
                expect(audioChannelConfiguration[0].schemeIdUri).toBe('urn:mpeg:mpegB:cicp:ChannelConfiguration');
                expect(audioChannelConfiguration[0].value).toBe('6');
                expect(audioChannelConfiguration[1].schemeIdUri)
                    .toBe('tag:dolby.com,2014:dash:audio_channel_configuration:2011');
                expect(audioChannelConfiguration[1].value).toBe('0xF801');
            });

            it('leaves roles, accessibility and viewpoint empty when they are not defined', () => {
                const manifest = createManifest([{
                    id: 0,
                    mimeType: Constants.AUDIO,
                    [DashConstants.AUDIO_CHANNEL_CONFIGURATION]: [
                        { schemeIdUri: 'urn:mpeg:mpegB:cicp:ChannelConfiguration', value: '6' }
                    ]
                }]);

                const mediaInfos = getMediaInfos(Constants.AUDIO, manifest);

                expect(mediaInfos).toHaveLength(1);
                expect(mediaInfos[0].roles).toEqual([]);
                expect(mediaInfos[0].accessibility).toEqual([]);
                expect(mediaInfos[0].viewpoint).toEqual([]);
            });

            describe('with audio channel configuration and viewpoint on the Representations', () => {
                function createManifestWithRepresentationDescriptors() {
                    return createManifest([{
                        id: 0,
                        mimeType: Constants.AUDIO,
                        [DashConstants.REPRESENTATION]: [
                            {
                                id: 11,
                                bandwidth: 128000,
                                [DashConstants.AUDIO_CHANNEL_CONFIGURATION]: [
                                    { schemeIdUri: 'urn:mpeg:mpegB:cicp:ChannelConfiguration', value: '6' },
                                    {
                                        schemeIdUri: 'urn:mpeg:dash:23003:3:audio_channel_configuration:2011',
                                        value: '6'
                                    },
                                    {
                                        schemeIdUri: 'tag:dolby.com,2014:dash:audio_channel_configuration:2011',
                                        value: '0xF801'
                                    }
                                ]
                            },
                            {
                                id: 12,
                                bandwidth: 96000,
                                [DashConstants.AUDIO_CHANNEL_CONFIGURATION]: [
                                    { schemeIdUri: 'urn:mpeg:mpegB:cicp:ChannelConfiguration', value: '21' },
                                    { schemeIdUri: 'urn:mpeg:mpegB:cicp:ChannelConfiguration', value: '2' },
                                    {
                                        schemeIdUri: 'urn:mpeg:dash:23003:3:audio_channel_configuration:2011',
                                        value: '2'
                                    },
                                    {
                                        schemeIdUri: 'tag:dolby.com,2014:dash:audio_channel_configuration:2011',
                                        value: '0xA000'
                                    }
                                ]
                            }
                        ],
                        [DashConstants.VIEWPOINT]: [
                            { schemeIdUri: 'urn:scheme:viewpoint', value: 'VP1' },
                            { schemeIdUri: 'urn:scheme:viewpoint', value: 'VP2' }
                        ]
                    }]);
                }

                it('takes the audio channel configuration of the Representation with the lowest bandwidth', () => {
                    const mediaInfos = getMediaInfos(Constants.AUDIO, createManifestWithRepresentationDescriptors());

                    expect(mediaInfos).toHaveLength(1);
                    const audioChannelConfiguration = mediaInfos[0].audioChannelConfiguration;
                    expect(audioChannelConfiguration).toHaveLength(4);
                    expect(audioChannelConfiguration[0]).toBeInstanceOf(DescriptorType);
                    expect(audioChannelConfiguration[3].schemeIdUri)
                        .toBe('tag:dolby.com,2014:dash:audio_channel_configuration:2011');
                    expect(audioChannelConfiguration[3].value).toBe('0xA000');
                });

                it('fills the viewpoint', () => {
                    const mediaInfos = getMediaInfos(Constants.AUDIO, createManifestWithRepresentationDescriptors());

                    expect(mediaInfos).toHaveLength(1);
                    const viewpoint = mediaInfos[0].viewpoint;
                    expect(viewpoint).toHaveLength(2);
                    expect(viewpoint[0]).toBeInstanceOf(DescriptorType);
                    expect(viewpoint[0]).toEqual(expect.objectContaining({
                        schemeIdUri: 'urn:scheme:viewpoint', value: 'VP1', id: null
                    }));
                    expect(viewpoint[1]).toBeInstanceOf(DescriptorType);
                    expect(viewpoint[1]).toEqual(expect.objectContaining({
                        schemeIdUri: 'urn:scheme:viewpoint', value: 'VP2', id: null
                    }));
                });
            });

            it('fills the roles', () => {
                const mediaInfos = getMediaInfos(Constants.AUDIO, createAudioManifest());

                expect(mediaInfos).toHaveLength(2);
                expect(mediaInfos[0].roles).toHaveLength(1);
                expect(mediaInfos[0].roles[0]).toBeInstanceOf(DescriptorType);
                expect(mediaInfos[0].roles[0].schemeIdUri).toBe('urn:mpeg:dash:role:2011');
                expect(mediaInfos[0].roles[0].value).toBe('main');
            });

            it('fills the accessibility and flags embedded captions', () => {
                const mediaInfos = getMediaInfos(Constants.VIDEO, createVideoWithEmbeddedSubtitlesManifest());

                expect(mediaInfos).toHaveLength(2);
                expect(mediaInfos[0].roles).toEqual([]);
                expect(mediaInfos[0].accessibility).toHaveLength(1);
                expect(mediaInfos[0].accessibility[0]).toBeInstanceOf(DescriptorType);
                expect(mediaInfos[0].accessibility[0].schemeIdUri).toBe('urn:scte:dash:cc:cea-608:2015');
                expect(mediaInfos[0].accessibility[0].value).toBe('CC1=eng;CC3=swe');
                expect(mediaInfos[0].embeddedCaptions).toBe(true);
                expect(mediaInfos[1].accessibility).toHaveLength(0);
            });
        });

        it('returns no mediaInfo when the streamInfo does not belong to a period of the manifest', () => {
            const dashAdapter = createUnderTest();

            const mediaInfos = dashAdapter.getAllMediaInfoForType({ id: 'unknown', index: 0 }, Constants.AUDIO,
                createAudioManifest());

            expect(mediaInfos).toEqual([]);
        });

        it('returns an empty array for type text when no streamInfo is given', () => {
            const dashAdapter = createLoadedAdapter(createVideoWithEmbeddedSubtitlesManifest());

            expect(dashAdapter.getAllMediaInfoForType(null, Constants.TEXT)).toEqual([]);
        });

        describe('embedded CEA-608 captions', () => {
            const CEA_608_SCHEME = 'urn:scte:dash:cc:cea-608:2015';

            function getEmbeddedTextTracks(accessibility) {
                const dashAdapter = createUnderTest();
                const manifest = createManifest([
                    { id: 'v0', mimeType: Constants.VIDEO, Accessibility: accessibility }
                ]);
                return dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.TEXT, manifest);
            }

            [
                {
                    title: 'channels with languages',
                    accessibility: [{ schemeIdUri: CEA_608_SCHEME, value: 'CC1=eng;CC3=swe' }],
                    expected: [{ id: 'CC1', index: 101, lang: 'en' }, { id: 'CC3', index: 103, lang: 'sv' }]
                },
                {
                    title: 'languages only, numbering the channels',
                    accessibility: [{ schemeIdUri: CEA_608_SCHEME, value: 'eng;deu' }],
                    expected: [{ id: 'CC1', index: 101, lang: 'en' }, { id: 'CC2', index: 102, lang: 'de' }]
                },
                {
                    title: 'no value, as CC1 in English',
                    accessibility: [{ schemeIdUri: CEA_608_SCHEME }],
                    expected: [{ id: 'CC1', index: 101, lang: 'en' }]
                },
                {
                    title: 'no value followed by a second descriptor, using only the first one',
                    accessibility: [{ schemeIdUri: CEA_608_SCHEME }, { schemeIdUri: CEA_608_SCHEME, value: 'CC2=deu' }],
                    expected: [{ id: 'CC1', index: 101, lang: 'en' }]
                },
                {
                    title: 'another accessibility scheme, creating no track',
                    accessibility: [{ schemeIdUri: 'urn:tva:metadata:cs:AudioPurposeCS:2007', value: '1' }],
                    expected: []
                }
            ].forEach(({ title, accessibility, expected }) => {
                it(`creates the text tracks for a descriptor with ${title}`, () => {
                    const mediaInfos = getEmbeddedTextTracks(accessibility);

                    expect(mediaInfos.map(({ id, index, lang }) => ({ id, index, lang }))).toEqual(expected);
                });
            });

            it('marks the embedded tracks as caption text tracks', () => {
                const mediaInfos = getEmbeddedTextTracks([{ schemeIdUri: CEA_608_SCHEME, value: 'CC1=eng' }]);

                expect(mediaInfos).toEqual([expect.objectContaining({
                    type: Constants.TEXT,
                    codec: 'cea-608-in-SEI',
                    isEmbedded: true,
                    isFragmented: false,
                    roles: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'caption' }]
                })]);
            });
        });

        it('returns the thumbnail AdaptationSets as image mediaInfos', () => {
            const dashAdapter = createUnderTest();
            const manifest = createManifest([{
                id: 'i0',
                mimeType: 'image/jpeg',
                contentType: Constants.IMAGE,
                Representation: [{
                    id: 'thumbnails',
                    bandwidth: 1000,
                    EssentialProperty: [{ schemeIdUri: 'http://dashif.org/thumbnail_tile', value: '10x1' }]
                }]
            }]);

            const mediaInfos = dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.IMAGE, manifest);

            expect(mediaInfos).toEqual([expect.objectContaining({ id: 'i0', type: Constants.IMAGE })]);
        });

        it('returns the type enhancement for an AdaptationSet with an enhancement codec', () => {
            const dashAdapter = createUnderTest();
            const manifest = createManifest([{
                id: 'e0',
                mimeType: 'video/mp4',
                Representation: [{ id: 'r0', bandwidth: 1000, codecs: 'lvc1.1' }]
            }]);

            const mediaInfos = dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.VIDEO, manifest);

            expect(mediaInfos).toEqual([expect.objectContaining({ id: 'e0', type: Constants.ENHANCEMENT })]);
        });

        describe('preselections', () => {
            function createPreselectionManifest() {
                return createManifest([
                    { id: '0', mimeType: Constants.VIDEO },
                    {
                        id: '1',
                        mimeType: Constants.AUDIO,
                        Representation: [{ id: 101, mimeType: Constants.AUDIO, codecs: 'codec1', bandwidth: 128000 }]
                    }
                ], { Preselection: [{ id: '10', tag: 't10', preselectionComponents: '1' }] });
            }

            it('adds the preselections of the type to the mediaInfos', () => {
                const dashAdapter = createUnderTest();

                const mediaInfos = dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.AUDIO,
                    createPreselectionManifest());

                expect(mediaInfos.map(({ id, isPreselection }) => ({ id, isPreselection }))).toEqual([
                    { id: '1', isPreselection: false },
                    { id: '10', isPreselection: true }
                ]);
                expect(mediaInfos[1].tag).toBe('t10');
            });

            it('does not add preselections of another type', () => {
                const dashAdapter = createUnderTest();

                const mediaInfos = dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.VIDEO,
                    createPreselectionManifest());

                expect(mediaInfos.map(({ id }) => id)).toEqual(['0']);
            });

            it('does not add preselections when includePreselectionsInMediainfoArray is disabled', () => {
                Settings(context).getInstance().update({ streaming: { includePreselectionsInMediainfoArray: false } });
                const dashAdapter = createUnderTest();

                const mediaInfos = dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.AUDIO,
                    createPreselectionManifest());

                expect(mediaInfos.map(({ id }) => id)).toEqual(['1']);
            });
        });

        describe('content protection', () => {
            const WIDEVINE_SCHEME = 'urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed';
            const PLAYREADY_SCHEME = 'urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95';

            function getProtectedMediaInfo(adaptationContentProtection) {
                const dashAdapter = createUnderTest();
                const manifest = createManifest([{
                    id: 'v0',
                    mimeType: Constants.VIDEO,
                    ContentProtection: adaptationContentProtection,
                    Representation: [{ id: 'r0', bandwidth: 1000 }]
                }], {
                    ContentProtection: [
                        { schemeIdUri: WIDEVINE_SCHEME, refId: 'widevine', value: 'Widevine', pssh: 'AAAA' }
                    ]
                });
                return dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.VIDEO, manifest)[0];
            }

            it('resolves references, applies the default KID and collects the normalized key ids', () => {
                const mediaInfo = getProtectedMediaInfo([
                    {
                        schemeIdUri: 'urn:mpeg:dash:mp4protection:2011',
                        value: 'cenc',
                        'cenc:default_KID': '10000000-1000-1000-1000-1000000000AB'
                    },
                    { ref: 'widevine' },
                    { schemeIdUri: PLAYREADY_SCHEME, ref: 'unknown' }
                ]);

                const contentProtection = mediaInfo.contentProtection;
                expect(contentProtection).toHaveLength(3);
                expect(contentProtection[1]).toEqual(expect.objectContaining({
                    schemeIdUri: WIDEVINE_SCHEME,
                    value: 'Widevine',
                    pssh: 'AAAA'
                }));
                expect(contentProtection[2]).toEqual(
                    expect.objectContaining({ schemeIdUri: PLAYREADY_SCHEME, pssh: null }));
                expect(contentProtection.map((cp) => cp.keyId)).toEqual(new Array(3).fill(
                    '10000000-1000-1000-1000-1000000000AB'));
                expect([...mediaInfo.normalizedKeyIds]).toEqual(['100000001000100010001000000000ab']);
            });

            it('leaves the key ids empty when no ContentProtection has a default KID', () => {
                const mediaInfo = getProtectedMediaInfo([{ schemeIdUri: PLAYREADY_SCHEME, value: 'MSPR 2.0' }]);

                expect(mediaInfo.contentProtection.map((cp) => cp.keyId)).toEqual([null]);
                expect(mediaInfo.normalizedKeyIds.size).toBe(0);
            });
        });
    });

    describe('getFragmentDurationForLiveDelayCalculation', () => {
        const ssrVideoAdaptation = {
            id: 0,
            mimeType: Constants.VIDEO,
            [DashConstants.REPRESENTATION]: [{
                id: 'v0',
                bandwidth: 1000000,
                SegmentTemplate: { duration: 8000, timescale: 1000, k: 16, media: '$Number$_$SubNumber$.m4s' }
            }]
        };
        const plainAudioAdaptation = {
            id: 1,
            mimeType: Constants.AUDIO,
            [DashConstants.REPRESENTATION]: [{
                id: 'a0',
                bandwidth: 128000,
                SegmentTemplate: { duration: 8000, timescale: 1000, media: '$Number$.m4s' }
            }]
        };
        const ssrAudioAdaptation = {
            id: 1,
            mimeType: Constants.AUDIO,
            [DashConstants.REPRESENTATION]: [{
                id: 'a0',
                bandwidth: 128000,
                SegmentTemplate: { duration: 8000, timescale: 1000, k: 16, media: '$Number$_$SubNumber$.m4s' }
            }]
        };
        const plainTextAdaptation = {
            id: 2,
            mimeType: 'application/ttml+xml',
            [DashConstants.REPRESENTATION]: [{
                id: 't0',
                bandwidth: 1000,
                SegmentTemplate: { duration: 8000, timescale: 1000, media: '$Number$.m4s' }
            }]
        };

        function createTimelineVideoAdaptation(sElements) {
            return {
                id: 0,
                mimeType: Constants.VIDEO,
                [DashConstants.REPRESENTATION]: [{
                    id: 'v0',
                    bandwidth: 1000000,
                    SegmentTemplate: {
                        timescale: 1000,
                        media: '$Time$_$SubNumber$.m4s',
                        SegmentTimeline: { S: sElements }
                    }
                }]
            };
        }

        function createStreamInfo(maxFragmentDuration, periodIndex = 0) {
            return {
                id: 'defaultId_' + periodIndex,
                index: periodIndex,
                manifestInfo: maxFragmentDuration !== undefined ? { maxFragmentDuration } : undefined
            };
        }

        [
            {
                title: 'the full segment duration when only some AdaptationSets use partial segments',
                adaptations: () => [ssrVideoAdaptation, plainAudioAdaptation],
                maxFragmentDuration: 8,
                expected: 8
            },
            {
                title: 'the partial segment duration when all AdaptationSets use partial segments',
                adaptations: () => [ssrVideoAdaptation, ssrAudioAdaptation],
                maxFragmentDuration: 8,
                expected: 0.5
            },
            {
                title: 'the full segment duration when a fragmented text AdaptationSet does not use partial segments',
                adaptations: () => [ssrVideoAdaptation, ssrAudioAdaptation, plainTextAdaptation],
                maxFragmentDuration: 8,
                expected: 8
            },
            {
                title: 'the partial segment duration for a SegmentTimeline with S@k',
                adaptations: () => [createTimelineVideoAdaptation([{ t: 0, d: 8000, k: 16 }])],
                maxFragmentDuration: 8,
                expected: 0.5
            },
            {
                title: 'the full segment duration for a SegmentTimeline whose live edge S element has no @k',
                adaptations: () => [createTimelineVideoAdaptation([{ t: 0, d: 8000, k: 16 }, { t: 8000, d: 8000 }])],
                maxFragmentDuration: 8,
                expected: 8
            },
            {
                title: 'manifestInfo.maxFragmentDuration without partial segments',
                adaptations: () => [plainAudioAdaptation],
                maxFragmentDuration: 6,
                expected: 6
            },
            {
                title: 'manifestInfo.maxFragmentDuration when the Representations have no segment duration',
                adaptations: () => [{ id: 0, mimeType: Constants.VIDEO }],
                maxFragmentDuration: 6,
                expected: 6
            }
        ].forEach(({ title, adaptations, maxFragmentDuration, expected }) => {
            it(`returns ${title}`, () => {
                const dashAdapter = createUnderTest();
                dashAdapter.updatePeriods(createManifest(structuredClone(adaptations())));

                const duration = dashAdapter.getFragmentDurationForLiveDelayCalculation(
                    createStreamInfo(maxFragmentDuration));

                expect(duration).toBe(expected);
            });
        });

        it('only considers the period the given streamInfo belongs to', () => {
            const dashAdapter = createUnderTest();
            dashAdapter.updatePeriods({
                loadedTime: new Date(),
                mediaPresentationDuration: 20,
                Period: [
                    { start: 0, duration: 10, AdaptationSet: structuredClone([plainAudioAdaptation]) },
                    { start: 10, AdaptationSet: structuredClone([ssrVideoAdaptation, ssrAudioAdaptation]) }
                ]
            });

            expect(dashAdapter.getFragmentDurationForLiveDelayCalculation(createStreamInfo(8, 1))).toBe(0.5);
            expect(dashAdapter.getFragmentDurationForLiveDelayCalculation(createStreamInfo(8, 0))).toBe(8);
        });

        it('returns NaN when no periods and no manifestInfo are available', () => {
            const dashAdapter = createUnderTest();

            expect(dashAdapter.getFragmentDurationForLiveDelayCalculation(createStreamInfo())).toBeNaN();
        });

        it('returns NaN when no streamInfo is given', () => {
            const dashAdapter = createLoadedAdapter(createManifest(structuredClone([ssrVideoAdaptation])));

            expect(dashAdapter.getFragmentDurationForLiveDelayCalculation(null)).toBeNaN();
        });

        it('ignores AdaptationSets that are not audio, video or text', () => {
            const thumbnailAdaptation = {
                id: 3,
                mimeType: 'image/jpeg',
                contentType: Constants.IMAGE,
                [DashConstants.REPRESENTATION]: [{
                    id: 'i0',
                    bandwidth: 1000,
                    EssentialProperty: [{ schemeIdUri: 'http://dashif.org/thumbnail_tile', value: '10x1' }],
                    SegmentTemplate: { duration: 8000, timescale: 1000, media: '$Number$.jpg' }
                }]
            };
            const dashAdapter = createLoadedAdapter(createManifest(
                structuredClone([ssrVideoAdaptation, ssrAudioAdaptation, thumbnailAdaptation])));

            expect(dashAdapter.getFragmentDurationForLiveDelayCalculation(createStreamInfo(8))).toBe(0.5);
        });

        it('ignores Representations without a segment duration', () => {
            const videoWithoutSegmentDuration = {
                id: 4,
                mimeType: Constants.VIDEO,
                [DashConstants.REPRESENTATION]: [{ id: 'v1', bandwidth: 2000000 }]
            };
            const dashAdapter = createLoadedAdapter(createManifest(
                structuredClone([ssrVideoAdaptation, ssrAudioAdaptation, videoWithoutSegmentDuration])));

            expect(dashAdapter.getFragmentDurationForLiveDelayCalculation(createStreamInfo(8))).toBe(0.5);
        });

        it('falls back to manifestInfo.maxFragmentDuration and warns when the AdaptationSets cannot be read', () => {
            const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() };
            vi.spyOn(Debug(context).getInstance(), 'getLogger').mockReturnValue(logger);
            const dashAdapter = createLoadedAdapter(createManifest(structuredClone([ssrVideoAdaptation])));
            vi.spyOn(DashManifestModel(context).getInstance(), 'getAdaptationsForPeriod').mockImplementation(() => {
                throw new Error('broken period');
            });

            const duration = dashAdapter.getFragmentDurationForLiveDelayCalculation(createStreamInfo(6));

            expect(duration).toBe(6);
            expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('broken period'));
        });
    });

    describe('getPatchLocation', () => {
        const NOW = new Date('2026-01-01T12:00:00Z');
        const patchLocationWithTtl = {
            __children: [{ '#text': 'foobar' }],
            '__text': 'foobar',
            ttl: 60 * 5 // 5 minute validity period
        };
        const patchLocationWithoutTtl = {
            __children: [{ '#text': 'foobar' }],
            '__text': 'foobar'
        };

        function minutesBeforeNow(minutes) {
            return new Date(NOW.getTime() - minutes * 60 * 1000).toISOString();
        }

        beforeEach(() => {
            vi.useFakeTimers({ now: NOW });
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        [
            { title: 'present and not expired', ageInMinutes: 1, patchLocation: patchLocationWithTtl },
            { title: 'present and never expiring', ageInMinutes: 120, patchLocation: patchLocationWithoutTtl }
        ].forEach(({ title, ageInMinutes, patchLocation }) => {
            it(`returns the patch location when it is ${title}`, () => {
                const dashAdapter = createUnderTest();
                const manifest = {
                    [DashConstants.PUBLISH_TIME]: minutesBeforeNow(ageInMinutes),
                    PatchLocation: [{ ...patchLocation }]
                };

                const patchLocations = dashAdapter.getPatchLocation(manifest);

                expect(patchLocations[0].url).toBe('foobar');
            });
        });

        [
            {
                title: 'it is expired',
                manifest: () => ({
                    [DashConstants.PUBLISH_TIME]: minutesBeforeNow(10),
                    PatchLocation: [{ ...patchLocationWithTtl }]
                })
            },
            { title: 'it is not present', manifest: () => ({ [DashConstants.PUBLISH_TIME]: NOW.toISOString() }) },
            {
                title: 'the manifest has no publish time',
                manifest: () => ({ PatchLocation: [{ ...patchLocationWithTtl }] })
            }
        ].forEach(({ title, manifest }) => {
            it(`returns no patch location when ${title}`, () => {
                const dashAdapter = createUnderTest();

                expect(dashAdapter.getPatchLocation(manifest())).toEqual([]);
            });
        });
    });

    describe('isPatchValid', () => {
        const PUBLISH_TIME = new Date('2026-01-01T12:00:00Z');
        const LATER_PUBLISH_TIME = new Date(PUBLISH_TIME.getTime() + 100);
        const EVEN_LATER_PUBLISH_TIME = new Date(PUBLISH_TIME.getTime() + 200);

        function createManifestForPatch(overrides = {}) {
            return {
                [DashConstants.ID]: 'foobar',
                [DashConstants.PUBLISH_TIME]: PUBLISH_TIME.toISOString(),
                ...overrides
            };
        }

        function createPatch(overrides = {}) {
            return {
                [DashConstants.ORIGINAL_MPD_ID]: 'foobar',
                [DashConstants.ORIGINAL_PUBLISH_TIME]: PUBLISH_TIME.toISOString(),
                [DashConstants.PUBLISH_TIME]: LATER_PUBLISH_TIME.toISOString(),
                ...overrides
            };
        }

        function without(object, key) {
            const copy = { ...object };
            delete copy[key];
            return copy;
        }

        [
            { title: 'no patch is given', manifest: () => createManifestForPatch(), patch: () => undefined },
            { title: 'no manifest is given', manifest: () => undefined, patch: () => createPatch() },
            {
                title: 'the manifest has no id',
                manifest: () => ({ [DashConstants.PUBLISH_TIME]: PUBLISH_TIME }),
                patch: () => createPatch()
            },
            {
                title: 'the patch has no manifest id',
                manifest: () => createManifestForPatch(),
                patch: () => without(createPatch(), DashConstants.ORIGINAL_MPD_ID)
            },
            {
                title: 'the manifest has no publish time',
                manifest: () => without(createManifestForPatch(), DashConstants.PUBLISH_TIME),
                patch: () => createPatch()
            },
            {
                title: 'the patch has no original publish time',
                manifest: () => createManifestForPatch(),
                patch: () => without(createPatch(), DashConstants.ORIGINAL_PUBLISH_TIME)
            },
            {
                title: 'both objects miss their ids',
                manifest: () => without(createManifestForPatch(), DashConstants.ID),
                patch: () => without(createPatch(), DashConstants.ORIGINAL_MPD_ID)
            },
            {
                title: 'both objects miss the MPD publish times',
                manifest: () => without(createManifestForPatch(), DashConstants.PUBLISH_TIME),
                patch: () => without(createPatch({ [DashConstants.PUBLISH_TIME]: PUBLISH_TIME.toISOString() }),
                    DashConstants.ORIGINAL_PUBLISH_TIME)
            },
            {
                title: 'the patch misses the new publish time',
                manifest: () => createManifestForPatch(),
                patch: () => without(createPatch(), DashConstants.PUBLISH_TIME)
            },
            {
                title: 'the ids do not match',
                manifest: () => createManifestForPatch(),
                patch: () => createPatch({ [DashConstants.ORIGINAL_MPD_ID]: 'bazqux' })
            },
            {
                title: 'the publish times do not match',
                manifest: () => createManifestForPatch(),
                patch: () => createPatch({
                    [DashConstants.ORIGINAL_PUBLISH_TIME]: LATER_PUBLISH_TIME.toISOString(),
                    [DashConstants.PUBLISH_TIME]: EVEN_LATER_PUBLISH_TIME.toISOString()
                })
            },
            {
                title: 'the new publish time is not later than the previous one',
                manifest: () => createManifestForPatch(),
                patch: () => createPatch({ [DashConstants.PUBLISH_TIME]: PUBLISH_TIME.toISOString() })
            }
        ].forEach(({ title, manifest, patch }) => {
            it(`considers the patch invalid when ${title}`, () => {
                const dashAdapter = createUnderTest();

                expect(dashAdapter.isPatchValid(manifest(), patch())).toBe(false);
            });
        });

        it('considers the patch valid when ids and publish times match and the new publish time is later', () => {
            const dashAdapter = createUnderTest();

            expect(dashAdapter.isPatchValid(createManifestForPatch(), createPatch())).toBe(true);
        });
    });

    describe('applyPatchToManifest', () => {
        const patchHelper = new PatchHelper();

        function applyPatch(manifest, operations) {
            const dashAdapter = createUnderTest();
            dashAdapter.applyPatchToManifest(manifest, patchHelper.generatePatch('foobar', operations));
        }

        it('adds an element to a structure without siblings', () => {
            const manifest = {};
            const addedPeriod = { id: 'foo', tagName: 'Period' };

            applyPatch(manifest, [{ action: 'add', selector: '/MPD', children: [addedPeriod] }]);

            expect(manifest.Period).toEqual([addedPeriod]);
        });

        it('adds an element to a structure with a single sibling', () => {
            const originalPeriod = { id: 'foo', tagName: 'Period' };
            const addedPeriod = { id: 'bar', tagName: 'Period' };
            const manifest = { Period: [originalPeriod] };

            applyPatch(manifest, [{ action: 'add', selector: '/MPD', children: [addedPeriod] }]);

            expect(manifest.Period).toEqual([originalPeriod, addedPeriod]);
        });

        [
            { position: undefined, title: 'appends implicitly', expectedOrder: ['foo', 'bar', 'baz'] },
            { position: 'prepend', title: 'prepends', expectedOrder: ['baz', 'foo', 'bar'] }
        ].forEach(({ position, title, expectedOrder }) => {
            it(`${title} an added element to its siblings`, () => {
                const manifest = { Period: [{ id: 'foo' }, { id: 'bar' }] };
                const operation = { action: 'add', selector: '/MPD', children: [{ id: 'baz', tagName: 'Period' }] };
                if (position) {
                    operation.position = position;
                }

                applyPatch(manifest, [operation]);

                expect(manifest.Period.map((period) => period.id)).toEqual(expectedOrder);
            });
        });

        [
            { position: 'before', expectedOrder: ['foo', 'qux', 'bar', 'baz'] },
            { position: 'after', expectedOrder: ['foo', 'bar', 'qux', 'baz'] }
        ].forEach(({ position, expectedOrder }) => {
            it(`adds an element ${position} the selected sibling`, () => {
                const manifest = { Period: [{ id: 'foo' }, { id: 'bar' }, { id: 'baz' }] };

                applyPatch(manifest, [{
                    action: 'add',
                    selector: '/MPD/Period[2]',
                    position,
                    children: [{ id: 'qux', tagName: 'Period' }]
                }]);

                expect(manifest.Period.map((period) => period.id)).toEqual(expectedOrder);
            });
        });

        [
            { title: 'adds a missing attribute', originalPeriod: {}, expectedId: 'foo' },
            { title: 'replaces an existing attribute on add', originalPeriod: { id: 'foo' }, expectedId: 'bar' }
        ].forEach(({ title, originalPeriod, expectedId }) => {
            it(title, () => {
                const period = { ...originalPeriod };
                const manifest = { Period: [period] };

                applyPatch(manifest, [{ action: 'add', selector: '/MPD/Period[1]', type: '@id', text: expectedId }]);

                expect(period.id).toBe(expectedId);
            });
        });

        it('replaces an element with siblings', () => {
            const originalPeriods = [{ id: 'foo' }, { id: 'bar' }, { id: 'baz' }];
            const replacementPeriod = { id: 'qux', tagName: 'Period' };
            const manifest = { Period: originalPeriods.slice() };

            applyPatch(manifest, [{ action: 'replace', selector: '/MPD/Period[2]', children: [replacementPeriod] }]);

            expect(manifest.Period).toEqual([originalPeriods[0], replacementPeriod, originalPeriods[2]]);
        });

        it('replaces an element without siblings', () => {
            const replacementPeriod = { id: 'bar', tagName: 'Period' };
            const manifest = { Period: [{ id: 'foo' }] };

            applyPatch(manifest, [{ action: 'replace', selector: '/MPD/Period[1]', children: [replacementPeriod] }]);

            expect(manifest.Period).toEqual([replacementPeriod]);
        });

        it('replaces an attribute', () => {
            const originalPeriod = { id: 'foo' };
            const manifest = { Period: [originalPeriod] };

            applyPatch(manifest, [{ action: 'replace', selector: '/MPD/Period[1]/@id', text: 'bar' }]);

            expect(originalPeriod.id).toBe('bar');
        });

        [
            { title: 'leaving multiple siblings', ids: ['foo', 'bar', 'baz'], expectedIds: ['foo', 'baz'] },
            { title: 'leaving one sibling', ids: ['foo', 'bar'], expectedIds: ['foo'] }
        ].forEach(({ title, ids, expectedIds }) => {
            it(`removes an element ${title}`, () => {
                const manifest = { Period: ids.map((id) => ({ id })) };

                applyPatch(manifest, [{ action: 'remove', selector: '/MPD/Period[2]' }]);

                expect(manifest.Period.map((period) => period.id)).toEqual(expectedIds);
            });
        });

        it('removes the element key when no sibling is left', () => {
            const manifest = { Period: [{ id: 'foo' }] };

            applyPatch(manifest, [{ action: 'remove', selector: '/MPD/Period[1]' }]);

            expect(manifest).not.toHaveProperty('Period');
        });

        it('removes an attribute', () => {
            const originalPeriod = { id: 'foo', start: 'bar' };
            const manifest = { Period: [originalPeriod] };

            applyPatch(manifest, [{ action: 'remove', selector: '/MPD/Period[1]/@start' }]);

            expect(originalPeriod).not.toHaveProperty('start');
            expect(manifest.Period).toEqual([originalPeriod]);
        });

        it('applies multiple operations in order', () => {
            const originalPeriods = [{ id: 'foo' }, { id: 'bar' }];
            const newPeriod = { id: 'baz', tagName: 'Period' };
            const manifest = { Period: originalPeriods.slice() };

            applyPatch(manifest, [
                { action: 'add', selector: '/MPD/Period[1]', type: '@start', text: 'findme' },
                { action: 'add', selector: '/MPD/Period[2]', position: 'before', children: [newPeriod] },
                { action: 'replace', selector: '/MPD/Period[3]/@id', text: 'qux' },
                { action: 'remove', selector: '/MPD/Period[@start="findme"]' }
            ]);

            expect(originalPeriods[0].start).toBe('findme');
            expect(originalPeriods[1].id).toBe('qux');
            expect(manifest.Period).toEqual([newPeriod, originalPeriods[1]]);
        });

        it('ignores operations whose selector does not match', () => {
            const originalPeriods = [{ id: 'foo' }, { id: 'bar' }];
            const manifest = { Period: originalPeriods.slice() };

            applyPatch(manifest, [
                { action: 'add', selector: '/MPD/Period[1]', type: '@start', text: 'findme' },
                { action: 'replace', selector: '/MPD/Period[@id="nothere"]/@id', text: 'nochange' },
                { action: 'replace', selector: '/MPD/Period[2]/@id', text: 'baz' }
            ]);

            expect(originalPeriods[0].start).toBe('findme');
            expect(originalPeriods[1].id).toBe('baz');
            expect(manifest.Period).toEqual(originalPeriods);
        });

        it('removes an element that is not stored as an array', () => {
            const manifest = { Location: 'https://cdn.example.com/manifest.mpd', Period: [{ id: 'foo' }] };

            applyPatch(manifest, [{ action: 'remove', selector: '/MPD/Location' }]);

            expect(manifest).not.toHaveProperty('Location');
            expect(manifest.Period).toEqual([{ id: 'foo' }]);
        });

        it('replaces the text of an element', () => {
            const location = { __text: 'https://cdn-a.example.com/manifest.mpd' };
            const manifest = { Location: [location] };

            applyPatch(manifest, [{
                action: 'replace',
                selector: '/MPD/Location[1]/text()',
                text: 'https://cdn-b.example.com/manifest.mpd'
            }]);

            expect(location.__text).toBe('https://cdn-b.example.com/manifest.mpd');
        });

        it('adds an element of another type after the existing children', () => {
            const period = { id: 'foo', AdaptationSet: [{ id: 'a' }] };
            const manifest = { Period: [period] };
            const addedSet = { id: 'b', tagName: 'AdaptationSet' };

            applyPatch(manifest, [{ action: 'add', selector: '/MPD/Period[1]', children: [addedSet] }]);

            expect(period.AdaptationSet.map((adaptationSet) => adaptationSet.id)).toEqual(['a', 'b']);
        });

        it('throws when replacing an element that is not stored as an array', () => {
            const adaptationSet = { id: 'a', SegmentTemplate: { media: 'old_$Number$.m4s' } };
            const manifest = { Period: [{ id: 'foo', AdaptationSet: [adaptationSet] }] };

            // Current behaviour, not the intended one (#5285): single child elements (for example SegmentTemplate) are
            // objects in the parsed manifest, and (target[name] || []).indexOf(leaf) fails on them
            expect(() => applyPatch(manifest, [{
                action: 'replace',
                selector: '/MPD/Period[1]/AdaptationSet[1]/SegmentTemplate',
                children: [{ media: 'new_$Number$.m4s', tagName: 'SegmentTemplate' }]
            }])).toThrow(TypeError);
            expect(adaptationSet.SegmentTemplate).toEqual({ media: 'old_$Number$.m4s' });
        });
    });

    describe('areMediaInfosEqual', () => {
        let dashAdapter;
        let mediaInfos;

        beforeEach(() => {
            dashAdapter = createUnderTest();
            mediaInfos = dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.VIDEO, createManifest([
                {
                    id: 0,
                    mimeType: Constants.VIDEO,
                    Role: [],
                    Accessibility: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'description' }],
                    SupplementalProperty: [
                        { schemeIdUri: 'test:scheme', value: 'value1' },
                        { schemeIdUri: 'test:scheme', value: 'value2' }
                    ],
                    [DashConstants.AUDIO_CHANNEL_CONFIGURATION]: [
                        { schemeIdUri: 'tag:dolby.com,2014:dash:audio_channel_configuration:2011', value: '0xF801' }
                    ]
                },
                {
                    id: 1,
                    mimeType: Constants.VIDEO,
                    Role: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'main' }],
                    Accessibility: [],
                    SupplementalProperty: [
                        { schemeIdUri: 'test:scheme', value: 'value1' },
                        { schemeIdUri: 'test:scheme', value: 'value4' }
                    ],
                    [DashConstants.AUDIO_CHANNEL_CONFIGURATION]: [
                        { schemeIdUri: 'urn:mpeg:mpegB:cicp:ChannelConfiguration', value: '6' }
                    ]
                }
            ]));
        });

        it('returns false when the first mediaInfo is not set', () => {
            expect(dashAdapter.areMediaInfosEqual(null, mediaInfos[0])).toBe(false);
        });

        it('returns false when the second mediaInfo is not set', () => {
            expect(dashAdapter.areMediaInfosEqual(mediaInfos[0], null)).toBe(false);
        });

        it('returns true when the mediaInfos are equal', () => {
            expect(dashAdapter.areMediaInfosEqual(mediaInfos[0], mediaInfos[0])).toBe(true);
        });

        it('returns false when the mediaInfos are not equal', () => {
            expect(dashAdapter.areMediaInfosEqual(mediaInfos[0], mediaInfos[1])).toBe(false);
        });
    });

    describe('convertAdaptationToMediaInfo', () => {
        function createVoAdaptationWithSwitching(switchingValue) {
            const representation = (id, bandwidth) => ({
                id,
                codecs: 'avc1.64000d',
                bandwidth,
                width: 320,
                height: 180,
                frameRate: 30,
                sar: '1:1',
                scanType: 'progressive',
                mimeType: 'video/mp4'
            });
            const manifest = {
                mediaPresentationDuration: 634.566,
                minBufferTime: 2,
                profiles: 'urn:hbbtv:dash:profile:isoff-live:2012,urn:mpeg:dash:profile:isoff-live:2011',
                type: 'static',
                Period: [{
                    AdaptationSet: [{
                        mimeType: 'video/mp4',
                        contentType: 'video',
                        subsegmentAlignment: 'true',
                        subsegmentStartsWithSAP: 1,
                        par: '16:9',
                        SupplementalProperty: [{
                            schemeIdUri: 'urn:mpeg:dash:adaptation-set-switching:2016',
                            value: switchingValue
                        }],
                        Representation: [
                            representation('bbb_30fps_320x180_200k', 254320),
                            representation('bbb_30fps_320x180_400k', 507246)
                        ]
                    }]
                }]
            };

            return {
                period: {
                    id: 'defaultId_0',
                    index: 0,
                    duration: 634.566,
                    start: 0,
                    mpd: {
                        availabilityEndTime: null,
                        availabilityStartTime: '2026-01-07T06:34:39.453Z',
                        manifest,
                        maxSegmentDuration: null,
                        mediaPresentationDuration: 634.566,
                        minimumUpdatePeriod: null,
                        publishTime: null,
                        suggestedPresentationDelay: 0,
                        timeShiftBufferDepth: null
                    },
                    nextPeriodId: null,
                    isEncrypted: false
                },
                index: 0,
                id: '1',
                type: 'video'
            };
        }

        [
            {
                title: 'contains the ids of the other AdaptationSets the AdaptationSet links to',
                switchingValue: '2,3',
                expected: ['2', '3']
            },
            {
                title: 'contains no adaptationSetSwitchingCompatibleIds when the AdaptationSet links to itself',
                switchingValue: '1',
                expected: []
            }
        ].forEach(({ title, switchingValue, expected }) => {
            it(title, () => {
                const dashAdapter = createUnderTest();

                const voAdaptation = createVoAdaptationWithSwitching(switchingValue);

                const mediaInfo = dashAdapter.convertAdaptationToMediaInfo(voAdaptation);

                expect(mediaInfo.adaptationSetSwitchingCompatibleIds).toEqual(expected);
            });
        });

        it('does not flag embedded captions when no CEA-608 parser was configured', () => {
            const dashAdapter = createUnderTest({ constants: Constants, errHandler: { error: vi.fn() } });

            const mediaInfos = dashAdapter.getAllMediaInfoForType({ ...STREAM_INFO }, Constants.VIDEO,
                createVideoWithEmbeddedSubtitlesManifest());

            expect(mediaInfos[0].embeddedCaptions).toBeUndefined();
        });

        it('returns null when no adaptation is given', () => {
            const dashAdapter = createUnderTest();

            expect(dashAdapter.convertAdaptationToMediaInfo(null)).toBeNull();
        });
    });
});
