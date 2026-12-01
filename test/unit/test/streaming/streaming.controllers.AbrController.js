import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import AbrController from '../../../../src/streaming/controllers/AbrController.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import Settings from '../../../../src/core/Settings.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import SwitchRequest from '../../../../src/streaming/rules/SwitchRequest.js';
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
    let fragmentModel;
    let throughputController;
    let cmsdModel;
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
            cmsdModel,
            customParametersModel: CustomParametersModel(context).getInstance(),
            dashMetrics: { getCurrentBufferLevel: vi.fn(() => 10) },
            domStorage,
            mediaPlayerModel,
            settings,
            streamController: { getActiveStreamInfo: vi.fn(() => STREAM_INFO) },
            throughputController,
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
        fragmentModel = { getRequests: vi.fn(() => []) };
        throughputController = { getAverageThroughput: vi.fn(() => 2000) };
        cmsdModel = CmsdModel(context).getInstance();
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
            getLastSegment: vi.fn(() => undefined),
            getScheduleController: () => ({}),
            getFragmentModel: () => fragmentModel,
            getAllMediaInfos: vi.fn(() => [videoMediaInfo])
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
            expect(qualityChangeRequested.mock.calls[0][0].newRepresentation).toBe(enhancement);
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
    describe('with stubbed rules', () => {
        let rulesCollection;
        let switchRequest;
        let abandonRequest;

        function checkQuality() {
            return abrController.checkPlaybackQuality(Constants.VIDEO, STREAM_INFO.id);
        }

        function rulesContextOfLastCheck() {
            return rulesCollection.getBestPossibleSwitchRequest.mock.lastCall[0];
        }

        function loadingProgress(request = { mediaType: Constants.VIDEO, index: 3 }, streamId = STREAM_INFO.id) {
            eventBus.trigger(Events.LOADING_PROGRESS, { request, streamId });
        }

        beforeEach(() => {
            switchRequest = null;
            abandonRequest = null;
            rulesCollection = {
                initialize: vi.fn(),
                reset: vi.fn(),
                getBolaState: vi.fn(),
                setBolaState: vi.fn(),
                getBestPossibleSwitchRequest: vi.fn(() => switchRequest),
                shouldAbandonFragment: vi.fn(() => abandonRequest),
                clearDataForStream: vi.fn(),
                handleNewMediaInfo: vi.fn()
            };
            FactoryMaker.extend('ABRRulesCollection', () => rulesCollection, false, context);
            abrController.reset();
            abrController = createUnderTest();
            representations = ['r0', 'r1', 'r2'].map((id, absoluteIndex) =>
                representation(id, 1000 * Math.pow(2, absoluteIndex), { absoluteIndex }));
            currentRepresentation = representations[1];
        });

        describe('checkPlaybackQuality', () => {
            it('requests the Representation of the rules and returns true', () => {
                switchRequest = { representation: representations[2], reason: { rule: 'test' } };

                const changed = checkQuality();

                expect(changed).toBe(true);
                expect(qualityChangeRequested).toHaveBeenCalledOnce();
                expect(qualityChangeRequested.mock.calls[0][0]).toEqual(expect.objectContaining({
                    mediaType: Constants.VIDEO,
                    oldRepresentation: representations[1],
                    newRepresentation: representations[2],
                    reason: { rule: 'test' },
                    isAdaptationSetSwitch: false
                }));
            });

            it('passes a rules context for the stream processor to the rules', () => {
                switchRequest = { representation: representations[1] };

                checkQuality();
                const rulesContext = rulesContextOfLastCheck();

                expect(rulesContext.getAbrController()).toBe(abrController);
                expect(rulesContext.getRepresentation()).toBe(representations[1]);
                expect(rulesContext.getMediaType()).toBe(Constants.VIDEO);
            });

            it('saves the average throughput as bitrate setting after a switch', () => {
                switchRequest = { representation: representations[2] };

                checkQuality();

                expect(domStorage.getSavedBitrateSettings(Constants.VIDEO)).toBe(2000);
            });

            it('does not save a bitrate setting while the throughput is unknown', () => {
                throughputController.getAverageThroughput.mockReturnValue(NaN);
                switchRequest = { representation: representations[2] };

                checkQuality();

                expect(domStorage.getSavedBitrateSettings(Constants.VIDEO)).toBeNaN();
            });

            it('marks a switch to another MediaInfo as adaptation set switch', () => {
                const otherMediaInfo = mediaInfoFor(Constants.VIDEO);
                switchRequest = { representation: representation('other', 4000, { mediaInfo: otherMediaInfo }) };
                adapter.areMediaInfosEqual.mockImplementation((a, b) => a === b);

                checkQuality();

                expect(qualityChangeRequested.mock.calls[0][0].isAdaptationSetSwitch).toBe(true);
            });

            it('returns false when the rules keep the current Representation', () => {
                switchRequest = { representation: representations[1] };

                expect(checkQuality()).toBe(false);
                expect(qualityChangeRequested).not.toHaveBeenCalled();
            });

            [
                { title: 'the rules return no switch request', arrange: () => { switchRequest = null; } },
                { title: 'the switch request has no Representation', arrange: () => { switchRequest = {}; } },
                {
                    title: 'autoSwitchBitrate is off for the media type',
                    arrange: () => {
                        switchRequest = { representation: representations[2] };
                        settings.update({ streaming: { abr: { autoSwitchBitrate: { video: false } } } });
                    }
                },
                {
                    title: 'the last segment does not allow a switch',
                    arrange: () => {
                        switchRequest = { representation: representations[2] };
                        streamProcessor.getLastSegment.mockReturnValue(
                            { isPartialSegment: true, totalNumberOfPartialSegments: 4, replacementSubNumber: 1 });
                    }
                },
                {
                    title: 'the rules fail',
                    arrange: () => {
                        rulesCollection.getBestPossibleSwitchRequest.mockImplementation(() => {
                            throw new Error('rule failed');
                        });
                    }
                }
            ].forEach(({ title, arrange }) => {
                it(`returns false when ${title}`, () => {
                    arrange();

                    expect(checkQuality()).toBe(false);
                    expect(qualityChangeRequested).not.toHaveBeenCalled();
                });
            });

            it('returns false for a stream or media type that is not registered', () => {
                expect(abrController.checkPlaybackQuality(Constants.AUDIO, STREAM_INFO.id)).toBe(false);
                expect(abrController.checkPlaybackQuality(Constants.VIDEO, 'other')).toBe(false);
                expect(abrController.checkPlaybackQuality(undefined, STREAM_INFO.id)).toBe(false);
                expect(rulesCollection.getBestPossibleSwitchRequest).not.toHaveBeenCalled();
            });

            it('adds each check to the switch request history of the rules context', () => {
                switchRequest = { representation: representations[0] };

                checkQuality();
                const history = rulesContextOfLastCheck().getSwitchRequestHistory();

                expect(history.getSwitchRequests(STREAM_INFO.id, Constants.VIDEO))
                    .toEqual({ r1: { drops: 1, noDrops: 0, dropSize: 1 } });
            });

            it('adds the dropped frames since the last check to the Representation that was rendered', () => {
                switchRequest = { representation: representations[1] };
                eventBus.trigger(MediaPlayerEvents.QUALITY_CHANGE_RENDERED,
                    { mediaType: Constants.VIDEO, streamId: STREAM_INFO.id, newRepresentation: representations[1] });
                videoModel.getPlaybackQuality.mockReturnValue({ droppedVideoFrames: 3, totalVideoFrames: 50 });
                checkQuality();
                videoModel.getPlaybackQuality.mockReturnValue({ droppedVideoFrames: 5, totalVideoFrames: 150 });

                checkQuality();
                const history = rulesContextOfLastCheck().getDroppedFramesHistory();

                expect(history.getFrameHistory(STREAM_INFO.id).r1)
                    .toEqual({ droppedVideoFrames: 5, totalVideoFrames: 150 });
            });

            it('ignores rendered quality changes of other media types for the dropped frames', () => {
                switchRequest = { representation: representations[1] };
                videoModel.getPlaybackQuality.mockReturnValue({ droppedVideoFrames: 3, totalVideoFrames: 50 });
                eventBus.trigger(MediaPlayerEvents.QUALITY_CHANGE_RENDERED,
                    { mediaType: Constants.AUDIO, streamId: STREAM_INFO.id, newRepresentation: representations[1] });

                checkQuality();
                const history = rulesContextOfLastCheck().getDroppedFramesHistory();

                expect(history.getFrameHistory(STREAM_INFO.id)).toBeUndefined();
            });
        });

        describe('abandoning a download', () => {
            beforeEach(() => {
                vi.useFakeTimers();
                abandonRequest = { representation: representations[0], reason: { forceAbandon: true } };
                fragmentModel.getRequests.mockReturnValue([{ index: 3 }]);
            });

            it('switches down and blocks switching up until the abandonLoadTimeout passed', () => {
                loadingProgress();
                vi.advanceTimersByTime(9999);
                const whileAbandoned = abrController.getAbandonmentStateFor(STREAM_INFO.id, Constants.VIDEO);
                vi.advanceTimersByTime(1);

                expect(whileAbandoned).toBe(MetricsConstants.ABANDON_LOAD);
                expect(abrController.getAbandonmentStateFor(STREAM_INFO.id, Constants.VIDEO))
                    .toBe(MetricsConstants.ALLOW_LOAD);
                expect(requestedIds()).toEqual(['r0']);
                expect(qualityChangeRequested.mock.calls[0][0].reason).toEqual({ forceAbandon: true });
                expect(fragmentModel.getRequests).toHaveBeenCalledWith({ state: 'loading', index: 3 });
            });

            it('only switches down while a download is abandoned', () => {
                loadingProgress();
                currentRepresentation = representations[0];
                qualityChangeRequested.mockClear();

                switchRequest = { representation: representations[2] };
                const up = checkQuality();
                currentRepresentation = representations[1];
                switchRequest = { representation: representations[0] };
                const down = checkQuality();

                expect(up).toBe(false);
                expect(down).toBe(true);
            });

            it('passes the request in the rules context', () => {
                const request = { mediaType: Constants.VIDEO, index: 3 };

                loadingProgress(request);

                expect(rulesCollection.shouldAbandonFragment.mock.lastCall[0].getCurrentRequest()).toBe(request);
            });

            [
                { title: 'the rules do not ask for it', arrange: () => { abandonRequest = null; } },
                {
                    title: 'the rules return NO_CHANGE',
                    arrange: () => { abandonRequest = { representation: SwitchRequest.NO_CHANGE }; }
                },
                { title: 'the request is no longer loading', arrange: () => { fragmentModel.getRequests.mockReturnValue([]); } }
            ].forEach(({ title, arrange }) => {
                it(`keeps the download when ${title}`, () => {
                    arrange();

                    loadingProgress();

                    expect(qualityChangeRequested).not.toHaveBeenCalled();
                    expect(abrController.getAbandonmentStateFor(STREAM_INFO.id, Constants.VIDEO))
                        .toBe(MetricsConstants.ALLOW_LOAD);
                });
            });

            [
                { title: 'without a media type', request: { index: 3 }, streamId: STREAM_INFO.id },
                { title: 'for an unknown stream', request: { mediaType: Constants.VIDEO, index: 3 }, streamId: 'other' },
                {
                    title: 'for a media type that is not registered',
                    request: { mediaType: Constants.AUDIO, index: 3 },
                    streamId: STREAM_INFO.id
                },
                {
                    title: 'for a partial segment that is not the first of its sequence',
                    request: { mediaType: Constants.VIDEO, index: 3 },
                    streamId: STREAM_INFO.id,
                    arrange: () => streamProcessor.getLastSegment.mockReturnValue(
                        { isPartialSegment: true, totalNumberOfPartialSegments: 4, replacementSubNumber: 1 })
                }
            ].forEach(({ title, request, streamId, arrange }) => {
                it(`does not ask the rules ${title}`, () => {
                    arrange?.();

                    loadingProgress(request, streamId);

                    expect(rulesCollection.shouldAbandonFragment).not.toHaveBeenCalled();
                });
            });

            it('does not ask the rules when autoSwitchBitrate is off', () => {
                settings.update({ streaming: { abr: { autoSwitchBitrate: { video: false } } } });

                loadingProgress();

                expect(rulesCollection.shouldAbandonFragment).not.toHaveBeenCalled();
            });

            it('asks the rules for the first partial segment of a sequence', () => {
                streamProcessor.getLastSegment.mockReturnValue(
                    { isPartialSegment: true, totalNumberOfPartialSegments: 4, replacementSubNumber: 0 });

                loadingProgress();

                expect(rulesCollection.shouldAbandonFragment).toHaveBeenCalledOnce();
            });
        });

        describe('video element resize', () => {
            it('checks the quality of all registered streams when limitBitrateByPortal is enabled', () => {
                settings.update({ streaming: { abr: { limitBitrateByPortal: true } } });

                eventBus.trigger(Events.VIDEO_ELEMENT_RESIZED);

                expect(rulesCollection.getBestPossibleSwitchRequest).toHaveBeenCalledOnce();
            });

            it('does nothing without limitBitrateByPortal', () => {
                eventBus.trigger(Events.VIDEO_ELEMENT_RESIZED);

                expect(rulesCollection.getBestPossibleSwitchRequest).not.toHaveBeenCalled();
            });
        });

        describe('stream data', () => {
            it('clearDataForStream forgets the stream', () => {
                abrController.clearDataForStream(STREAM_INFO.id);

                expect(abrController.checkPlaybackQuality(Constants.VIDEO, STREAM_INFO.id)).toBe(false);
                expect(abrController.getAbandonmentStateFor(STREAM_INFO.id, Constants.VIDEO)).toBeNull();
                expect(rulesCollection.clearDataForStream).toHaveBeenCalledWith(STREAM_INFO.id);
            });

            it('clearDataForStream ends the exclusions of the stream', () => {
                abrController.excludeRepresentation(representations[2]);

                abrController.clearDataForStream(STREAM_INFO.id);

                expect(possibleIds()).toEqual(['r0', 'r1', 'r2']);
            });

            it('unRegisterStreamType forgets the media type of the stream', () => {
                abrController.unRegisterStreamType(STREAM_INFO.id, Constants.VIDEO);

                expect(abrController.setPlaybackQuality(Constants.VIDEO, STREAM_INFO, representations[2])).toBe(false);
                expect(abrController.getAbandonmentStateFor(STREAM_INFO.id, Constants.VIDEO)).toBeNull();
            });

            it('unRegisterStreamType ignores an unknown stream', () => {
                expect(() => abrController.unRegisterStreamType('other', Constants.VIDEO)).not.toThrow();
            });

            it('handleNewMediaInfo passes the MediaInfo to the rules', () => {
                abrController.handleNewMediaInfo(videoMediaInfo);

                expect(rulesCollection.handleNewMediaInfo).toHaveBeenCalledWith(videoMediaInfo);
            });

            it('registerStreamType sets the initial BOLA state only once per media type', () => {
                rulesCollection.getBolaState.mockReturnValue(true);

                abrController.registerStreamType(Constants.VIDEO, streamProcessor);

                expect(rulesCollection.setBolaState).toHaveBeenCalledOnce();
            });
        });
    });

    describe('getInitialBitrateFor', () => {
        it('returns the configured initial bitrate', () => {
            settings.update({ streaming: { abr: { initialBitrate: { video: 3000 } } } });

            expect(abrController.getInitialBitrateFor(Constants.VIDEO)).toBe(3000);
        });

        it('returns the average throughput without a saved bitrate', () => {
            expect(abrController.getInitialBitrateFor(Constants.VIDEO)).toBe(2000);
        });

        [
            { type: Constants.VIDEO, expected: 1000 },
            { type: Constants.AUDIO, expected: 100 }
        ].forEach(({ type, expected }) => {
            it(`returns ${expected} kbit/s for ${type} without any measurement`, () => {
                throughputController.getAverageThroughput.mockReturnValue(NaN);

                expect(abrController.getInitialBitrateFor(type)).toBe(expected);
            });
        });

        it('ignores a DOM storage without saved bitrates', () => {
            abrController.setConfig({ domStorage: {} });

            expect(abrController.getInitialBitrateFor(Constants.VIDEO)).toBe(2000);
        });
    });

    describe('getRepresentationByAbsoluteIndex', () => {
        beforeEach(() => {
            representations = [representation('r0', 1000), representation('r1', 2000)];
        });

        it('returns the Representation at the absolute index', () => {
            expect(abrController.getRepresentationByAbsoluteIndex(1, videoMediaInfo).id).toBe('r1');
        });

        [NaN, -1].forEach((index) => {
            it(`returns null for index ${index}`, () => {
                expect(abrController.getRepresentationByAbsoluteIndex(index, videoMediaInfo)).toBeNull();
            });
        });
    });

    describe('isPlayingAtLowestQuality / isPlayingAtTopQuality', () => {
        beforeEach(() => {
            representations = [representation('r0', 1000), representation('r1', 2000), representation('r2', 4000)];
        });

        [
            { index: 0, lowest: true, top: false },
            { index: 1, lowest: false, top: false },
            { index: 2, lowest: false, top: true }
        ].forEach(({ index, lowest, top }) => {
            it(`reports r${index} as lowest ${lowest} and top ${top}`, () => {
                expect(abrController.isPlayingAtLowestQuality(representations[index])).toBe(lowest);
                expect(abrController.isPlayingAtTopQuality(representations[index])).toBe(top);
            });
        });
    });
    describe('adaptation set switching', () => {
        let otherMediaInfo;

        beforeEach(() => {
            otherMediaInfo = { ...mediaInfoFor(Constants.VIDEO), id: 'other-as' };
            videoMediaInfo.adaptationSetSwitchingCompatibleIds = ['other-as'];
            streamProcessor.getAllMediaInfos.mockReturnValue([videoMediaInfo, otherMediaInfo, { id: 'unrelated' }]);
            adapter.getVoRepresentations.mockImplementation((info) => {
                if (info === videoMediaInfo) {
                    return [representation('own', 1000)];
                }
                return info === otherMediaInfo ? [representation('other', 2000, { mediaInfo: otherMediaInfo })] : [];
            });
        });

        it('adds the Representations of the compatible adaptation sets', () => {
            expect(possibleIds()).toEqual(['own', 'other']);
        });

        it('keeps to the own adaptation set when the setting is off', () => {
            settings.update({ streaming: { abr: { enableSupplementalPropertyAdaptationSetSwitching: false } } });

            expect(possibleIds()).toEqual(['own']);
        });

        it('keeps to the own adaptation set when the stream is not registered', () => {
            videoMediaInfo.streamInfo = { id: 'other-stream' };

            expect(possibleIds()).toEqual(['own']);
        });

        it('does not switch within a segment sequence when the adaptation set allows switching', () => {
            const current = {
                segmentSequenceProperties: [Object.assign(new SegmentSequenceProperties(), { sapType: 1, cadence: 1 })],
                mediaInfo: videoMediaInfo
            };
            const lastSegment = { isPartialSegment: true, totalNumberOfPartialSegments: 4, replacementSubNumber: 1 };

            expect(abrController.canPerformQualitySwitch(lastSegment, current)).toBe(false);
        });
    });

    describe('CMSD max bitrate', () => {
        let audioRepresentation;

        beforeEach(() => {
            settings.update({ streaming: { cmsd: { enabled: true, abr: { applyMb: true } } } });
            audioRepresentation = { bitrateInKbit: 500 };
            const getMaxBitrate = vi.fn((type) => (type === Constants.VIDEO ? 3000 : -1));
            abrController.setConfig({ cmsdModel: { getMaxBitrate } });
            abrController.registerStreamType(Constants.AUDIO, {
                getStreamInfo: () => STREAM_INFO,
                getRepresentation: () => audioRepresentation
            });
            representations = [representation('r0', 1000), representation('r1', 2000), representation('r2', 4000)];
        });

        it('drops the video Representations above the max bitrate minus the audio bitrate', () => {
            audioRepresentation.bitrateInKbit = 1500;

            expect(possibleIds()).toEqual(['r0']);
        });

        it('subtracts nothing when the audio Representation has no bitrate', () => {
            audioRepresentation.bitrateInKbit = undefined;

            expect(possibleIds()).toEqual(['r0', 'r1']);
        });

        it('does not apply the max bitrate to audio', () => {
            const audioMediaInfo = mediaInfoFor(Constants.AUDIO);
            audioRepresentation.bitrateInKbit = undefined;
            abrController.setConfig({ cmsdModel: { getMaxBitrate: () => 100 } });
            adapter.getVoRepresentations.mockReturnValue([
                representation('a0', 50, { mediaInfo: audioMediaInfo }),
                representation('a1', 200, { mediaInfo: audioMediaInfo })
            ]);

            expect(possibleIds(audioMediaInfo)).toEqual(['a0', 'a1']);
        });

        it('keeps all Representations when no max bitrate was signaled', () => {
            abrController.setConfig({ cmsdModel: { getMaxBitrate: () => -1 } });

            expect(possibleIds()).toEqual(['r0', 'r1', 'r2']);
        });

        it('keeps all Representations when none fits the max bitrate', () => {
            audioRepresentation.bitrateInKbit = 2900;

            expect(possibleIds()).toEqual(['r0', 'r1', 'r2']);
        });
    });

    describe('sorting', () => {
        function withBootstrap(rep, isBootstrap) {
            return { ...rep, isBootstrapRepresentation: () => isBootstrap };
        }

        it('sorts bootstrap Representations first within a codec family across MediaInfos', () => {
            const otherMediaInfo = mediaInfoFor(Constants.VIDEO);
            representations = [
                withBootstrap(representation('regular', 1000, { codecFamily: 'av1' }), false),
                withBootstrap(representation('bootstrap', 2000, { codecFamily: 'av1', mediaInfo: otherMediaInfo }), true)
            ];
            adapter.areMediaInfosEqual.mockImplementation((a, b) => a === b);

            expect(possibleIds()).toEqual(['bootstrap', 'regular']);
        });

        it('sorts by bandwidth within a codec family when both are bootstrap Representations', () => {
            const otherMediaInfo = mediaInfoFor(Constants.VIDEO);
            representations = [
                withBootstrap(representation('high', 2000, { codecFamily: 'av1' }), true),
                withBootstrap(representation('low', 1000, { codecFamily: 'av1', mediaInfo: otherMediaInfo }), true)
            ];
            adapter.areMediaInfosEqual.mockImplementation((a, b) => a === b);

            expect(possibleIds()).toEqual(['low', 'high']);
        });

        it('sorts Representations with the same bandwidth by descending k', () => {
            representations = [
                withBootstrap(representation('k1', 1000, { k: 1 }), false),
                withBootstrap(representation('k4', 1000, { k: 4 }), false)
            ];

            expect(possibleIds()).toEqual(['k4', 'k1']);
        });

        it('resolves the dependentRepresentation placeholder to the Representation in the list', () => {
            const base = representation('base', 1000);
            const enhancement = representation('enhancement', 2000, {
                dependentRepresentation: { id: 'base', mediaInfo: null }
            });
            representations = [base, enhancement];

            abrController.getPossibleVoRepresentations(videoMediaInfo);

            expect(enhancement.dependentRepresentation).toBe(base);
        });
    });

    describe('manual quality switch edge cases', () => {
        const BLOCKING_SEGMENT = { isPartialSegment: true, totalNumberOfPartialSegments: 4, replacementSubNumber: 1 };

        beforeEach(() => {
            representations = [representation(0, 1000), representation(1, 2000)];
            currentRepresentation = { ...representations[0], segmentSequenceProperties: [] };
            streamProcessor.getLastSegment.mockReturnValue(BLOCKING_SEGMENT);
        });

        it('handlePendingManualQualitySwitch returns false without a queued switch', () => {
            expect(abrController.handlePendingManualQualitySwitch(STREAM_INFO.id, Constants.VIDEO)).toBe(false);
        });

        it('handlePendingManualQualitySwitch keeps the switch queued while switching is still blocked', () => {
            abrController.manuallySetPlaybackQuality(Constants.VIDEO, STREAM_INFO, representations[1]);

            const first = abrController.handlePendingManualQualitySwitch(STREAM_INFO.id, Constants.VIDEO);
            streamProcessor.getLastSegment.mockReturnValue(undefined);
            const second = abrController.handlePendingManualQualitySwitch(STREAM_INFO.id, Constants.VIDEO);

            const third = abrController.handlePendingManualQualitySwitch(STREAM_INFO.id, Constants.VIDEO);

            expect(first).toBe(false);
            expect(second).toBe(true);
            expect(third).toBe(false);
            expect(requestedIds()).toEqual([1]);
        });

        it('does not queue a switch without a Representation', () => {
            abrController.manuallySetPlaybackQuality(Constants.VIDEO, STREAM_INFO, null);
            streamProcessor.getLastSegment.mockReturnValue(undefined);

            expect(abrController.handlePendingManualQualitySwitch(STREAM_INFO.id, Constants.VIDEO)).toBe(false);
        });

        it('handlePendingManualQualitySwitch returns undefined when the stream is gone', () => {
            abrController.manuallySetPlaybackQuality(Constants.VIDEO, STREAM_INFO, representations[1]);
            abrController.unRegisterStreamType(STREAM_INFO.id, Constants.VIDEO);

            // Current behaviour (#5248): the switch stays queued and only a caught TypeError makes this undefined
            expect(abrController.handlePendingManualQualitySwitch(STREAM_INFO.id, Constants.VIDEO)).toBeUndefined();
        });
    });

    it('excludeRepresentation does not switch when the current Representation is the only one', () => {
        representations = [representation('only', 1000)];
        currentRepresentation = representations[0];

        abrController.excludeRepresentation(representations[0]);

        expect(qualityChangeRequested).not.toHaveBeenCalled();
    });

    it('setPlaybackQuality ignores a Representation of a stream that is not registered', () => {
        const target = representation('foreign', 1000, {
            mediaInfo: { ...videoMediaInfo, streamInfo: { id: 'other-stream' } }
        });

        expect(abrController.setPlaybackQuality(Constants.VIDEO, STREAM_INFO, target)).toBe(false);
        expect(qualityChangeRequested).not.toHaveBeenCalled();
    });

    it('setConfig ignores a missing config', () => {
        expect(() => abrController.setConfig()).not.toThrow();
    });
});
