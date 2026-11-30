import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import StreamProcessor from '../../../../src/streaming/StreamProcessor.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import Errors from '../../../../src/core/errors/Errors.js';
import BoxParser from '../../../../src/streaming/utils/BoxParser.js';
import MediaInfoSelectionInput from '../../../../src/streaming/vo/MediaInfoSelectionInput.js';
import AbrControllerMock from '../../mocks/AbrControllerMock.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import CapabilitiesMock from '../../mocks/CapabilitiesMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import ErrorHandlerMock from '../../mocks/ErrorHandlerMock.js';
import ManifestModelMock from '../../mocks/ManifestModelMock.js';
import MediaControllerMock from '../../mocks/MediaControllerMock.js';
import MediaPlayerModelMock from '../../mocks/MediaPlayerModelMock.js';
import MediaSourceMock from '../../mocks/MediaSourceMock.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import TextControllerMock from '../../mocks/TextControllerMock.js';
import ObjectsHelper from '../../helpers/ObjectsHelper.js';
import VoHelper from '../../helpers/VOHelper.js';

Events.extend(MediaPlayerEvents);

describe('StreamProcessor', () => {
    let context;

    beforeEach(() => {
        context = {};
    });

    describe('without initialize', () => {
        let streamProcessor;

        beforeEach(() => {
            streamProcessor = StreamProcessor(context).create({
                streamInfo: { id: 'streamId', manifestInfo: { isDynamic: true } }
            });
        });

        afterEach(() => {
            streamProcessor.reset();
        });

        it('setExplicitBufferingTime does not throw', () => {
            expect(() => streamProcessor.setExplicitBufferingTime()).not.toThrow();
        });

        it('setEnhancementStreamProcessor does not throw', () => {
            expect(() => streamProcessor.setEnhancementStreamProcessor({})).not.toThrow();
        });

        it('selectMediaInfo resolves when the representation controller is not initialized', async () => {
            await expect(streamProcessor.selectMediaInfo({})).resolves.toBeUndefined();
        });
    });

    describe('SegmentBase segment lists', () => {
        const TEST_TYPE = 'video';
        const STREAM_ID = 'streamId';
        const FILTER = { streamId: STREAM_ID, mediaType: TEST_TYPE };
        // RepresentationController only stores a non-empty segment list on the Representation.
        const SEGMENT_LIST = {
            segments: [{ duration: 2, timescale: 1, startTime: 0, media: 'segment.mp4', mediaRange: '0-999' }]
        };

        let eventBus;
        let streamProcessor;
        let segmentBaseController;
        let segmentListRequestedFor;
        let startScheduleTimer;
        let ongoingRequests;
        let requestQueries;
        let executedRequests;
        let fastSwitchEnabled;
        let playbackController;
        let errHandler;
        let abrController;
        let representations;
        let mediaInfo;

        function switchQuality(newRepresentation, oldRepresentation) {
            streamProcessor.prepareQualityChange({ newRepresentation, oldRepresentation });
        }

        function requestMediaFragment() {
            eventBus.trigger(Events.MEDIA_FRAGMENT_NEEDED, {}, FILTER);
        }

        // Buffer pruning after a QuotaExceededError reports it has room again.
        function recoverFromQuotaExceeded() {
            eventBus.trigger(Events.BUFFER_CLEARED, {
                streamId: STREAM_ID,
                mediaType: TEST_TYPE,
                from: 0,
                to: 10,
                hasEnoughSpaceToAppend: true,
                quotaExceeded: true
            }, FILTER);
        }

        // Holds the next segment list requests until the returned function is called
        function holdSegmentList() {
            let release;
            const held = new Promise((resolve) => {
                release = () => resolve(SEGMENT_LIST);
            });
            segmentBaseController.getSegmentList.mockImplementation((e) => {
                segmentListRequestedFor.push(e.representation.id);
                return held;
            });
            return () => release();
        }

        // Lets the quality switch preparation settle, which waits on promise callbacks and a timeout
        function settle() {
            return new Promise((resolve) => setTimeout(resolve, 0));
        }

        function createUnderTest() {
            const voHelper = new VoHelper();
            const objectsHelper = new ObjectsHelper();

            representations = [0, 1].map((index) => voHelper.createSegmentBaseRepresentation(TEST_TYPE, index));
            // One AdaptationSet, so every Representation shares the MediaInfo. segmentAlignment
            // decides which branch _defaultQualitySwitchPreparationDone() takes; pin it so the
            // tests do not depend on the default.
            mediaInfo = representations[0].mediaInfo;
            mediaInfo.isFragmented = true;
            mediaInfo.segmentAlignment = true;
            representations.forEach((representation) => {
                representation.mediaInfo = mediaInfo;
            });

            // Representation aware, so this stays local to the suite.
            abrController = Object.assign(new AbrControllerMock(), {
                getOptimalRepresentationForBitrate: () => representations[0],
                getPossibleVoRepresentations: () => representations
            });

            return StreamProcessor(context).create({
                type: TEST_TYPE,
                mimeType: 'video/mp4',
                streamInfo: { id: STREAM_ID, manifestInfo: { isDynamic: false }, duration: 100 },
                abrController,
                adapter: new AdapterMock(),
                baseURLController: objectsHelper.getDummyBaseURLController(),
                boxParser: BoxParser(context).getInstance(),
                capabilities: new CapabilitiesMock(),
                dashMetrics: new DashMetricsMock(),
                errHandler,
                fragmentModel: {
                    getRequests: (filter) => {
                        requestQueries.push(filter);
                        return ongoingRequests;
                    },
                    executeRequest: (request) => {
                        executedRequests.push(request);
                    },
                    syncExecutedRequestsWithBufferedRange: vi.fn()
                },
                manifestModel: new ManifestModelMock(),
                mediaController: new MediaControllerMock(),
                mediaPlayerModel: Object.assign(new MediaPlayerModelMock(), {
                    getFastSwitchEnabled: () => fastSwitchEnabled,
                    getScheduleTimeout: () => 500
                }),
                playbackController,
                segmentBaseController,
                segmentBlacklistController: objectsHelper.getDummyBlacklistController(),
                settings: Settings(context).getInstance(),
                textController: new TextControllerMock(),
                timelineConverter: Object.assign(objectsHelper.getDummyTimelineConverter(), {
                    // Turns the segment list into segments, see SEGMENT_LIST.
                    calcPresentationTimeFromMediaTime: (mediaTime) => mediaTime
                })
            });
        }

        beforeEach(async () => {
            eventBus = EventBus(context).getInstance();
            segmentListRequestedFor = [];
            ongoingRequests = [];
            requestQueries = [];
            executedRequests = [];
            fastSwitchEnabled = false;
            playbackController = new PlaybackControllerMock();
            errHandler = new ErrorHandlerMock();
            segmentBaseController = {
                getSegmentBaseInitSegment: vi.fn().mockResolvedValue(undefined),
                getSegmentList: vi.fn((e) => {
                    segmentListRequestedFor.push(e.representation.id);
                    return Promise.resolve(SEGMENT_LIST);
                })
            };

            streamProcessor = createUnderTest();
            streamProcessor.initialize(new MediaSourceMock(), true, true);

            // MediaSourceMock does not produce a real SourceBuffer, and _onBufferCleared() reads
            // the buffered ranges off it before deciding whether to restart scheduling.
            streamProcessor.getBufferController().getBuffer = () => ({ getAllBufferRanges: () => [] });

            const scheduleController = streamProcessor.getScheduleController();
            startScheduleTimer = vi.spyOn(scheduleController, 'startScheduleTimer').mockImplementation(() => {});

            // Seed the processor the way playback does, rather than poking the
            // RepresentationController directly. This is what leaves currentMediaInfo set, which
            // the quality switch preparation needs in order to complete.
            await streamProcessor.selectMediaInfo(new MediaInfoSelectionInput({ newMediaInfo: mediaInfo }));
            startScheduleTimer.mockClear();
        });

        afterEach(() => {
            streamProcessor.reset();
        });

        it('seeds with only the selected Representation having fetched its segment list', () => {
            const representationController = streamProcessor.getRepresentationController();

            expect(representationController.getCurrentRepresentation().id).toBe(representations[0].id);
            expect(segmentListRequestedFor).toEqual([representations[0].id]);
        });

        it('switches right away and starts loading the segment list of the new Representation', () => {
            switchQuality(representations[1], representations[0]);

            // Not awaited, the segment list loads in parallel to the init segment
            expect(streamProcessor.getRepresentationController().getCurrentRepresentation()).toBe(representations[1]);
            expect(segmentListRequestedFor).toEqual([representations[0].id, representations[1].id]);
        });

        [NaN, null].forEach((fragmentDuration) => {
            it(`uses the duration of the old Representation for a fast switch when the new one is ${fragmentDuration}`, () => {
                fastSwitchEnabled = true;
                playbackController.setTime(10);
                representations[0].fragmentDuration = 2;
                representations[1].fragmentDuration = fragmentDuration;
                requestQueries = [];

                switchQuality(representations[1], representations[0]);

                expect(requestQueries[0].time).toBe(13);
            });
        });

        it('does not request a media segment while the segment list is missing and resumes scheduling once it is loaded', async () => {
            // Hold the segment list request, so the quality switch preparation can settle first
            const releaseSegmentList = holdSegmentList();
            switchQuality(representations[1], representations[0]);
            const load = streamProcessor.getRepresentationController().loadSegmentList(representations[1]);
            await settle();
            startScheduleTimer.mockClear();

            requestMediaFragment();
            requestMediaFragment();

            expect(segmentListRequestedFor).toEqual([representations[0].id, representations[1].id]);
            expect(executedRequests).toEqual([]);
            // No polling while the segment list loads
            expect(startScheduleTimer).not.toHaveBeenCalled();

            releaseSegmentList();
            await load;
            await Promise.resolve();

            expect(startScheduleTimer).toHaveBeenCalledOnce();
            expect(errHandler.errorCode).toBeUndefined();
        });

        it('does not restart scheduling once the segment list is loaded while a quality switch is prepared', async () => {
            const releaseSegmentList = holdSegmentList();
            switchQuality(representations[1], representations[0]);
            const load = streamProcessor.getRepresentationController().loadSegmentList(representations[1]);
            await settle();
            requestMediaFragment();
            // A segment is still loading, so this switch waits and stays in progress
            ongoingRequests = [{}];
            switchQuality(representations[0], representations[1]);
            startScheduleTimer.mockClear();

            releaseSegmentList();
            await load;
            await Promise.resolve();

            expect(startScheduleTimer).not.toHaveBeenCalled();
        });

        it('resumes scheduling once pruning is done when the segment list was loaded while the buffer was pruned', async () => {
            const releaseSegmentList = holdSegmentList();
            switchQuality(representations[1], representations[0]);
            const load = streamProcessor.getRepresentationController().loadSegmentList(representations[1]);
            const bufferController = streamProcessor.getBufferController();
            await settle();
            requestMediaFragment();
            // Pruning starts after the request was put on hold, e.g. after a QuotaExceededError
            const isPruning = vi.spyOn(bufferController, 'getIsPruningInProgress').mockReturnValue(true);
            startScheduleTimer.mockClear();

            releaseSegmentList();
            await load;
            await Promise.resolve();

            expect(startScheduleTimer).not.toHaveBeenCalled();

            // Ordinary pruning, not caused by a QuotaExceededError
            isPruning.mockReturnValue(false);
            const finishPruning = () => {
                eventBus.trigger(Events.BUFFER_CLEARED, {
                    from: 0,
                    to: 10,
                    hasEnoughSpaceToAppend: true,
                    quotaExceeded: false
                }, FILTER);
            };
            finishPruning();

            expect(startScheduleTimer).toHaveBeenCalledOnce();

            // Only once
            finishPruning();

            expect(startScheduleTimer).toHaveBeenCalledOnce();
        });

        it('reports an error when the segment list failed to load and there is no other Representation to switch to', async () => {
            segmentBaseController.getSegmentList.mockImplementation((e) => {
                segmentListRequestedFor.push(e.representation.id);
                return Promise.resolve({ error: 'sidx request failed' });
            });
            abrController.excludeRepresentation = vi.fn();
            const reportError = vi.spyOn(errHandler, 'error');
            // The load is started by the quality switch and fails before scheduling waits for it
            switchQuality(representations[1], representations[0]);
            await streamProcessor.getRepresentationController().loadSegmentList(representations[1]);

            requestMediaFragment();
            requestMediaFragment();

            expect(abrController.excludeRepresentation).toHaveBeenCalledWith(
                expect.objectContaining({ id: representations[1].id }),
                expect.any(Number)
            );
            expect(errHandler.errorCode).toBe(Errors.SEGMENT_BASE_LOADER_ERROR_CODE);
            expect(reportError).toHaveBeenCalledOnce();
            expect(executedRequests).toEqual([]);
            // Buffering is not completed without a segment list
            expect(streamProcessor.checkAndHandleCompletedBuffering()).toBe(false);
        });

        it('does not report buffering as completed while the segment list is missing', () => {
            switchQuality(representations[1], representations[0]);

            expect(streamProcessor.checkAndHandleCompletedBuffering()).toBe(false);
        });

        it('does not start loading a segment list when checking whether buffering is completed', () => {
            const representationController = streamProcessor.getRepresentationController();
            representationController.prepareQualityChange = function (rep) {
                // Switch without the early start of the segment list load
                this.getCurrentRepresentation = () => this.getRepresentationById(rep.id);
            };
            switchQuality(representations[1], representations[0]);

            expect(streamProcessor.checkAndHandleCompletedBuffering()).toBe(false);
            expect(segmentListRequestedFor).toEqual([representations[0].id]);
        });

        it('uses the duration of the new Representation for a fast switch once its segment list is loaded', async () => {
            const representationController = streamProcessor.getRepresentationController();
            await representationController.loadSegmentList(representations[1]);
            fastSwitchEnabled = true;
            playbackController.setTime(10);
            requestQueries = [];
            representationController.getRepresentationById(representations[0].id).fragmentDuration = 4;

            // The Representations of ABR carry no duration
            switchQuality({ ...representations[1], fragmentDuration: null }, representations[0]);

            // 10 + 1.5 * 1 (segmentDuration of the new Representation) instead of 1.5 * 4 (old Representation)
            expect(requestQueries[0].time).toBe(11.5);
        });

        it('restarts scheduling on quota recovery while a default switch waits for an ongoing request', () => {
            // Switch to a Representation whose segment list is already there. A segment is still
            // loading, so the switch is queued until that segment has been appended.
            ongoingRequests = [{}];
            switchQuality(representations[0], representations[1]);

            // The append of that segment failed with a QuotaExceededError, so BYTES_APPENDED never
            // fires. Quota recovery is the only thing left to restart scheduling.
            recoverFromQuotaExceeded();

            expect(startScheduleTimer).toHaveBeenCalledOnce();
        });
    });
});
