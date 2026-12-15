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
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import FragmentRequest from '../../../../src/streaming/vo/FragmentRequest.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import { PlayListTrace } from '../../../../src/streaming/vo/metrics/PlayList.js';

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

        it('getRepresentation returns null when the representation controller is not initialized', () => {
            expect(streamProcessor.getRepresentation('video=400000')).toBeNull();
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
    describe('with stubbed collaborators', () => {
        const TYPE = 'video';
        const STREAM_ID = 'streamId';
        const FILTER = { streamId: STREAM_ID, mediaType: TYPE };

        let eventBus;
        let settings;
        let streamInfo;
        let representations;
        let mediaInfo;
        let dashHandler;
        let representationController;
        let bufferController;
        let scheduleController;
        let fragmentModel;
        let abrController;
        let adapter;
        let dashMetrics;
        let playbackController;
        let mediaPlayerModel;
        let segmentBlacklistController;
        let textController;
        let boxParser;
        let errHandler;
        let streamProcessor;

        // StreamProcessor creates these collaborators itself; replace them in this test's context
        function stubCollaborators() {
            const resolved = () => vi.fn().mockResolvedValue(undefined);

            dashHandler = {
                initialize: vi.fn(),
                reset: vi.fn(),
                getInitRequest: vi.fn().mockReturnValue(null),
                getNextSegmentRequest: vi.fn().mockReturnValue(null),
                getNextSegmentRequestIdempotent: vi.fn().mockReturnValue(null),
                getSegmentRequestForTime: vi.fn().mockReturnValue(null),
                repeatSegmentRequest: vi.fn().mockReturnValue(null),
                getTimeToRepeatRequest: vi.fn().mockReturnValue(NaN),
                isLastSegmentRequested: vi.fn().mockReturnValue(false),
                getCurrentIndex: vi.fn().mockReturnValue(9),
                getValidTimeAheadOfTargetTime: vi.fn().mockReturnValue(NaN),
                getLastSegment: vi.fn().mockReturnValue(null)
            };
            representationController = {
                getCurrentRepresentation: vi.fn(() => representations[0]),
                getCurrentCompositeRepresentation: vi.fn(() => representations[0]),
                getRepresentationById: vi.fn((id) => representations.find((rep) => rep.id === id)),
                isSegmentListMissing: vi.fn().mockReturnValue(false),
                loadSegmentList: vi.fn(),
                updateData: resolved(),
                prepareQualityChange: vi.fn(),
                setIsDynamic: vi.fn(),
                reset: vi.fn()
            };
            bufferController = {
                initialize: vi.fn(),
                reset: vi.fn(),
                getBuffer: vi.fn().mockReturnValue({ getAllBufferRanges: () => [] }),
                getBufferLevel: vi.fn().mockReturnValue(0),
                getMediaSource: vi.fn(),
                setMediaSource: resolved(),
                dischargePreBuffer: vi.fn(),
                createBufferSink: resolved(),
                hasBufferAtTime: vi.fn().mockReturnValue(false),
                pruneBuffer: vi.fn(),
                getContinuousBufferTimeForTargetTime: vi.fn().mockReturnValue(NaN),
                getAllRangesWithSafetyFactor: vi.fn().mockReturnValue([]),
                setIsBufferingCompleted: vi.fn(),
                getIsBufferingCompleted: vi.fn().mockReturnValue(false),
                getIsPruningInProgress: vi.fn().mockReturnValue(false),
                appendInitSegmentFromCache: vi.fn().mockReturnValue(false),
                segmentRequestingCompleted: vi.fn(),
                setSeekTarget: vi.fn(),
                prepareForPlaybackSeek: resolved(),
                clearBuffers: resolved(),
                pruneAllSafely: resolved(),
                updateAppendWindow: resolved(),
                updateBufferTimestampOffset: resolved(),
                prepareForForceReplacementQualitySwitch: resolved(),
                prepareForAbandonQualitySwitch: resolved(),
                prepareForFastQualitySwitch: resolved(),
                prepareForDefaultQualitySwitch: resolved(),
                prepareForReplacementTrackSwitch: resolved(),
                prepareForNonReplacementTrackSwitch: resolved()
            };
            scheduleController = {
                initialize: vi.fn(),
                setup: vi.fn(),
                reset: vi.fn(),
                startScheduleTimer: vi.fn(),
                clearScheduleTimer: vi.fn(),
                setInitSegmentRequired: vi.fn(),
                setShouldCheckPlaybackQuality: vi.fn(),
                getTimeToLoadDelay: vi.fn().mockReturnValue(0),
                setTimeToLoadDelay: vi.fn(),
                setLastInitializedRepresentationId: vi.fn(),
                setSwitchTrack: vi.fn(),
                getSwitchTrack: vi.fn().mockReturnValue(false),
                getBufferTarget: vi.fn().mockReturnValue(12)
            };
            FactoryMaker.extend('DashHandler', () => dashHandler, false, context);
            FactoryMaker.extend('RepresentationController', () => representationController, false, context);
            FactoryMaker.extend('BufferController', () => bufferController, false, context);
            FactoryMaker.extend('ScheduleController', () => scheduleController, false, context);
        }

        function createUnderTest(overrides = {}) {
            return StreamProcessor(context).create({
                type: TYPE,
                mimeType: 'video/mp4',
                streamInfo,
                abrController,
                adapter,
                boxParser,
                dashMetrics,
                errHandler,
                fragmentModel,
                mediaController: new MediaControllerMock(),
                mediaPlayerModel,
                playbackController,
                segmentBlacklistController,
                settings,
                textController,
                timelineConverter: new ObjectsHelper().getDummyTimelineConverter(),
                ...overrides
            });
        }

        // Creates, initializes and selects the media info, the way Stream does
        async function createAndSelect(overrides) {
            const processor = createUnderTest(overrides);
            processor.initialize(new MediaSourceMock(), true, true);
            await processor.selectMediaInfo(new MediaInfoSelectionInput({ newMediaInfo: mediaInfo }));
            return processor;
        }

        function flush() {
            return new Promise((resolve) => setTimeout(resolve, 0));
        }

        function trigger(event, payload = {}) {
            eventBus.trigger(event, payload, FILTER);
        }

        function createMediaRequest(overrides = {}) {
            return Object.assign(new FragmentRequest('https://cdn.example.com/segment_4.m4s'), {
                type: HTTPRequest.MEDIA_SEGMENT_TYPE,
                startTime: 8,
                duration: 2,
                ...overrides
            });
        }

        beforeEach(async () => {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            const voHelper = new VoHelper();
            representations = [0, 1].map((index) => voHelper.createRepresentation(TYPE, index));
            representations[1].bandwidth = 4000000;
            mediaInfo = representations[0].mediaInfo;
            mediaInfo.segmentAlignment = true;
            representations.forEach((representation) => {
                representation.mediaInfo = mediaInfo;
            });
            streamInfo = { id: STREAM_ID, start: 0, duration: 100, manifestInfo: { isDynamic: false } };
            abrController = {
                registerStreamType: vi.fn(),
                unRegisterStreamType: vi.fn(),
                getPossibleVoRepresentations: vi.fn(() => representations),
                handleNewMediaInfo: vi.fn(),
                getInitialBitrateFor: vi.fn().mockReturnValue(1000),
                getOptimalRepresentationForBitrate: vi.fn(() => representations[0]),
                getAbandonmentStateFor: vi.fn().mockReturnValue(MetricsConstants.ALLOW_LOAD)
            };
            adapter = {
                areMediaInfosEqual: vi.fn((a, b) => a === b),
                getEventsFor: vi.fn().mockReturnValue([]),
                getEvent: vi.fn()
            };
            fragmentModel = {
                abortRequests: vi.fn(),
                executeRequest: vi.fn(),
                getRequests: vi.fn().mockReturnValue([]),
                syncExecutedRequestsWithBufferedRange: vi.fn()
            };
            dashMetrics = {
                addBufferState: vi.fn(),
                pushPlayListTraceMetrics: vi.fn(),
                createPlaylistTraceMetrics: vi.fn()
            };
            playbackController = new PlaybackControllerMock();
            vi.spyOn(playbackController, 'seek');
            mediaPlayerModel = { getScheduleTimeout: () => 500, getFastSwitchEnabled: vi.fn().mockReturnValue(false) };
            segmentBlacklistController = { contains: vi.fn().mockReturnValue(false), add: vi.fn() };
            textController = new TextControllerMock();
            boxParser = { parse: vi.fn(), getMediaTimescaleFromMoov: vi.fn() };
            errHandler = new ErrorHandlerMock();
            stubCollaborators();
            streamProcessor = await createAndSelect();
        });

        afterEach(() => {
            if (streamProcessor) {
                streamProcessor.reset();
            }
        });

        describe('initialize and reset', () => {
            it('registers with the ABR controller and initializes the buffer for the MediaSource', () => {
                expect(abrController.registerStreamType).toHaveBeenCalledWith(TYPE, streamProcessor);
                expect(bufferController.initialize).toHaveBeenCalledWith(expect.any(MediaSourceMock));
                expect(scheduleController.initialize).toHaveBeenCalledWith(true);
            });

            it('reports an error and creates no buffer controller without a type', () => {
                const processor = createUnderTest({ type: undefined });
                processor.initialize(new MediaSourceMock(), true, true);

                expect(errHandler.errorCode).toBe(Errors.MEDIASOURCE_TYPE_UNSUPPORTED_CODE);
                expect(processor.getBufferController()).toBeNull();
            });

            it('resets the collaborators and unregisters from the ABR controller', () => {
                streamProcessor.reset(false, true);

                expect(bufferController.reset).toHaveBeenCalledWith(false, true);
                expect(scheduleController.reset).toHaveBeenCalled();
                expect(representationController.reset).toHaveBeenCalled();
                expect(abrController.unRegisterStreamType).toHaveBeenCalledWith(STREAM_ID, TYPE);
                streamProcessor = null;
            });
        });

        describe('selectMediaInfo', () => {
            it('triggers NEW_TRACK_SELECTED and MEDIAINFO_UPDATED for a new media info', async () => {
                const onNewTrack = vi.fn();
                const onMediaInfoUpdated = vi.fn();
                eventBus.on(MediaPlayerEvents.NEW_TRACK_SELECTED, onNewTrack);
                eventBus.on(Events.MEDIAINFO_UPDATED, onMediaInfoUpdated);

                const processor = await createAndSelect();

                expect(onNewTrack).toHaveBeenCalledWith(expect.objectContaining({ value: mediaInfo }));
                expect(onMediaInfoUpdated).toHaveBeenCalledWith(expect.objectContaining({
                    mediaType: TYPE,
                    streamId: STREAM_ID,
                    currentMediaInfo: mediaInfo
                }));
                expect(abrController.handleNewMediaInfo).toHaveBeenCalledWith(mediaInfo);
                expect(processor.getMediaInfo()).toBe(mediaInfo);
                expect(representationController.updateData).toHaveBeenCalledWith(
                    representations, mediaInfo.isFragmented, representations[0].id
                );
                processor.reset();
            });

            it('keeps the current representation on an MPD update with the same media info', async () => {
                representationController.getCurrentRepresentation.mockReturnValue(representations[1]);

                await streamProcessor.selectMediaInfo(new MediaInfoSelectionInput({ newMediaInfo: mediaInfo }));

                expect(representationController.updateData).toHaveBeenLastCalledWith(
                    representations, mediaInfo.isFragmented, representations[1].id
                );
            });

            it('starts at the bitrate of the previous period when ABR is disabled', async () => {
                settings.update({ streaming: { abr: { autoSwitchBitrate: { video: false } } } });
                const otherMediaInfo = { ...mediaInfo, id: 'other' };

                await streamProcessor.selectMediaInfo(new MediaInfoSelectionInput({
                    newMediaInfo: otherMediaInfo,
                    previouslySelectedRepresentation: { bitrateInKbit: 3000 }
                }));

                expect(abrController.getOptimalRepresentationForBitrate)
                    .toHaveBeenLastCalledWith(otherMediaInfo, 3000, false);
            });

            it('updates the timestamp offset unless buffering is completed', () => {
                expect(bufferController.updateBufferTimestampOffset).toHaveBeenCalledWith(representations[0]);
            });
        });

        describe('prepareInnerPeriodPlaybackSeeking', () => {
            it('keeps requesting where it left off when the seek target is buffered', async () => {
                bufferController.hasBufferAtTime.mockReturnValue(true);

                await streamProcessor.prepareInnerPeriodPlaybackSeeking({ seekTime: 20 });

                expect(bufferController.pruneBuffer).toHaveBeenCalled();
                expect(fragmentModel.abortRequests).not.toHaveBeenCalled();
                expect(bufferController.setIsBufferingCompleted).not.toHaveBeenCalled();
            });

            it('completes buffering when the buffered seek target is continuous up to the end of the period', async () => {
                bufferController.hasBufferAtTime.mockReturnValue(true);
                bufferController.getContinuousBufferTimeForTargetTime.mockReturnValue(100);

                await streamProcessor.prepareInnerPeriodPlaybackSeeking({ seekTime: 20 });

                expect(bufferController.setIsBufferingCompleted).toHaveBeenCalledWith(true);
            });

            it('aborts, clears the buffer around the target and restarts scheduling at the seek time', async () => {
                const clearRanges = [{ start: 0, end: 10 }];
                bufferController.getAllRangesWithSafetyFactor.mockReturnValue(clearRanges);

                await streamProcessor.prepareInnerPeriodPlaybackSeeking({ seekTime: 20 });

                expect(scheduleController.clearScheduleTimer).toHaveBeenCalled();
                expect(fragmentModel.abortRequests).toHaveBeenCalled();
                expect(bufferController.prepareForPlaybackSeek).toHaveBeenCalled();
                expect(bufferController.clearBuffers).toHaveBeenCalledWith(clearRanges);
                expect(streamProcessor.getBufferingTime()).toBe(20);
                expect(bufferController.setSeekTarget).toHaveBeenCalledWith(20);
                expect(scheduleController.setInitSegmentRequired).toHaveBeenCalledWith(true);
                expect(scheduleController.startScheduleTimer).toHaveBeenCalled();
            });

            it('continues buffering at the end of the buffer that is continuous from the seek target', async () => {
                bufferController.getContinuousBufferTimeForTargetTime.mockReturnValue(30);

                await streamProcessor.prepareInnerPeriodPlaybackSeeking({ seekTime: 20 });

                expect(streamProcessor.getBufferingTime()).toBe(30);
            });

            it('completes buffering when the remaining buffer reaches the end of the period', async () => {
                bufferController.getContinuousBufferTimeForTargetTime.mockReturnValue(100);

                await streamProcessor.prepareInnerPeriodPlaybackSeeking({ seekTime: 20 });

                expect(bufferController.setIsBufferingCompleted).toHaveBeenCalledWith(true);
                expect(scheduleController.startScheduleTimer).not.toHaveBeenCalled();
            });
        });

        describe('prepareOuterPeriodPlaybackSeeking', () => {
            it('stops scheduling, aborts the requests and prunes the whole buffer', async () => {
                await streamProcessor.prepareOuterPeriodPlaybackSeeking();

                expect(scheduleController.clearScheduleTimer).toHaveBeenCalled();
                expect(fragmentModel.abortRequests).toHaveBeenCalled();
                expect(bufferController.prepareForPlaybackSeek).toHaveBeenCalled();
                expect(bufferController.pruneAllSafely).toHaveBeenCalled();
            });
        });

        describe('INIT_FRAGMENT_NEEDED', () => {
            // A fresh payload per trigger, EventBus adds properties to it
            function initNeeded() {
                return { sender: {}, representationId: 'rep-0' };
            }

            it('requests the init segment when it is not cached', () => {
                const request = new FragmentRequest('https://cdn.example.com/init.mp4');
                dashHandler.getInitRequest.mockReturnValue(request);

                trigger(Events.INIT_FRAGMENT_NEEDED, initNeeded());

                expect(dashHandler.getInitRequest).toHaveBeenCalledWith(mediaInfo, representations[0]);
                expect(fragmentModel.executeRequest).toHaveBeenCalledWith(request);
            });

            it('does not request the init segment when it is appended from the cache', () => {
                bufferController.appendInitSegmentFromCache.mockReturnValue(true);

                trigger(Events.INIT_FRAGMENT_NEEDED, initNeeded());

                expect(bufferController.appendInitSegmentFromCache).toHaveBeenCalledWith('rep-0');
                expect(fragmentModel.executeRequest).not.toHaveBeenCalled();
            });

            it('requests the init segment of a representation with the id 0', () => {
                const request = new FragmentRequest('https://cdn.example.com/init.mp4');
                dashHandler.getInitRequest.mockReturnValue(request);

                trigger(Events.INIT_FRAGMENT_NEEDED, { sender: {}, representationId: 0 });

                expect(bufferController.appendInitSegmentFromCache).toHaveBeenCalledWith(0);
                expect(fragmentModel.executeRequest).toHaveBeenCalledWith(request);
            });

            it('reschedules and keeps the init segment required when no request can be generated', () => {
                trigger(Events.INIT_FRAGMENT_NEEDED, initNeeded());

                expect(scheduleController.setInitSegmentRequired).toHaveBeenCalledWith(true);
                expect(scheduleController.startScheduleTimer).toHaveBeenCalledWith(500);
            });

            it('requests a media segment instead for a representation without init segment', () => {
                representations[0].range = 0;
                const request = createMediaRequest();
                dashHandler.getNextSegmentRequest.mockReturnValue(request);

                trigger(Events.INIT_FRAGMENT_NEEDED, initNeeded());

                expect(fragmentModel.executeRequest).toHaveBeenCalledWith(request);
            });

            it('reschedules while the manifest is updated', () => {
                vi.spyOn(playbackController, 'getIsManifestUpdateInProgress').mockReturnValue(true);

                trigger(Events.INIT_FRAGMENT_NEEDED, initNeeded());

                expect(scheduleController.startScheduleTimer).toHaveBeenCalledWith(500);
                expect(dashHandler.getInitRequest).not.toHaveBeenCalled();
            });

            it('ignores the event without a sender', () => {
                // Same payload as initNeeded() minus the sender, so only the sender guard can stop it
                trigger(Events.INIT_FRAGMENT_NEEDED, { representationId: 'rep-0' });

                expect(bufferController.appendInitSegmentFromCache).not.toHaveBeenCalled();
            });

            it('ignores the event for text while text is disabled', () => {
                mediaInfo.isText = true;
                textController.enableText(false);
                vi.spyOn(textController, 'isTextEnabled').mockReturnValue(false);

                trigger(Events.INIT_FRAGMENT_NEEDED, initNeeded());

                expect(bufferController.appendInitSegmentFromCache).not.toHaveBeenCalled();
            });
        });

        describe('MEDIA_FRAGMENT_NEEDED', () => {
            it('executes the next request and advances the buffering time to its end', () => {
                const request = createMediaRequest();
                dashHandler.getNextSegmentRequest.mockReturnValue(request);

                trigger(Events.MEDIA_FRAGMENT_NEEDED);

                expect(fragmentModel.executeRequest).toHaveBeenCalledWith(request);
                expect(streamProcessor.getBufferingTime()).toBe(10);
                expect(scheduleController.setTimeToLoadDelay).toHaveBeenCalledWith(0);
            });

            it('requests the segment for the explicit buffering time once', () => {
                const request = createMediaRequest();
                dashHandler.getSegmentRequestForTime.mockReturnValue(request);
                dashHandler.getNextSegmentRequest.mockReturnValue(createMediaRequest({ startTime: 10 }));
                streamProcessor.setExplicitBufferingTime(8);

                trigger(Events.MEDIA_FRAGMENT_NEEDED);
                trigger(Events.MEDIA_FRAGMENT_NEEDED);

                expect(dashHandler.getSegmentRequestForTime).toHaveBeenCalledOnce();
                expect(dashHandler.getSegmentRequestForTime).toHaveBeenCalledWith(mediaInfo, representations[0], 8);
                expect(dashHandler.getNextSegmentRequest).toHaveBeenCalledOnce();
            });

            it('skips a blacklisted segment and reschedules', () => {
                dashHandler.getNextSegmentRequest.mockReturnValue(createMediaRequest({ range: '0-99' }));
                segmentBlacklistController.contains.mockReturnValue(true);

                trigger(Events.MEDIA_FRAGMENT_NEEDED);

                expect(segmentBlacklistController.contains).toHaveBeenCalledWith('https://cdn.example.com/segment_4.m4s_0-99');
                expect(fragmentModel.executeRequest).not.toHaveBeenCalled();
                expect(scheduleController.startScheduleTimer).toHaveBeenCalledWith(500);
            });

            it('reschedules while the buffer is pruned', () => {
                bufferController.getIsPruningInProgress.mockReturnValue(true);

                trigger(Events.MEDIA_FRAGMENT_NEEDED);

                expect(dashHandler.getNextSegmentRequest).not.toHaveBeenCalled();
                expect(scheduleController.startScheduleTimer).toHaveBeenCalledWith(500);
            });

            it('does not request text segments while text is disabled', () => {
                streamProcessor.reset();
                streamProcessor = null;
                vi.spyOn(textController, 'isTextEnabled').mockReturnValue(false);
                return createAndSelect({ type: 'text' }).then((processor) => {
                    streamProcessor = processor;

                    eventBus.trigger(Events.MEDIA_FRAGMENT_NEEDED, {}, { streamId: STREAM_ID, mediaType: 'text' });

                    expect(dashHandler.getNextSegmentRequest).not.toHaveBeenCalled();
                });
            });

            it('signals the end of requesting when the last segment has been requested', () => {
                dashHandler.isLastSegmentRequested.mockReturnValue(true);
                const onRequestingCompleted = vi.fn();
                eventBus.on(Events.STREAM_REQUESTING_COMPLETED, onRequestingCompleted);

                trigger(Events.MEDIA_FRAGMENT_NEEDED);

                expect(onRequestingCompleted).toHaveBeenCalledWith(expect.objectContaining({ segmentIndex: 9 }));
                expect(bufferController.segmentRequestingCompleted).toHaveBeenCalledWith(9);
                expect(scheduleController.clearScheduleTimer).toHaveBeenCalled();
            });

            describe('gap in a static manifest', () => {
                it('seeks to the next valid time while playback is at the start', () => {
                    dashHandler.getValidTimeAheadOfTargetTime.mockReturnValue(12);
                    streamProcessor.setExplicitBufferingTime(10);

                    trigger(Events.MEDIA_FRAGMENT_NEEDED);

                    expect(playbackController.seek).toHaveBeenCalledWith(12, false, false);
                });

                it('moves the buffering time past the gap while playing', () => {
                    dashHandler.getValidTimeAheadOfTargetTime.mockReturnValue(12);
                    playbackController.setTime(5);
                    streamProcessor.setExplicitBufferingTime(10);

                    trigger(Events.MEDIA_FRAGMENT_NEEDED);

                    expect(playbackController.seek).not.toHaveBeenCalled();
                    expect(streamProcessor.getBufferingTime()).toBe(12);
                    expect(scheduleController.startScheduleTimer).toHaveBeenCalledWith(500);
                });

                it('steps back from the end of the last period when there is no valid time ahead', () => {
                    streamInfo.isLast = true;
                    representations[0].adaptation.period.start = 0;
                    representations[0].adaptation.period.duration = 100;
                    streamProcessor.setExplicitBufferingTime(100);

                    trigger(Events.MEDIA_FRAGMENT_NEEDED);

                    expect(playbackController.seek).toHaveBeenCalledWith(99.9, false, false);
                });

                it('does not adjust the time when enableSeekFix is disabled', () => {
                    settings.update({ streaming: { gaps: { enableSeekFix: false } } });
                    dashHandler.getValidTimeAheadOfTargetTime.mockReturnValue(12);
                    streamProcessor.setExplicitBufferingTime(10);

                    trigger(Events.MEDIA_FRAGMENT_NEEDED);

                    expect(playbackController.seek).not.toHaveBeenCalled();
                });
            });

            it('uses the next valid time of a dynamic SegmentTimeline manifest', async () => {
                streamProcessor.reset();
                streamInfo = { ...streamInfo, manifestInfo: { isDynamic: true } };
                representations[0].segmentInfoType = 'SegmentTimeline';
                streamProcessor = await createAndSelect();
                dashHandler.getValidTimeAheadOfTargetTime.mockReturnValue(12);
                streamProcessor.setExplicitBufferingTime(10);

                trigger(Events.MEDIA_FRAGMENT_NEEDED);

                expect(playbackController.seek).toHaveBeenCalledWith(12, false, false);
            });
        });

        describe('events', () => {
            it('records the buffer state and a rebuffering trace when the buffer runs empty', () => {
                trigger(Events.BUFFER_LEVEL_STATE_CHANGED, { state: MetricsConstants.BUFFER_EMPTY });

                expect(dashMetrics.addBufferState).toHaveBeenCalledWith(TYPE, MetricsConstants.BUFFER_EMPTY, 12);
                expect(dashMetrics.pushPlayListTraceMetrics).toHaveBeenCalledWith(
                    expect.any(Date), PlayListTrace.REBUFFERING_REASON
                );
            });

            it('does not record a rebuffering trace for an empty buffer while seeking', () => {
                playbackController.seeking = true;

                trigger(Events.BUFFER_LEVEL_STATE_CHANGED, { state: MetricsConstants.BUFFER_EMPTY });

                expect(dashMetrics.pushPlayListTraceMetrics).not.toHaveBeenCalled();
            });

            it('blacklists the last appended segment on a SourceBuffer error', () => {
                trigger(Events.SOURCE_BUFFER_ERROR, { lastRequestAppended: { url: 'https://cdn.example.com/s.m4s', range: '0-9' } });

                expect(segmentBlacklistController.add).toHaveBeenCalledWith('https://cdn.example.com/s.m4s_0-9');
            });

            it('ignores a SourceBuffer error without the appended request', () => {
                trigger(Events.SOURCE_BUFFER_ERROR, {});

                expect(segmentBlacklistController.add).not.toHaveBeenCalled();
            });

            it('remembers the representation of an appended init segment and continues scheduling', () => {
                trigger(Events.BYTES_APPENDED_END_FRAGMENT, {
                    segmentType: HTTPRequest.INIT_SEGMENT_TYPE,
                    representationId: 1
                });

                expect(scheduleController.setLastInitializedRepresentationId).toHaveBeenCalledWith(1);
                expect(scheduleController.startScheduleTimer).toHaveBeenCalledWith(0);
            });

            it('does not continue scheduling after an append while a track switch is in progress', () => {
                streamProcessor.setTrackSwitchInProgress(true);

                trigger(Events.BYTES_APPENDED_END_FRAGMENT, { segmentType: HTTPRequest.MEDIA_SEGMENT_TYPE });

                expect(scheduleController.startScheduleTimer).not.toHaveBeenCalled();
            });

            it('requests an abandoned init segment again', () => {
                const request = new FragmentRequest('https://cdn.example.com/init.mp4');
                request.type = HTTPRequest.INIT_SEGMENT_TYPE;

                trigger(Events.FRAGMENT_LOADING_ABANDONED, { request });

                expect(scheduleController.setInitSegmentRequired).toHaveBeenCalledWith(true);
                expect(scheduleController.startScheduleTimer).toHaveBeenCalledWith(0);
            });

            it('requests an abandoned media segment again', () => {
                const request = createMediaRequest();
                dashHandler.getTimeToRepeatRequest.mockReturnValue(8.001);

                trigger(Events.FRAGMENT_LOADING_ABANDONED, { request });

                expect(dashHandler.getTimeToRepeatRequest).toHaveBeenCalledWith(request);
                expect(streamProcessor.getBufferingTime()).toBe(8.001);
                expect(scheduleController.startScheduleTimer).toHaveBeenCalledWith(0);
            });

            it('ignores an abandoned request while seeking', () => {
                playbackController.seeking = true;

                trigger(Events.FRAGMENT_LOADING_ABANDONED, { request: createMediaRequest() });

                expect(scheduleController.startScheduleTimer).not.toHaveBeenCalled();
            });

            it('tries the next request for a media segment that failed to load', () => {
                const retry = createMediaRequest();
                dashHandler.getSegmentRequestForTime.mockReturnValue(retry);
                dashHandler.getTimeToRepeatRequest.mockReturnValue(8.001);

                trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                    error: {},
                    request: createMediaRequest({ serviceLocation: 'cdn-a' })
                });

                expect(dashHandler.getSegmentRequestForTime).toHaveBeenCalledWith(mediaInfo, representations[0], 8.001);
                expect(fragmentModel.executeRequest).toHaveBeenCalledWith(retry);
            });

            it('tries the next request for an init segment that failed to load without rescheduling', () => {
                const request = Object.assign(new FragmentRequest('https://cdn.example.com/init.mp4'), {
                    type: HTTPRequest.INIT_SEGMENT_TYPE,
                    serviceLocation: 'cdn-a',
                    representation: { id: 'rep-0' }
                });

                trigger(Events.FRAGMENT_LOADING_COMPLETED, { error: {}, request });

                expect(dashHandler.getInitRequest).toHaveBeenCalled();
                expect(scheduleController.startScheduleTimer).not.toHaveBeenCalled();
            });

            it('continues scheduling text after a segment has been loaded', () => {
                mediaInfo.isText = true;

                trigger(Events.FRAGMENT_LOADING_COMPLETED, { request: createMediaRequest() });

                expect(scheduleController.startScheduleTimer).toHaveBeenCalledWith(0);
            });

            it('stops scheduling at the time of a QuotaExceededError', () => {
                trigger(Events.QUOTA_EXCEEDED, { quotaExceededTime: 42 });

                expect(streamProcessor.getBufferingTime()).toBe(42);
                expect(scheduleController.clearScheduleTimer).toHaveBeenCalled();
            });

            it('continues buffering at a seek target', () => {
                trigger(Events.SEEK_TARGET, { time: 33 });

                expect(streamProcessor.getBufferingTime()).toBe(33);
                expect(bufferController.setSeekTarget).toHaveBeenCalledWith(33);
            });

            it('continues buffering at the current time when fragmented text is enabled again', () => {
                playbackController.setTime(17);

                trigger(Events.SET_FRAGMENTED_TEXT_AFTER_DISABLED);

                expect(streamProcessor.getBufferingTime()).toBe(17);
                expect(scheduleController.startScheduleTimer).toHaveBeenCalled();
            });

            it('restarts buffering at the current time when buffer has been cleared ahead after a QuotaExceededError', () => {
                trigger(Events.BUFFER_CLEARED, { quotaExceeded: true, from: 30, hasEnoughSpaceToAppend: true });

                expect(fragmentModel.syncExecutedRequestsWithBufferedRange).toHaveBeenCalledWith([], 100);
                expect(streamProcessor.getBufferingTime()).toBe(30);
                expect(scheduleController.startScheduleTimer).toHaveBeenCalled();
            });
        });

        describe('non fragmented text track change', () => {
            it('selects the media info of the new track and restarts buffering', async () => {
                const textInfo = { ...mediaInfo, id: 'text-deu', index: 2, lang: 'deu' };
                streamProcessor.setMediaInfoArray([mediaInfo, textInfo]);
                playbackController.setTime(25);

                trigger(Events.SET_NON_FRAGMENTED_TEXT, { currentTrackInfo: { index: 2, lang: 'deu' } });
                await flush();

                expect(streamProcessor.getMediaInfo()).toBe(textInfo);
                expect(bufferController.setIsBufferingCompleted).toHaveBeenCalledWith(false);
                expect(streamProcessor.getBufferingTime()).toBe(25);
                expect(scheduleController.setInitSegmentRequired).toHaveBeenCalledWith(true);
            });

            it('does nothing without a track', () => {
                trigger(Events.SET_NON_FRAGMENTED_TEXT, {});

                expect(scheduleController.startScheduleTimer).not.toHaveBeenCalled();
            });
        });

        describe('media segment payload', () => {
            function loadMediaSegment() {
                trigger(Events.MEDIA_FRAGMENT_LOADED, {
                    chunk: { bytes: new ArrayBuffer(8), representation: { id: 0 } },
                    request: createMediaRequest({ mediaStartTime: 4 })
                });
            }

            it('triggers INBAND_EVENTS for the emsg boxes of a segment when the MPD signals inband events', () => {
                const onInbandEvents = vi.fn();
                eventBus.on(Events.INBAND_EVENTS, onInbandEvents);
                adapter.getEventsFor.mockReturnValueOnce([{ schemeIdUri: 'urn:scte:scte35:2013:bin', value: '1' }]);
                const emsg = { id: 'emsg' };
                boxParser.parse.mockReturnValue({ getBoxes: (type) => type === 'emsg' ? [emsg] : [], getBox: () => null });
                adapter.getEvent.mockReturnValue({ id: 'event' });

                loadMediaSegment();

                expect(adapter.getEvent).toHaveBeenCalledWith(
                    emsg, { 'urn:scte:scte35:2013:bin/1': expect.any(Object) }, 4, representations[0]
                );
                expect(onInbandEvents).toHaveBeenCalledWith(expect.objectContaining({ events: [{ id: 'event' }] }));
            });

            it('takes the media start time of the emsg boxes from the sidx box', () => {
                adapter.getEventsFor.mockReturnValueOnce([{ schemeIdUri: 'urn:a', value: '1' }]);
                boxParser.parse.mockReturnValue({
                    getBoxes: (type) => type === 'emsg' ? [{}] : [],
                    getBox: () => ({ earliest_presentation_time: 900, timescale: 100 })
                });

                loadMediaSegment();

                expect(adapter.getEvent)
                    .toHaveBeenCalledWith(expect.anything(), expect.anything(), 9, representations[0]);
            });

            it('triggers INBAND_PRFT with the parsed prft boxes when parseInbandPrft is enabled', () => {
                settings.update({ streaming: { parseInbandPrft: true } });
                const onPrft = vi.fn();
                eventBus.on(MediaPlayerEvents.INBAND_PRFT, onPrft);
                representations[0].timescale = 1000;
                boxParser.parse.mockReturnValue({
                    getBoxes: () => [
                        { flags: 0, ntp_timestamp_sec: 0, ntp_timestamp_frac: 0, media_time: 5000 },
                        { flags: 24, ntp_timestamp_sec: 0, ntp_timestamp_frac: 0, media_time: 1000 }
                    ]
                });

                loadMediaSegment();

                expect(onPrft).toHaveBeenCalledWith(expect.objectContaining({
                    data: [
                        expect.objectContaining({ type: 'encoder', mediaTime: 5 }),
                        expect.objectContaining({ type: 'captured', mediaTime: 1 })
                    ]
                }));
            });

            it('takes the timescale from the init segment when enableManifestTimescaleMismatchFix is enabled', () => {
                settings.update({ streaming: { enableManifestTimescaleMismatchFix: true } });
                boxParser.getMediaTimescaleFromMoov.mockReturnValue(90000);

                trigger(Events.INIT_FRAGMENT_LOADED, {
                    chunk: { bytes: new ArrayBuffer(8), representation: { id: 1 } }
                });

                expect(representations[1].timescale).toBe(90000);
            });

            it('applies the timescale of an init segment to the representation with its non-numeric id', () => {
                representations[0].id = 'video=1000';
                representations[1].id = 'video=4000';
                settings.update({ streaming: { enableManifestTimescaleMismatchFix: true } });
                boxParser.getMediaTimescaleFromMoov.mockReturnValue(90000);

                trigger(Events.INIT_FRAGMENT_LOADED, {
                    chunk: { bytes: new ArrayBuffer(8), representation: { id: 'video=4000' } }
                });

                expect(representations[1].timescale).toBe(90000);
                expect(representations[0].timescale).toBe(1);
            });
        });

        describe('prepareQualityChange', () => {
            function switchQuality(reason) {
                streamProcessor.prepareQualityChange({
                    newRepresentation: representations[1],
                    oldRepresentation: representations[0],
                    reason
                });
                return flush();
            }

            it('replaces the buffer and continues at the current time for a forced replacement', async () => {
                const onReplacementStarted = vi.fn();
                eventBus.on(Events.BUFFER_REPLACEMENT_STARTED, onReplacementStarted);
                playbackController.setTime(14);

                await switchQuality({ forceReplace: true });

                expect(fragmentModel.abortRequests).toHaveBeenCalled();
                expect(onReplacementStarted).toHaveBeenCalled();
                expect(bufferController.prepareForForceReplacementQualitySwitch).toHaveBeenCalledWith(
                    representations[1], representations[0]
                );
                expect(streamProcessor.getBufferingTime()).toBe(14);
                expect(bufferController.setSeekTarget).toHaveBeenCalledWith(14);
                expect(scheduleController.startScheduleTimer).toHaveBeenCalled();
            });

            it('seeks slightly ahead to flush the decoder when flushBufferAtTrackSwitch is enabled', async () => {
                settings.update({ streaming: { buffer: { flushBufferAtTrackSwitch: true } } });
                playbackController.setTime(14);

                await switchQuality({ forceReplace: true });

                expect(playbackController.seek).toHaveBeenCalledWith(14.001, false, true);
            });

            it('repeats the abandoned request in the new quality', async () => {
                const repeated = createMediaRequest();
                dashHandler.repeatSegmentRequest.mockReturnValue(repeated);

                await switchQuality({ forceAbandon: true });
                trigger(Events.MEDIA_FRAGMENT_NEEDED);

                expect(bufferController.prepareForAbandonQualitySwitch).toHaveBeenCalled();
                expect(fragmentModel.abortRequests).toHaveBeenCalled();
                expect(fragmentModel.executeRequest).toHaveBeenCalledWith(repeated);
            });

            describe('when the abandoned segment finishes loading', () => {
                const mediaRequest = { type: HTTPRequest.MEDIA_SEGMENT_TYPE };
                const initRequest = { type: HTTPRequest.INIT_SEGMENT_TYPE };
                let requests;

                // Runs the abandon switch; the requests change state while the buffer is being prepared
                async function abandon({ before, after }) {
                    requests = { loading: [], executed: [], ...before };
                    bufferController.prepareForAbandonQualitySwitch.mockImplementation(() => {
                        requests = { loading: [], executed: [], ...after };
                        return Promise.resolve();
                    });
                    await switchQuality({ forceAbandon: true });
                    trigger(Events.MEDIA_FRAGMENT_NEEDED);
                }

                beforeEach(() => {
                    fragmentModel.getRequests.mockImplementation(({ state }) => requests[state]);
                });

                [
                    { title: 'and nothing else is loading', loading: [] },
                    { title: 'and the init segment is already loading', loading: [initRequest] }
                ].forEach(({ title, loading }) => {
                    it(`continues with the next segment if it finishes during the preparation ${title}`, async () => {
                        await abandon({
                            before: { loading: [mediaRequest] },
                            after: { loading, executed: [mediaRequest] }
                        });

                        expect(dashHandler.repeatSegmentRequest).not.toHaveBeenCalled();
                        expect(dashHandler.getNextSegmentRequest).toHaveBeenCalled();
                    });
                });

                [
                    {
                        title: 'it is still loading after the preparation',
                        before: { loading: [mediaRequest] },
                        after: { loading: [mediaRequest] }
                    },
                    {
                        title: 'its download fails during the preparation',
                        before: { loading: [mediaRequest] },
                        after: {}
                    },
                    {
                        title: 'it finished before the preparation, which can discard it',
                        before: { executed: [mediaRequest] },
                        after: { executed: [mediaRequest] }
                    }
                ].forEach(({ title, before, after }) => {
                    it(`repeats the segment if ${title}`, async () => {
                        await abandon({ before, after });

                        expect(dashHandler.repeatSegmentRequest).toHaveBeenCalled();
                    });
                });
            });

            it('replaces the buffered lower quality ahead of the current time in fast switch mode', async () => {
                mediaPlayerModel.getFastSwitchEnabled.mockReturnValue(true);
                representations[1].fragmentDuration = 2;
                fragmentModel.getRequests.mockReturnValue([{ bandwidth: 1000 }]);
                bufferController.getBufferLevel.mockReturnValue(10);
                playbackController.setTime(10);

                await switchQuality();

                expect(bufferController.prepareForFastQualitySwitch).toHaveBeenCalled();
                expect(streamProcessor.getBufferingTime()).toBe(13);
            });

            [
                { description: 'the buffered quality is higher', requestBandwidth: 9000000, bufferLevel: 10 },
                { description: 'not enough is buffered', requestBandwidth: 1000, bufferLevel: 1 }
            ].forEach(({ description, requestBandwidth, bufferLevel }) => {
                it(`falls back to a default switch in fast switch mode when ${description}`, async () => {
                    mediaPlayerModel.getFastSwitchEnabled.mockReturnValue(true);
                    fragmentModel.getRequests.mockImplementation(({ state }) => {
                        return state === 'executed' ? [{ bandwidth: requestBandwidth }] : [];
                    });
                    bufferController.getBufferLevel.mockReturnValue(bufferLevel);

                    await switchQuality();

                    expect(bufferController.prepareForFastQualitySwitch).not.toHaveBeenCalled();
                    expect(bufferController.prepareForDefaultQualitySwitch).toHaveBeenCalled();
                });
            });

            it('appends after the buffered media for a default switch without segment alignment', async () => {
                mediaInfo.segmentAlignment = false;
                bufferController.getContinuousBufferTimeForTargetTime.mockReturnValue(24);

                await switchQuality();

                expect(bufferController.prepareForDefaultQualitySwitch).toHaveBeenCalled();
                expect(streamProcessor.getBufferingTime()).toBe(24);
                expect(scheduleController.startScheduleTimer).toHaveBeenCalled();
            });

            it('records the representation switch in the play list metrics', async () => {
                await switchQuality();

                expect(dashMetrics.pushPlayListTraceMetrics).toHaveBeenCalledWith(
                    expect.any(Date), PlayListTrace.REPRESENTATION_SWITCH_STOP_REASON
                );
                expect(dashMetrics.createPlaylistTraceMetrics).toHaveBeenCalledWith(1, 0, null);
            });

            it('does nothing without a new representation', () => {
                streamProcessor.prepareQualityChange({ oldRepresentation: representations[0] });

                expect(representationController.prepareQualityChange).not.toHaveBeenCalled();
            });

            it('selects the media info of the new AdaptationSet for a switch across AdaptationSets', async () => {
                const otherMediaInfo = { ...mediaInfo, id: 'other' };
                const newRepresentation = { ...representations[1], mediaInfo: otherMediaInfo };
                const onNewTrack = vi.fn();
                eventBus.on(MediaPlayerEvents.NEW_TRACK_SELECTED, onNewTrack);

                streamProcessor.prepareQualityChange({
                    newRepresentation,
                    oldRepresentation: representations[0],
                    isAdaptationSetSwitch: true
                });
                await flush();

                expect(scheduleController.setSwitchTrack).toHaveBeenCalledWith(true);
                expect(onNewTrack).toHaveBeenCalledWith(expect.objectContaining({ value: otherMediaInfo }));
                expect(streamProcessor.getMediaInfo()).toBe(otherMediaInfo);
                expect(bufferController.prepareForDefaultQualitySwitch).toHaveBeenCalled();
            });

            it('passes the quality change to the enhancement stream processor', () => {
                const enhancement = { prepareQualityChange: vi.fn() };
                streamProcessor.setEnhancementStreamProcessor(enhancement);
                const e = { newRepresentation: representations[1], oldRepresentation: representations[0] };

                streamProcessor.prepareQualityChange(e);

                expect(enhancement.prepareQualityChange).toHaveBeenCalledWith(e);
                expect(representationController.prepareQualityChange).toHaveBeenCalled();
            });
        });

        describe('enhancement stream processor', () => {
            let enhancementProcessor;

            function representation(type) {
                return { ...representations[1], mediaInfo: { ...mediaInfo, type } };
            }

            beforeEach(async () => {
                enhancementProcessor = await createAndSelect({ type: Constants.ENHANCEMENT });
                scheduleController.reset.mockClear();
            });

            afterEach(() => {
                enhancementProcessor.reset();
            });

            it('stops scheduling when the new representation has no enhancement', () => {
                enhancementProcessor.prepareQualityChange({
                    newRepresentation: representation(Constants.VIDEO),
                    oldRepresentation: representation(Constants.ENHANCEMENT)
                });

                expect(scheduleController.reset).toHaveBeenCalled();
            });

            it('starts scheduling when the new representation has an enhancement', async () => {
                enhancementProcessor.prepareQualityChange({
                    newRepresentation: representation(Constants.ENHANCEMENT),
                    oldRepresentation: representation(Constants.VIDEO)
                });
                await flush();

                expect(scheduleController.setup).toHaveBeenCalled();
                expect(scheduleController.startScheduleTimer).toHaveBeenCalled();
            });
        });

        describe('prepareTrackSwitch', () => {
            it('replaces the buffer for text tracks', async () => {
                const textProcessor = await createAndSelect({ type: 'text' });
                playbackController.setTime(5);

                await textProcessor.prepareTrackSwitch(representations[0]);

                expect(bufferController.prepareForReplacementTrackSwitch).toHaveBeenCalledWith(
                    representations[0], representations[0]
                );
                expect(textProcessor.getBufferingTime()).toBe(5);
                textProcessor.reset();
            });

            it('replaces the buffer in alwaysReplace mode when the stream does not end soon', async () => {
                settings.update({
                    streaming: { trackSwitchMode: { video: Constants.TRACK_SWITCH_MODE_ALWAYS_REPLACE } }
                });
                vi.spyOn(playbackController, 'getTimeToStreamEnd').mockReturnValue(50);

                await streamProcessor.prepareTrackSwitch(representations[0]);

                expect(scheduleController.setSwitchTrack).toHaveBeenCalledWith(true);
                expect(bufferController.prepareForReplacementTrackSwitch).toHaveBeenCalled();
            });

            it('signals completed buffering again when buffering is completed and nothing is replaced', async () => {
                bufferController.getIsBufferingCompleted.mockReturnValue(true);
                const onBufferingCompleted = vi.fn();
                eventBus.on(Events.BUFFERING_COMPLETED, onBufferingCompleted);

                await streamProcessor.prepareTrackSwitch(representations[0]);

                expect(bufferController.prepareForNonReplacementTrackSwitch).toHaveBeenCalled();
                expect(onBufferingCompleted).toHaveBeenCalledOnce();
            });

            it('appends after the buffered media when nothing is replaced', async () => {
                bufferController.getContinuousBufferTimeForTargetTime.mockReturnValue(40);

                await streamProcessor.prepareTrackSwitch(representations[0]);

                expect(bufferController.prepareForNonReplacementTrackSwitch).toHaveBeenCalled();
                expect(streamProcessor.getBufferingTime()).toBe(40);
            });

            it('waits for an ongoing request before preparing the buffer when nothing is replaced', async () => {
                fragmentModel.getRequests.mockReturnValueOnce([{}]);

                const prepared = streamProcessor.prepareTrackSwitch(representations[0]);
                await flush();
                expect(bufferController.prepareForNonReplacementTrackSwitch).not.toHaveBeenCalled();

                trigger(MediaPlayerEvents.FRAGMENT_LOADING_COMPLETED, { request: createMediaRequest() });
                await prepared;

                expect(bufferController.prepareForNonReplacementTrackSwitch).toHaveBeenCalled();
            });
        });

        describe('updateStreamInfo', () => {
            it('switches the representation controller to dynamic when the manifest becomes dynamic', async () => {
                await streamProcessor.updateStreamInfo({ ...streamInfo, manifestInfo: { isDynamic: true } });

                expect(representationController.setIsDynamic).toHaveBeenCalledWith(true);
                expect(dashHandler.initialize).toHaveBeenLastCalledWith(true);
                expect(bufferController.updateAppendWindow).toHaveBeenCalled();
            });

            it('keeps the append window once buffering is completed', async () => {
                bufferController.getIsBufferingCompleted.mockReturnValue(true);

                await streamProcessor.updateStreamInfo({ ...streamInfo, duration: 200 });

                expect(bufferController.updateAppendWindow).not.toHaveBeenCalled();
                expect(streamProcessor.getStreamInfo().duration).toBe(200);
            });
        });

        describe('accessors', () => {
            it('delegates to the buffer controller', async () => {
                const mediaSource = new MediaSourceMock();
                bufferController.getMediaSource.mockReturnValue(mediaSource);
                bufferController.getBufferLevel.mockReturnValue(7);

                await streamProcessor.setMediaSource(mediaSource);
                streamProcessor.dischargePreBuffer();

                expect(bufferController.setMediaSource).toHaveBeenCalledWith(mediaSource, mediaInfo);
                expect(bufferController.dischargePreBuffer).toHaveBeenCalled();
                expect(streamProcessor.getMediaSource()).toBe(mediaSource);
                expect(streamProcessor.getBufferLevel()).toBe(7);
                expect(streamProcessor.isBufferingCompleted()).toBe(false);
            });

            it('returns the media infos set with setMediaInfoArray', () => {
                streamProcessor.setMediaInfoArray([mediaInfo]);

                expect(streamProcessor.getAllMediaInfos()).toEqual([mediaInfo]);
            });

            it('returns the representation for an id', () => {
                expect(streamProcessor.getRepresentation(1)).toBe(representations[1]);
            });

            it('probes the next request without executing it', () => {
                const request = createMediaRequest();
                dashHandler.getNextSegmentRequestIdempotent.mockReturnValue(request);

                expect(streamProcessor.probeNextRequest()).toBe(request);
                expect(fragmentModel.executeRequest).not.toHaveBeenCalled();
            });

            it('records the play list trace on finalisePlayList', () => {
                const time = new Date();

                streamProcessor.finalisePlayList(time, 'reason');

                expect(dashMetrics.pushPlayListTraceMetrics).toHaveBeenCalledWith(time, 'reason');
            });

            it('creates the buffer sink only once', async () => {
                const sink = { getAllBufferRanges: () => [] };
                bufferController.getBuffer.mockReturnValue(null);
                bufferController.createBufferSink.mockResolvedValue(sink);

                await streamProcessor.createBufferSinks(new Map(), representations[0]);
                bufferController.getBuffer.mockReturnValue(sink);
                const existing = await streamProcessor.createBufferSinks(new Map(), representations[0]);

                expect(bufferController.createBufferSink).toHaveBeenCalledOnce();
                expect(bufferController.createBufferSink)
                    .toHaveBeenCalledWith(mediaInfo, new Map(), representations[0]);
                expect(existing).toBe(sink);
            });
        });
    });
});
