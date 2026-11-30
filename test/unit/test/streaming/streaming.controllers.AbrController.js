import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import AbrController from '../../../../src/streaming/controllers/AbrController.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import Settings from '../../../../src/core/Settings.js';
import EventBus from '../../../../src/core/EventBus.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import MediaPlayerModel from '../../../../src/streaming/models/MediaPlayerModel.js';
import CmsdModel from '../../../../src/streaming/models/CmsdModel.js';
import SegmentSequenceProperties from '../../../../src/dash/vo/SegmentSequenceProperties.js';
import DomStorageMock from '../../mocks/DomStorageMock.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';

describe('AbrController', () => {
    const STREAM_INFO = { id: 'DUMMY_STREAM-01', manifestInfo: { isDynamic: true } };

    let context;
    let eventBus;
    let settings;
    let adapter;
    let domStorage;
    let videoModel;
    let streamProcessor;
    let currentRepresentation;
    let videoMediaInfo;
    let representations;
    let qualityChangeRequested;
    let abrController;

    function createUnderTest(overrides = {}) {
        const mediaPlayerModel = MediaPlayerModel(context).getInstance();
        mediaPlayerModel.setConfig({
            serviceDescriptionController: { getServiceDescriptionSettings: () => null },
            playbackController: new PlaybackControllerMock()
        });

        const controller = AbrController(context).getInstance();
        controller.setConfig({
            adapter,
            capabilities: { areKeyIdsUsable: vi.fn(() => true) },
            cmsdModel: CmsdModel(context).getInstance(),
            customParametersModel: CustomParametersModel(context).getInstance(),
            dashMetrics: { getCurrentBufferLevel: vi.fn(() => 10) },
            domStorage,
            mediaPlayerModel,
            settings,
            streamController: { getActiveStreamInfo: vi.fn(() => STREAM_INFO) },
            throughputController: { getAverageThroughput: vi.fn(() => 2000) },
            videoModel,
            ...overrides
        });
        controller.initialize();
        controller.registerStreamType(Constants.VIDEO, streamProcessor);
        return controller;
    }

    function mediaInfoFor(type) {
        return { id: `${type}-as`, type, streamInfo: STREAM_INFO };
    }

    function representation(id, bitrateInKbit, extra = {}) {
        return { id, bitrateInKbit, bandwidth: bitrateInKbit * 1000, mediaInfo: videoMediaInfo, ...extra };
    }

    function possibleIds(mediaInfo = videoMediaInfo) {
        return abrController.getPossibleVoRepresentationsFilteredBySettings(mediaInfo).map((rep) => rep.id);
    }

    function requestedIds() {
        return qualityChangeRequested.mock.calls.map(([e]) => e.newRepresentation.id);
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        settings = Settings(context).getInstance();
        videoMediaInfo = mediaInfoFor(Constants.VIDEO);
        representations = [];
        currentRepresentation = null;
        adapter = {
            getVoRepresentations: vi.fn(() => representations),
            areMediaInfosEqual: vi.fn(() => true)
        };
        domStorage = new DomStorageMock();
        videoModel = {
            getPlaybackQuality: vi.fn(() => null),
            getVideoElementSize: vi.fn(() => ({ elementWidth: 1920 }))
        };
        streamProcessor = {
            getStreamInfo: () => STREAM_INFO,
            getMediaInfo: () => videoMediaInfo,
            getRepresentation: vi.fn(() => currentRepresentation),
            getRepresentationController: () => ({
                getCurrentCompositeRepresentation: () => currentRepresentation
            }),
            getLastSegment: vi.fn(() => undefined)
        };
        qualityChangeRequested = vi.fn();
        eventBus.on(MediaPlayerEvents.QUALITY_CHANGE_REQUESTED, qualityChangeRequested);
        abrController = createUnderTest();
    });

    afterEach(() => {
        abrController.reset();
        vi.useRealTimers();
    });

    describe('getOptimalRepresentationForBitrate', () => {
        [
            {
                title: 'the lowest bitrate when the target bitrate is 0',
                reps: [{ id: 1, kbit: 10 }, { id: 3, kbit: 5 }],
                target: 0,
                expected: 3
            },
            {
                title: 'the lowest bitrate when all bitrates are above the target',
                reps: [{ id: 1, kbit: 10 }, { id: 3, kbit: 5 }],
                target: 4,
                expected: 3
            },
            {
                title: 'the only Representation at or below the target',
                reps: [{ id: 1, kbit: 10 }, { id: 3, kbit: 5 }],
                target: 8,
                expected: 3
            },
            {
                title: 'the highest bitrate when all bitrates are below the target',
                reps: [{ id: 1, kbit: 10 }, { id: 3, kbit: 5 }],
                target: 15,
                expected: 1
            },
            {
                title: 'the best qualityRanking (lowest value) when all Representations have one',
                reps: [{ id: 1, kbit: 10, qualityRanking: 1 }, { id: 3, kbit: 5, qualityRanking: 0 }],
                target: 15,
                expected: 3
            },
            {
                title: 'the highest pixelsPerSecond for the same MediaInfo',
                reps: [{ id: 1, kbit: 10, pixelsPerSecond: 100 }, { id: 3, kbit: 5, pixelsPerSecond: 200 }],
                target: 15,
                expected: 3
            },
            {
                title: 'the highest bandwidth for the same pixelsPerSecond and MediaInfo',
                reps: [{ id: 1, kbit: 10, pixelsPerSecond: 200 }, { id: 3, kbit: 5, pixelsPerSecond: 200 }],
                target: 15,
                expected: 1
            },
            {
                title: 'the highest pixelsPerSecond for different MediaInfos',
                reps: [{ id: 1, kbit: 10, pixelsPerSecond: 100 }, { id: 3, kbit: 5, pixelsPerSecond: 200 }],
                sameMediaInfo: false,
                target: 15,
                expected: 3
            },
            {
                title: 'the lowest bitsPerPixel for the same pixelsPerSecond and different MediaInfos',
                reps: [
                    { id: 1, kbit: 10, bandwidth: 2000, bitsPerPixel: 10, pixelsPerSecond: 200 },
                    { id: 3, kbit: 5, bitsPerPixel: 20, pixelsPerSecond: 200 }
                ],
                sameMediaInfo: false,
                target: 15,
                expected: 1
            },
            {
                title: 'the highest bandwidth for the same bitsPerPixel and pixelsPerSecond and different MediaInfos',
                reps: [
                    { id: 1, kbit: 10, bandwidth: 2000, bitsPerPixel: 10, pixelsPerSecond: 200 },
                    { id: 3, kbit: 5, bitsPerPixel: 10, pixelsPerSecond: 200 }
                ],
                sameMediaInfo: false,
                target: 15,
                expected: 3
            },
            {
                title: 'the Representation that matches the target exactly',
                reps: [{ id: 1, kbit: 1000 }, { id: 2, kbit: 2000 }, { id: 3, kbit: 3000 }],
                target: 3000,
                expected: 3
            }
        ].forEach(({ title, reps, sameMediaInfo = true, target, expected }) => {
            it(`returns ${title}`, () => {
                representations = reps.map(({ id, kbit, ...extra }) => representation(id, kbit, extra));
                adapter.areMediaInfosEqual.mockReturnValue(sameMediaInfo);

                const optimal = abrController.getOptimalRepresentationForBitrate(videoMediaInfo, target);

                expect(optimal.id).toBe(expected);
            });
        });

        it('returns null without a MediaInfo', () => {
            expect(abrController.getOptimalRepresentationForBitrate(undefined, undefined, true)).toBeNull();
        });
    });

    describe('excludeRepresentation', () => {
        it('drops the Representation from the candidates and switches to the best one below it', () => {
            representations = [representation('high', 10), representation('low', 5)];
            currentRepresentation = representations[0];

            abrController.excludeRepresentation(representations[0]);

            expect(possibleIds()).toEqual(['low']);
            expect(abrController.getPossibleVoRepresentations(videoMediaInfo).map((rep) => rep.id))
                .toEqual(['low', 'high']);
            expect(requestedIds()).toEqual(['low']);
        });

        it('includes the Representation again once the exclusion expired', () => {
            vi.useFakeTimers();
            representations = [representation('high', 10), representation('low', 5)];

            abrController.excludeRepresentation(representations[0], 10000);
            const whileExcluded = possibleIds();
            vi.advanceTimersByTime(10000);

            expect(whileExcluded).toEqual(['low']);
            expect(possibleIds()).toEqual(['low', 'high']);
        });

        it('also drops the Representations that depend on the excluded one', () => {
            const base = representation('base', 5);
            representations = [
                representation('enhancement', 10, { dependentRepresentation: base }),
                representation('other', 7),
                base
            ];

            abrController.excludeRepresentation(base);

            expect(possibleIds()).toEqual(['other']);
        });

        it('keeps Representations whose dependentRepresentation could not be resolved', () => {
            // Placeholder created by DashManifestModel for a dependencyId, without mediaInfo
            const placeholder = { id: 'missing-base', mediaInfo: null };
            representations = [
                representation('enhancement', 10, { dependentRepresentation: placeholder }),
                representation('low', 5)
            ];

            abrController.excludeRepresentation(representations[1]);

            expect(possibleIds()).toEqual(['enhancement']);
        });

        it('only excludes the Representation of the given media type when ids are reused across types', () => {
            const audioMediaInfo = mediaInfoFor(Constants.AUDIO);
            const videoRepresentations = [representation('1', 10), representation('2', 5)];
            const audioRepresentations = [
                representation('1', 2, { mediaInfo: audioMediaInfo }),
                representation('2', 1, { mediaInfo: audioMediaInfo })
            ];
            adapter.getVoRepresentations.mockImplementation((info) =>
                info === audioMediaInfo ? audioRepresentations : videoRepresentations);

            abrController.excludeRepresentation(videoRepresentations[0]);

            expect(possibleIds()).toEqual(['2']);
            expect(possibleIds(audioMediaInfo)).toEqual(['2', '1']);
        });

        it('does not override a newer selection when a Representation that is no longer selected is excluded', () => {
            representations = [representation('C', 15), representation('B', 10), representation('A', 5)];
            // B's segment list load failed after we already switched to C
            currentRepresentation = representations[0];

            abrController.excludeRepresentation(representations[1]);

            expect(possibleIds()).toEqual(['A', 'C']);
            expect(qualityChangeRequested).not.toHaveBeenCalled();
        });

        it('switches away when the current Representation depends on the excluded one', () => {
            representations = [representation('base', 10), representation('low', 5)];
            currentRepresentation = { id: 'enhancement', dependentRepresentation: representations[0] };

            abrController.excludeRepresentation(representations[0]);

            expect(requestedIds()).toEqual(['low']);
        });

        it('keeps the excluded Representation as a candidate when no other one is left', () => {
            representations = [representation('only', 10)];

            abrController.excludeRepresentation(representations[0]);

            expect(possibleIds()).toEqual(['only']);
            expect(abrController.getOptimalRepresentationForBitrate(videoMediaInfo, 10).id).toBe('only');
            expect(qualityChangeRequested).not.toHaveBeenCalled();
        });

        it('applies the bitrate settings to the Representations that are not excluded', () => {
            representations = [representation('high', 10), representation('low', 5)];
            settings.update({ streaming: { abr: { maxBitrate: { video: 7 } } } });

            abrController.excludeRepresentation(representations[1]);

            expect(possibleIds()).toEqual(['high']);
        });
    });

    describe('canPerformQualitySwitch', () => {
        function sspWith(properties) {
            return Object.assign(new SegmentSequenceProperties(), properties);
        }

        [
            { title: 'there is no last segment', lastSegment: undefined, expected: true },
            { title: 'the last segment is not a partial segment', lastSegment: { isPartialSegment: false }, expected: true },
            {
                title: 'the number of partial segments is unknown',
                lastSegment: { isPartialSegment: true, totalNumberOfPartialSegments: NaN, replacementSubNumber: 0 },
                expected: true
            },
            {
                title: 'the replacementSubNumber is unknown',
                lastSegment: { isPartialSegment: true, totalNumberOfPartialSegments: 2, replacementSubNumber: NaN },
                expected: true
            },
            {
                title: 'the last segment ends the sequence',
                lastSegment: { isPartialSegment: true, totalNumberOfPartialSegments: 3, replacementSubNumber: 2 },
                expected: true
            },
            {
                title: 'no segmentSequenceProperties are defined',
                lastSegment: { isPartialSegment: true, totalNumberOfPartialSegments: 3, replacementSubNumber: 1 },
                ssp: [],
                expected: false
            },
            {
                title: 'no segmentSequenceProperties have SAP type 0 or 1',
                lastSegment: { isPartialSegment: true, totalNumberOfPartialSegments: 4, replacementSubNumber: 1 },
                ssp: [sspWith({ sapType: 2 })],
                expected: false
            },
            {
                title: 'the next partial segment does not start with a SAP of type 1',
                lastSegment: { isPartialSegment: true, totalNumberOfPartialSegments: 4, replacementSubNumber: 0 },
                ssp: [sspWith({ sapType: 1, cadence: 10 })],
                expected: false
            },
            {
                title: 'all partial segments start with a SAP of the right type',
                lastSegment: { isPartialSegment: true, totalNumberOfPartialSegments: 4, replacementSubNumber: 2 },
                ssp: [sspWith({})],
                expected: true
            },
            {
                title: 'the next partial segment starts with a SAP of type 1',
                lastSegment: { isPartialSegment: true, totalNumberOfPartialSegments: 4, replacementSubNumber: 1 },
                ssp: [sspWith({ sapType: 1, cadence: 2 })],
                expected: true
            },
            {
                title: 'the next of many partial segments does not start with a SAP of type 1',
                lastSegment: { isPartialSegment: true, totalNumberOfPartialSegments: 16, replacementSubNumber: 14 },
                ssp: [sspWith({ sapType: 1, cadence: 16 })],
                expected: false
            },
            {
                title: 'the next of many partial segments starts with a SAP of type 1',
                lastSegment: { isPartialSegment: true, totalNumberOfPartialSegments: 32, replacementSubNumber: 15 },
                ssp: [sspWith({ sapType: 1, cadence: 16 })],
                expected: true
            }
        ].forEach(({ title, lastSegment, ssp, expected }) => {
            it(`returns ${expected} when ${title}`, () => {
                const current = ssp ? { segmentSequenceProperties: ssp } : {};

                expect(abrController.canPerformQualitySwitch(lastSegment, current)).toBe(expected);
            });
        });
    });

    describe('manuallySetPlaybackQuality', () => {
        // A partial segment in the middle of a sequence, the current Representation allows no switch there
        const BLOCKING_SEGMENT = { isPartialSegment: true, totalNumberOfPartialSegments: 4, replacementSubNumber: 1 };

        beforeEach(() => {
            representations = [representation(0, 1000), representation(1, 2000)];
            currentRepresentation = representations[0];
        });

        it('switches immediately when the quality can be switched', () => {
            abrController.manuallySetPlaybackQuality(Constants.VIDEO, STREAM_INFO, representations[1],
                { reason: 'manual-test' });

            expect(qualityChangeRequested).toHaveBeenCalledOnce();
            expect(qualityChangeRequested.mock.calls[0][0]).toEqual(expect.objectContaining({
                oldRepresentation: representations[0],
                newRepresentation: representations[1]
            }));
        });

        it('queues the switch when the quality cannot be switched', () => {
            streamProcessor.getLastSegment.mockReturnValue(BLOCKING_SEGMENT);
            representations[0].segmentSequenceProperties = [];

            abrController.manuallySetPlaybackQuality(Constants.VIDEO, STREAM_INFO, representations[1],
                { reason: 'manual-test' });

            expect(qualityChangeRequested).not.toHaveBeenCalled();
        });

        it('executes the queued switch in handlePendingManualQualitySwitch once switching is possible', () => {
            streamProcessor.getLastSegment.mockReturnValue(BLOCKING_SEGMENT);
            representations[0].segmentSequenceProperties = [];
            abrController.manuallySetPlaybackQuality(Constants.VIDEO, STREAM_INFO, representations[1],
                { reason: 'queue-test' });
            // The end of the sequence allows the switch
            streamProcessor.getLastSegment.mockReturnValue({
                isPartialSegment: true,
                totalNumberOfPartialSegments: 4,
                replacementSubNumber: 3
            });

            const handled = abrController.handlePendingManualQualitySwitch(STREAM_INFO.id, Constants.VIDEO);

            expect(handled).toBe(true);
            expect(qualityChangeRequested).toHaveBeenCalledOnce();
            expect(qualityChangeRequested.mock.calls[0][0]).toEqual(expect.objectContaining({
                oldRepresentation: representations[0],
                newRepresentation: representations[1]
            }));
        });
    });

    describe('setPlaybackQuality', () => {
        it('requests the new Representation', () => {
            const target = representation(0, 1000);

            abrController.setPlaybackQuality(Constants.VIDEO, STREAM_INFO, target);

            expect(qualityChangeRequested).toHaveBeenCalledOnce();
            expect(qualityChangeRequested.mock.calls[0][0].oldRepresentation).toBeNull();
            expect(qualityChangeRequested.mock.calls[0][0].newRepresentation).toBe(target);
        });

        it('requests an enhancement Representation together with the Representation it depends on', () => {
            const base = representation(0, 1000);
            const enhancement = representation(2, 3000, {
                mediaInfo: mediaInfoFor(Constants.ENHANCEMENT),
                dependentRepresentation: base
            });

            abrController.setPlaybackQuality(Constants.VIDEO, STREAM_INFO, enhancement);

            expect(qualityChangeRequested).toHaveBeenCalledOnce();
            expect(qualityChangeRequested.mock.calls[0][0].oldRepresentation).toBeNull();
            expect(qualityChangeRequested.mock.calls[0][0].newRepresentation.dependentRepresentation).toBe(base);
        });

        it('ignores the current Representation', () => {
            currentRepresentation = representation(0, 1000);

            const changed = abrController.setPlaybackQuality(Constants.VIDEO, STREAM_INFO, currentRepresentation);

            expect(changed).toBe(false);
            expect(qualityChangeRequested).not.toHaveBeenCalled();
        });

        it('ignores the call without a streamInfo', () => {
            abrController.setPlaybackQuality(Constants.VIDEO, null, representation(0, 1000));

            expect(qualityChangeRequested).not.toHaveBeenCalled();
        });

        it('ignores the call without a Representation', () => {
            abrController.setPlaybackQuality(Constants.VIDEO, STREAM_INFO, null);

            expect(qualityChangeRequested).not.toHaveBeenCalled();
        });
    });

    describe('dynamic ABR strategy', () => {
        it('switches between BOLA and the throughput rule at the hybridSwitchBufferTime thresholds', () => {
            let abrRulesCollection = null;
            FactoryMaker.extend('ABRRulesCollection', function () {
                abrRulesCollection = this.parent;
                return {};
            }, true, context);
            settings.update({
                streaming: {
                    abr: {
                        hybridSwitchBufferTime: 10,
                        rules: { bolaRule: { active: true }, throughputRule: { active: true } }
                    }
                }
            });
            abrController.reset();
            abrController = createUnderTest();
            const addBufferLevel = (level) => eventBus.trigger(MediaPlayerEvents.METRIC_ADDED, {
                metric: MetricsConstants.BUFFER_LEVEL,
                mediaType: Constants.VIDEO,
                value: { level }
            });
            const initialState = abrRulesCollection.getBolaState(Constants.VIDEO);

            addBufferLevel(10000);
            const atSwitchOnThreshold = abrRulesCollection.getBolaState(Constants.VIDEO);
            // With BOLA active, the switch-off threshold is 0.5 * hybridSwitchBufferTime
            addBufferLevel(6000);
            const aboveSwitchOffThreshold = abrRulesCollection.getBolaState(Constants.VIDEO);
            addBufferLevel(4000);
            const belowSwitchOffThreshold = abrRulesCollection.getBolaState(Constants.VIDEO);

            expect(initialState).toBe(false);
            expect(atSwitchOnThreshold).toBe(true);
            expect(aboveSwitchOffThreshold).toBe(true);
            expect(belowSwitchOffThreshold).toBe(false);
        });
    });

    describe('getAbandonmentStateFor', () => {
        it('returns null for a stream that is not registered', () => {
            expect(abrController.getAbandonmentStateFor('1', Constants.AUDIO)).toBeNull();
        });
    });

    describe('isPlayingAtTopQuality', () => {
        it('returns true without a Representation', () => {
            expect(abrController.isPlayingAtTopQuality()).toBe(true);
        });
    });

    describe('getPossibleVoRepresentationsFilteredBySettings', () => {
        beforeEach(() => {
            representations = [representation(1, 1000), representation(2, 2000), representation(3, 3000)];
        });

        [
            { maxBitrate: 1000, expected: [1] },
            { maxBitrate: 2000, expected: [1, 2] },
            { maxBitrate: 3000, expected: [1, 2, 3] },
            { maxBitrate: 1001, expected: [1] },
            { maxBitrate: 2001, expected: [1, 2] },
            { maxBitrate: 3001, expected: [1, 2, 3] },
            // No Representation fulfills the setting, it is ignored
            { maxBitrate: 999, expected: [1, 2, 3] }
        ].forEach(({ maxBitrate, expected }) => {
            it(`returns ${expected} for maxBitrate ${maxBitrate}`, () => {
                settings.update({ streaming: { abr: { maxBitrate: { video: maxBitrate } } } });

                expect(possibleIds()).toEqual(expected);
            });
        });

        [
            { minBitrate: 1000, expected: [1, 2, 3] },
            { minBitrate: 2000, expected: [2, 3] },
            { minBitrate: 3000, expected: [3] },
            { minBitrate: 1001, expected: [2, 3] },
            { minBitrate: 2001, expected: [3] },
            // No Representation fulfills the setting, it is ignored
            { minBitrate: 3001, expected: [1, 2, 3] },
            { minBitrate: 999, expected: [1, 2, 3] }
        ].forEach(({ minBitrate, expected }) => {
            it(`returns ${expected} for minBitrate ${minBitrate}`, () => {
                settings.update({ streaming: { abr: { minBitrate: { video: minBitrate } } } });

                expect(possibleIds()).toEqual(expected);
            });
        });

        it('drops the Representations of other MediaInfos when includeCompatibleMediaInfos is false', () => {
            const otherMediaInfo = mediaInfoFor(Constants.VIDEO);
            representations.push(representation(4, 4000, { mediaInfo: otherMediaInfo }));
            adapter.areMediaInfosEqual.mockImplementation((a, b) => a === b);

            const ids = abrController.getPossibleVoRepresentationsFilteredBySettings(videoMediaInfo, false)
                .map((rep) => rep.id);

            expect(ids).toEqual([1, 2, 3]);
        });

        it('drops the Representations wider than the video element when limitBitrateByPortal is enabled', () => {
            representations = [
                representation(1, 1000, { width: 640 }),
                representation(2, 2000, { width: 720 }),
                representation(3, 3000, { width: 1920 })
            ];
            videoModel.getVideoElementSize.mockReturnValue({ elementWidth: 800 });
            settings.update({ streaming: { abr: { limitBitrateByPortal: true } } });

            expect(possibleIds()).toEqual([1, 2]);
        });

        it('keeps the Representations with a bandwidth below limitBitrateByPortalMinimum', () => {
            representations = [
                representation(1, 1000, { width: 640 }),
                representation(2, 2000, { width: 720 }),
                representation(3, 3000, { width: 1920 })
            ];
            videoModel.getVideoElementSize.mockReturnValue({ elementWidth: 200 });
            settings.update({ streaming: { abr: { limitBitrateByPortal: true, limitBitrateByPortalMinimum: 2100 } } });

            expect(possibleIds()).toEqual([1, 2]);
        });
    });

    describe('getInitialBitrateFor', () => {
        it('returns the saved bitrate for video', () => {
            domStorage.setSavedBitrateSettings(Constants.VIDEO, 50);

            expect(abrController.getInitialBitrateFor(Constants.VIDEO)).toBe(50);
        });

        it('returns NaN for text', () => {
            expect(abrController.getInitialBitrateFor(Constants.TEXT)).toBeNaN();
        });
    });
});
