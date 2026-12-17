import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import OfflineStreamProcessor from '../../../../src/offline/OfflineStreamProcessor.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Errors from '../../../../src/core/errors/Errors.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('OfflineStreamProcessor', () => {
    const MANIFEST_ID = 'manifest-1';
    const REPRESENTATION_ID = 'video_1';
    const NUMBER_OF_SEGMENTS = 5;

    let context;
    let eventBus;
    let streamInfo;
    let mediaInfo;
    let representation;
    let adapter;
    let offlineStoreController;
    let segmentsController;
    let dashHandler;
    let representationController;
    let fragmentModel;
    let fragmentLoader;
    let created;
    let completed;
    let progression;

    function createUnderTest(overrides = {}) {
        return OfflineStreamProcessor(context).create({
            id: MANIFEST_ID,
            streamInfo,
            debug: new DebugMock(),
            events: Events,
            errors: Errors,
            eventBus,
            constants: Constants,
            dashConstants: DashConstants,
            settings: {},
            type: Constants.VIDEO,
            mimeType: 'video/mp4',
            bitrate: { id: REPRESENTATION_ID },
            errHandler: {},
            mediaPlayerModel: {},
            abrController: {},
            playbackController: {},
            adapter,
            dashMetrics: {},
            baseURLController: {},
            timelineConverter: {},
            offlineStoreController,
            segmentBaseController: {},
            callbacks: { completed, progression },
            ...overrides
        });
    }

    // Creates and initializes the processor the way OfflineStream does
    function createAndInitialize(overrides) {
        const processor = createUnderTest(overrides);
        processor.initialize(mediaInfo);
        return processor;
    }

    async function createAndStart(overrides) {
        const processor = createAndInitialize(overrides);
        processor.start();
        await flush();
        return processor;
    }

    function flush() {
        return new Promise((resolve) => setTimeout(resolve, 0));
    }

    function createRequest(overrides = {}) {
        return {
            type: 'MediaSegment',
            index: 3,
            representationId: REPRESENTATION_ID,
            url: 'https://cdn.example.com/video_1/3.m4s',
            ...overrides
        };
    }

    function triggerFragmentLoaded(payload) {
        eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, { sender: fragmentModel, response: 'bytes', ...payload });
    }

    // Registers a stub for every collaborator the processor creates and records the config it was created with
    function stubFactory(name, stub) {
        FactoryMaker.extend(name, (config) => {
            created[name] = config;
            return stub;
        }, false, context);
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        created = {};
        completed = vi.fn();
        progression = vi.fn();
        streamInfo = { id: 'period-0', start: 0, duration: 30 };
        mediaInfo = { type: Constants.VIDEO, isFragmented: true };
        representation = { id: REPRESENTATION_ID, numberOfSegments: NUMBER_OF_SEGMENTS };
        adapter = { getVoRepresentations: vi.fn(() => [{ id: 'video_0' }, { id: REPRESENTATION_ID }]) };
        offlineStoreController = {
            storeFragment: vi.fn(() => Promise.resolve()),
            setRepresentationCurrentState: vi.fn(),
            getRepresentationCurrentState: vi.fn(() => Promise.resolve(null))
        };
        segmentsController = { name: 'segmentsController' };
        dashHandler = {
            initialize: vi.fn(),
            getInitRequest: vi.fn(() => createRequest({ type: 'InitializationSegment', index: NaN })),
            getNextSegmentRequest: vi.fn(() => createRequest({ index: 0 })),
            setCurrentIndex: vi.fn(),
            reset: vi.fn()
        };
        representationController = {
            updateData: vi.fn(),
            getCurrentRepresentation: vi.fn(() => representation)
        };
        fragmentModel = { executeRequest: vi.fn(), removeExecutedRequestsBeforeTime: vi.fn() };
        fragmentLoader = { name: 'fragmentLoader' };
        stubFactory('SegmentsController', segmentsController);
        stubFactory('DashHandler', dashHandler);
        stubFactory('RepresentationController', representationController);
        stubFactory('FragmentModel', fragmentModel);
        stubFactory('FragmentLoader', fragmentLoader);
    });

    describe('setup', () => {
        it('creates the segments controller for its type and stream', () => {
            createUnderTest();

            expect(created.SegmentsController).toEqual(expect.objectContaining({
                type: Constants.VIDEO,
                streamInfo,
                eventBus
            }));
        });

        it('passes the segments controller to the dash handler and the representation controller', () => {
            createUnderTest();

            expect(created.DashHandler).toEqual(expect.objectContaining({ type: Constants.VIDEO, segmentsController }));
            expect(created.RepresentationController).toEqual(expect.objectContaining({
                type: Constants.VIDEO,
                adapter,
                segmentsController
            }));
        });

        it('creates the fragment model with its own fragment loader', () => {
            createUnderTest();

            expect(created.FragmentModel).toEqual(expect.objectContaining({ streamInfo, fragmentLoader }));
        });
    });

    describe('initialize', () => {
        it('initializes the dash handler without a dynamic manifest', () => {
            createAndInitialize();

            expect(dashHandler.initialize).toHaveBeenCalledWith(false);
        });

        it('updates the representation controller with the representation of its bitrate', () => {
            const processor = createAndInitialize();

            expect(adapter.getVoRepresentations).toHaveBeenCalledWith(mediaInfo);
            expect(representationController.updateData).toHaveBeenCalledWith(
                [{ id: 'video_0' }, { id: REPRESENTATION_ID }], true, REPRESENTATION_ID);
            expect(processor.getMediaInfo()).toBe(mediaInfo);
        });

        [Constants.VIDEO, Constants.AUDIO, Constants.TEXT].forEach((type) => {
            it(`marks the processor as updating for type ${type}`, () => {
                const processor = createAndInitialize({ type });

                expect(processor.isUpdating()).toBe(true);
                expect(representationController.updateData).toHaveBeenCalledOnce();
            });
        });

        [Constants.MUXED, Constants.IMAGE].forEach((type) => {
            it(`does not update the representation controller for type ${type}`, () => {
                const processor = createAndInitialize({ type });

                expect(processor.isUpdating()).toBe(false);
                expect(representationController.updateData).not.toHaveBeenCalled();
            });
        });

        it('throws when its bitrate is not one of the representations of the media info', () => {
            const processor = createUnderTest({ bitrate: { id: 'unknown' } });

            // Current behaviour, not the intended one (#5280): an unknown bitrate id fails with a TypeError on
            // `quality.id` instead of being reported as an error.
            expect(() => processor.initialize(mediaInfo)).toThrow(TypeError);
        });
    });

    describe('getters', () => {
        it('returns its type', () => {
            const processor = createUnderTest({ type: Constants.AUDIO });

            expect(processor.getType()).toBe(Constants.AUDIO);
        });

        it('returns the representation controller it created', () => {
            const processor = createUnderTest();

            expect(processor.getRepresentationController()).toBe(representationController);
        });

        it('returns the id of the current representation', () => {
            const processor = createUnderTest();

            expect(processor.getRepresentationId()).toBe(REPRESENTATION_ID);
        });

        it('counts the init segment in the number of available segments', () => {
            const processor = createUnderTest();

            expect(processor.getAvailableSegmentsNumber()).toBe(NUMBER_OF_SEGMENTS + 1);
        });
    });

    describe('start', () => {
        it('throws when there is no current representation', () => {
            representationController.getCurrentRepresentation.mockReturnValue(null);
            const processor = createAndInitialize();

            expect(() => processor.start()).toThrow('Start denied to OfflineStreamProcessor');
            expect(offlineStoreController.getRepresentationCurrentState).not.toHaveBeenCalled();
        });

        it('reads the stored download state of its representation', async () => {
            await createAndStart();

            expect(offlineStoreController.getRepresentationCurrentState)
                .toHaveBeenCalledWith(MANIFEST_ID, REPRESENTATION_ID);
        });

        it('downloads the init segment first when no state is stored', async () => {
            await createAndStart();

            expect(dashHandler.getInitRequest).toHaveBeenCalledWith(mediaInfo, representation);
            expect(dashHandler.setCurrentIndex).not.toHaveBeenCalled();
            expect(fragmentModel.executeRequest).toHaveBeenCalledOnce();
            expect(fragmentModel.executeRequest).toHaveBeenCalledWith(
                expect.objectContaining({ type: 'InitializationSegment' }));
        });

        it('downloads the init segment when reading the stored state fails', async () => {
            offlineStoreController.getRepresentationCurrentState.mockReturnValue(Promise.reject(new Error('no db')));

            await createAndStart();

            expect(fragmentModel.executeRequest).toHaveBeenCalledWith(
                expect.objectContaining({ type: 'InitializationSegment' }));
        });

        it('resumes from the stored index and downloaded segment count', async () => {
            offlineStoreController.getRepresentationCurrentState.mockReturnValue(
                Promise.resolve({ index: 2, downloaded: 4 }));
            await createAndStart();

            triggerFragmentLoaded({ request: createRequest({ type: 'InitializationSegment' }) });

            expect(dashHandler.setCurrentIndex).toHaveBeenCalledWith(2);
            expect(progression).toHaveBeenCalledWith(expect.anything(), 5, NUMBER_OF_SEGMENTS + 1);
        });

        it('does not execute a request when there is no init request', async () => {
            dashHandler.getInitRequest.mockReturnValue(null);

            await createAndStart();

            expect(fragmentModel.executeRequest).not.toHaveBeenCalled();
        });

        [null, undefined].forEach((missing) => {
            it(`does not download when the representation becomes ${missing} before the state is read`, async () => {
                const processor = createAndInitialize();

                processor.start();
                representationController.getCurrentRepresentation.mockReturnValue(missing);
                await flush();

                expect(dashHandler.getInitRequest).not.toHaveBeenCalled();
                expect(fragmentModel.executeRequest).not.toHaveBeenCalled();
            });
        });

        it('continues with the next media segment when started again after a stop', async () => {
            const processor = await createAndStart();
            processor.stop();

            processor.start();
            await flush();

            expect(dashHandler.getInitRequest).toHaveBeenCalledOnce();
            expect(dashHandler.getNextSegmentRequest).toHaveBeenCalledOnce();
            expect(fragmentModel.executeRequest).toHaveBeenCalledTimes(2);
        });
    });

    describe('on FRAGMENT_LOADING_COMPLETED', () => {
        it('ignores fragments of another fragment model', async () => {
            await createAndStart();

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, { sender: {}, request: createRequest() });

            expect(offlineStoreController.storeFragment).not.toHaveBeenCalled();
            expect(fragmentModel.executeRequest).toHaveBeenCalledOnce();
        });

        it('stores the init segment under the representation id and "init"', async () => {
            await createAndStart();

            triggerFragmentLoaded({ request: createRequest({ type: 'InitializationSegment' }), response: 'init' });
            await flush();

            expect(offlineStoreController.storeFragment).toHaveBeenCalledWith(MANIFEST_ID, 'video_1_init', 'init');
            expect(offlineStoreController.setRepresentationCurrentState).not.toHaveBeenCalled();
        });

        it('stores a media segment under its index and saves the download state', async () => {
            await createAndStart();

            triggerFragmentLoaded({ request: createRequest({ index: 3 }), response: 'media' });
            await flush();

            expect(offlineStoreController.storeFragment).toHaveBeenCalledWith(MANIFEST_ID, 'video_1_3', 'media');
            expect(offlineStoreController.setRepresentationCurrentState)
                .toHaveBeenCalledWith(MANIFEST_ID, REPRESENTATION_ID, { index: 3, downloaded: 1 });
        });

        it('requests the next segment and reports the progression', async () => {
            const next = createRequest({ index: 0 });
            dashHandler.getNextSegmentRequest.mockReturnValue(next);
            const processor = await createAndStart();

            triggerFragmentLoaded({ request: createRequest({ type: 'InitializationSegment' }) });

            expect(dashHandler.getNextSegmentRequest).toHaveBeenCalledWith(mediaInfo, representation);
            expect(progression).toHaveBeenCalledWith(processor, 1, NUMBER_OF_SEGMENTS + 1);
            expect(fragmentModel.executeRequest).toHaveBeenLastCalledWith(next);
        });

        it('counts each loaded segment in the progression', async () => {
            await createAndStart();

            triggerFragmentLoaded({ request: createRequest({ type: 'InitializationSegment' }) });
            triggerFragmentLoaded({ request: createRequest({ index: 0 }) });
            triggerFragmentLoaded({ request: createRequest({ index: 1 }) });

            expect(progression.mock.calls.map((call) => call[1])).toEqual([1, 2, 3]);
        });

        it('does not execute a request when there is no next segment', async () => {
            dashHandler.getNextSegmentRequest.mockReturnValue(null);
            await createAndStart();

            triggerFragmentLoaded({ request: createRequest({ type: 'InitializationSegment' }) });

            expect(fragmentModel.executeRequest).toHaveBeenCalledOnce();
            expect(progression).toHaveBeenCalledOnce();
        });

        it('does not report the progression without a progression callback', async () => {
            await createAndStart({ callbacks: { completed } });

            triggerFragmentLoaded({ request: createRequest({ type: 'InitializationSegment' }) });

            expect(progression).not.toHaveBeenCalled();
            expect(fragmentModel.executeRequest).toHaveBeenCalledTimes(2);
        });

        it('stores nothing but continues the download when the event has no request', async () => {
            await createAndStart();

            triggerFragmentLoaded({ request: null });

            expect(offlineStoreController.storeFragment).not.toHaveBeenCalled();
            expect(progression).toHaveBeenCalledWith(expect.anything(), 1, NUMBER_OF_SEGMENTS + 1);
            expect(fragmentModel.executeRequest).toHaveBeenCalledTimes(2);
        });

        it('retries a failed request that has a service location', async () => {
            await createAndStart();
            const failed = createRequest({ serviceLocation: 'cdn-a' });

            triggerFragmentLoaded({ request: failed, error: new Error('404') });

            expect(fragmentModel.executeRequest).toHaveBeenLastCalledWith(failed);
            expect(dashHandler.getNextSegmentRequest).not.toHaveBeenCalled();
            expect(progression).not.toHaveBeenCalled();
        });

        it('does not retry a failed request after the processor stopped', async () => {
            const processor = await createAndStart();
            processor.stop();

            triggerFragmentLoaded({ request: createRequest({ serviceLocation: 'cdn-a' }), error: new Error('404') });

            expect(fragmentModel.executeRequest).toHaveBeenCalledOnce();
            expect(dashHandler.getNextSegmentRequest).not.toHaveBeenCalled();
        });

        it('stores a failed fragment without a service location and moves on', async () => {
            await createAndStart();

            triggerFragmentLoaded({ request: createRequest({ index: 3 }), response: null, error: new Error('404') });
            await flush();

            // Current behaviour, not the intended one (#5276): a failed fragment is stored (with an empty response) and
            // counted as downloaded, so the offline record silently misses this segment.
            expect(offlineStoreController.storeFragment).toHaveBeenCalledWith(MANIFEST_ID, 'video_1_3', null);
            expect(offlineStoreController.setRepresentationCurrentState)
                .toHaveBeenCalledWith(MANIFEST_ID, REPRESENTATION_ID, { index: 3, downloaded: 1 });
            expect(dashHandler.getNextSegmentRequest).toHaveBeenCalledOnce();
        });
    });

    describe('on STREAM_REQUESTING_COMPLETED', () => {
        it('ignores the event of another fragment model', async () => {
            await createAndStart();

            eventBus.trigger(Events.STREAM_REQUESTING_COMPLETED, { fragmentModel: {} });

            expect(completed).not.toHaveBeenCalled();
        });

        it('calls the completed callback and stops downloading', async () => {
            await createAndStart();

            eventBus.trigger(Events.STREAM_REQUESTING_COMPLETED, { fragmentModel });
            triggerFragmentLoaded({ request: createRequest({ type: 'InitializationSegment' }) });

            expect(completed).toHaveBeenCalledOnce();
            expect(dashHandler.getNextSegmentRequest).not.toHaveBeenCalled();
        });
    });

    describe('stop', () => {
        it('stays stopped when called twice', async () => {
            const processor = await createAndStart();

            processor.stop();
            processor.stop();
            triggerFragmentLoaded({ request: createRequest({ type: 'InitializationSegment' }) });

            expect(fragmentModel.executeRequest).toHaveBeenCalledOnce();
        });
    });

    describe('removeExecutedRequestsBeforeTime', () => {
        it('forwards the time to the fragment model', () => {
            const processor = createUnderTest();

            processor.removeExecutedRequestsBeforeTime(30);

            expect(fragmentModel.removeExecutedRequestsBeforeTime).toHaveBeenCalledWith(30);
        });
    });

    describe('reset', () => {
        it('resets the dash handler', () => {
            const processor = createAndInitialize();

            processor.reset();

            expect(dashHandler.reset).toHaveBeenCalledOnce();
            expect(processor.isUpdating()).toBe(false);
        });

        it('stops listening to fragment and stream events', async () => {
            const processor = await createAndStart();

            processor.reset();
            triggerFragmentLoaded({ request: createRequest() });
            eventBus.trigger(Events.STREAM_REQUESTING_COMPLETED, { fragmentModel });

            expect(offlineStoreController.storeFragment).not.toHaveBeenCalled();
            expect(completed).not.toHaveBeenCalled();
        });

        it('downloads the init segment again when started after a reset', async () => {
            const processor = await createAndStart();
            processor.reset();

            processor.start();
            await flush();

            expect(dashHandler.getInitRequest).toHaveBeenCalledTimes(2);
        });
    });
});
