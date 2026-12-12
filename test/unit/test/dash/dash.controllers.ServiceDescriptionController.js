import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ServiceDescriptionController from '../../../../src/dash/controllers/ServiceDescriptionController.js';

describe('ServiceDescriptionController', () => {
    const DVB_LL_SCHEME = 'urn:dvb:dash:lowlatency:scope:2019';
    const DEFAULT_SETTINGS = {
        liveDelay: NaN,
        liveCatchup: { maxDrift: NaN, playbackRate: { min: NaN, max: NaN } },
        minBitrate: {},
        maxBitrate: {},
        initialBitrate: {},
        contentSteering: null,
        clientDataReporting: null
    };
    // presentationTime 10 s - presentationTimeOffset 3 s = 7 s, wall clock 4 s => offset of 3 s to the AST of 0
    const PRODUCER_REFERENCE_TIME = { id: 7, presentationTime: 10000, wallClockTime: '1970-01-01T00:00:04Z' };
    const STREAMS_INFO = [{ index: 0, start: 0 }];

    let context;
    let adapter;
    let manifestInfo;
    let serviceDescription;

    function createUnderTest(overrides = {}) {
        const serviceDescriptionController = ServiceDescriptionController(context).getInstance();
        serviceDescriptionController.setConfig({ adapter, ...overrides });
        return serviceDescriptionController;
    }

    beforeEach(() => {
        context = {};
        adapter = {
            getAvailabilityStartTime: vi.fn(() => null),
            getAllMediaInfoForType: vi.fn(() => [{}]),
            getProducerReferenceTimes: vi.fn(() => [PRODUCER_REFERENCE_TIME]),
            getVoRepresentations: vi.fn(() => [{
                adaptation: {},
                presentationTimeOffset: 3,
                segmentDuration: 3.84,
                segmentInfoType: 'SegmentTemplate',
                timescale: 1000
            }])
        };
        serviceDescription = {
            schemeIdUri: DVB_LL_SCHEME,
            latency: { target: 5000, max: 8000, min: 3000, referenceId: 7 },
            playbackRate: { max: 1.4, min: 0.5 },
            operatingBandwidth: { mediaType: 'video', max: 9000000, min: 1000000, target: 5000000 }
        };
        manifestInfo = { serviceDescriptions: [serviceDescription] };
    });

    describe('reset', () => {
        it('restores the default settings and clears the ProducerReferenceTime offsets', () => {
            const serviceDescriptionController = createUnderTest();
            serviceDescriptionController.calculateProducerReferenceTimeOffsets(STREAMS_INFO);
            serviceDescriptionController.applyServiceDescription(manifestInfo);

            serviceDescriptionController.reset();

            expect(serviceDescriptionController.getServiceDescriptionSettings()).toEqual(DEFAULT_SETTINGS);
            expect(serviceDescriptionController.getProducerReferenceTimeOffsets()).toEqual([]);
        });
    });

    describe('calculateProducerReferenceTimeOffsets', () => {
        it('stores no offsets when no streamsInfo is provided', () => {
            const serviceDescriptionController = createUnderTest();

            serviceDescriptionController.calculateProducerReferenceTimeOffsets([]);

            expect(serviceDescriptionController.getProducerReferenceTimeOffsets()).toEqual([]);
            expect(adapter.getAllMediaInfoForType).not.toHaveBeenCalled();
        });

        it('stores one offset per ProducerReferenceTime of the video, audio and text media infos', () => {
            const serviceDescriptionController = createUnderTest();

            serviceDescriptionController.calculateProducerReferenceTimeOffsets(STREAMS_INFO);

            expect(serviceDescriptionController.getProducerReferenceTimeOffsets()).toEqual([
                { id: 7, to: 3 }, { id: 7, to: 3 }, { id: 7, to: 3 }
            ]);
            expect(adapter.getAllMediaInfoForType.mock.calls.map(([, type]) => type))
                .toEqual(['video', 'audio', 'text']);
        });
    });

    describe('applyServiceDescription', () => {
        function applyAndGetSettings(info = manifestInfo) {
            const serviceDescriptionController = createUnderTest();
            serviceDescriptionController.applyServiceDescription(info);
            return serviceDescriptionController.getServiceDescriptionSettings();
        }

        it('keeps the default settings when the manifestInfo has no service descriptions', () => {
            const settings = applyAndGetSettings({});

            expect(settings).toEqual(DEFAULT_SETTINGS);
        });

        it('ignores all values when an unsupported schemeIdUri is used', () => {
            serviceDescription.schemeIdUri = 'wrong_id';

            const settings = applyAndGetSettings();

            expect(settings).toEqual(DEFAULT_SETTINGS);
        });

        it('uses a service description without schemeIdUri', () => {
            delete serviceDescription.schemeIdUri;
            serviceDescription.latency.target = 8000;

            const settings = applyAndGetSettings();

            expect(settings.liveDelay).toBe(8);
        });

        it('prefers a service description with supported scheme over one without schemeIdUri', () => {
            manifestInfo.serviceDescriptions.push({ latency: { target: 10000 } });

            const settings = applyAndGetSettings();

            expect(settings.liveDelay).toBe(5);
        });

        it('uses only the last of multiple applicable service descriptions', () => {
            manifestInfo.serviceDescriptions.push({ schemeIdUri: DVB_LL_SCHEME, latency: { target: 10000 } });

            const settings = applyAndGetSettings();

            expect(settings).toEqual({ ...DEFAULT_SETTINGS, liveDelay: 10 });
        });

        describe('latency', () => {
            beforeEach(() => {
                delete serviceDescription.playbackRate;
                delete serviceDescription.operatingBandwidth;
            });

            it('does not update the latency when the target latency is 0', () => {
                serviceDescription.latency.target = 0;

                const settings = applyAndGetSettings();

                expect(settings.liveDelay).toBeNaN();
                expect(settings.liveCatchup.maxDrift).toBeNaN();
            });

            [
                { name: 'the default mechanism when no schemeIdUri is defined', schemeIdUri: undefined },
                { name: 'the DVB mechanism when the DVB schemeIdUri is set', schemeIdUri: DVB_LL_SCHEME }
            ].forEach(({ name, schemeIdUri }) => {
                it(`updates the latency parameters using ${name}`, () => {
                    serviceDescription.schemeIdUri = schemeIdUri;

                    const settings = applyAndGetSettings();

                    expect(settings.liveDelay).toBe(5);
                    expect(settings.liveCatchup.maxDrift).toBe(3.5);
                });
            });

            it('sets no maxDrift when the latency has no max value', () => {
                delete serviceDescription.latency.max;

                const settings = applyAndGetSettings();

                expect(settings.liveDelay).toBe(5);
                expect(settings.liveCatchup.maxDrift).toBeNaN();
            });
        });

        it('subtracts the ProducerReferenceTime offset from the target latency', () => {
            // N.B latency@min is not used
            const serviceDescriptionController = createUnderTest();
            serviceDescriptionController.calculateProducerReferenceTimeOffsets(STREAMS_INFO);

            serviceDescriptionController.applyServiceDescription(manifestInfo);

            const settings = serviceDescriptionController.getServiceDescriptionSettings();
            expect(settings.liveDelay).toBe(2);
            expect(settings.liveCatchup.maxDrift).toBe(3.5);
        });

        describe('playback rate', () => {
            beforeEach(() => {
                delete serviceDescription.latency;
                delete serviceDescription.operatingBandwidth;
            });

            [
                { name: 'both rates are provided', playbackRate: { min: 0.5, max: 1.4 }, min: -0.5, max: 0.4 },
                { name: 'only the max rate is provided', playbackRate: { max: 1.4 }, min: NaN, max: 0.4 },
                { name: 'only the min rate is provided', playbackRate: { min: 0.5 }, min: -0.5, max: NaN }
            ].forEach(({ name, playbackRate, min, max }) => {
                it(`stores the rates as difference from 1 when ${name}`, () => {
                    serviceDescription.playbackRate = playbackRate;

                    const settings = applyAndGetSettings();

                    expect(settings.liveCatchup.playbackRate).toEqual({ min, max });
                });
            });
        });

        describe('operating bandwidth', () => {
            const BITRATES_KBPS = { min: 1000, max: 9000, initial: 5000 };

            function bitratesOf(settings, mediaType) {
                return {
                    min: settings.minBitrate[mediaType],
                    max: settings.maxBitrate[mediaType],
                    initial: settings.initialBitrate[mediaType]
                };
            }

            beforeEach(() => {
                delete serviceDescription.playbackRate;
                delete serviceDescription.latency;
            });

            it('does not update the bitrates when an unsupported mediaType is provided', () => {
                serviceDescription.operatingBandwidth.mediaType = 'unsupported';

                const settings = applyAndGetSettings();

                expect(settings.minBitrate).toEqual({});
                expect(settings.maxBitrate).toEqual({});
                expect(settings.initialBitrate).toEqual({});
            });

            [
                { mediaType: 'video', updated: ['video'], untouched: ['audio'] },
                { mediaType: 'audio', updated: ['audio'], untouched: ['video'] },
                { mediaType: 'any', updated: ['audio', 'video'], untouched: [] }
            ].forEach(({ mediaType, updated, untouched }) => {
                it(`updates the bitrates in kbit/s for mediaType ${mediaType}`, () => {
                    serviceDescription.operatingBandwidth.mediaType = mediaType;

                    const settings = applyAndGetSettings();

                    updated.forEach((type) => expect(bitratesOf(settings, type)).toEqual(BITRATES_KBPS));
                    untouched.forEach((type) => expect(bitratesOf(settings, type)).toEqual({}));
                });
            });
        });

        it('updates all values when the service description contains multiple elements', () => {
            serviceDescription.operatingBandwidth.mediaType = 'any';

            const settings = applyAndGetSettings();

            expect(settings).toEqual({
                ...DEFAULT_SETTINGS,
                liveDelay: 5,
                liveCatchup: { maxDrift: 3.5, playbackRate: { min: -0.5, max: 0.4 } },
                minBitrate: { audio: 1000, video: 1000 },
                maxBitrate: { audio: 9000, video: 9000 },
                initialBitrate: { audio: 5000, video: 5000 }
            });
        });
    });
});
