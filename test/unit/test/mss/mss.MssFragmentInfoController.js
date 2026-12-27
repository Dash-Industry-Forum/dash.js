import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import MssFragmentInfoController from '../../../../src/mss/MssFragmentInfoController.js';
import FragmentRequest from '../../../../src/streaming/vo/FragmentRequest.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('MssFragmentInfoController', () => {
    const TIMESCALE = 10000000;
    const BASE_URL = 'https://cdn.example.com/live.isml/';
    let context;
    let segments;
    let representation;
    let fragmentModel;
    let baseURLController;
    let streamProcessor;

    function createUnderTest() {
        const controller = MssFragmentInfoController(context).create({
            streamProcessor,
            baseURLController,
            debug: new DebugMock()
        });
        controller.initialize();
        return controller;
    }

    function lastRequest() {
        const calls = fragmentModel.executeRequest.mock.calls;
        return calls[calls.length - 1][0];
    }

    function createLoadedEvent(request) {
        return { request, response: new ArrayBuffer(8) };
    }

    beforeEach(() => {
        context = {};
        vi.useFakeTimers();
        segments = [
            { t: 1000 * TIMESCALE, d: 2 * TIMESCALE },
            { t: 1002 * TIMESCALE, d: 2 * TIMESCALE }
        ];
        const adaptation = {
            SegmentTemplate: {
                timescale: TIMESCALE,
                media: 'QualityLevels($Bandwidth$)/Fragments(audio=$Time$)',
                SegmentTimeline: { S: segments }
            }
        };
        const manifest = { Period: [{ AdaptationSet: [{}, adaptation] }] };
        representation = {
            path: 'representation-path',
            bandwidth: 128000,
            adaptation: { index: 1, period: { index: 0, mpd: { manifest } } }
        };
        fragmentModel = { executeRequest: vi.fn(), isFragmentLoadedOrPending: vi.fn(() => false) };
        baseURLController = { resolve: vi.fn(() => ({ url: BASE_URL })) };
        streamProcessor = {
            getType: () => 'audio',
            getFragmentModel: () => fragmentModel,
            getRepresentationController: () => ({ getCurrentRepresentation: () => representation })
        };
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('initialize', () => {
        it('takes the type of the stream processor', () => {
            const controller = createUnderTest();

            expect(controller.getType()).toBe('audio');
            expect(controller.controllerType).toBe('MssFragmentInfoController');
        });
    });

    describe('start', () => {
        it('requests the FragmentInfo of the last segment of the timeline', () => {
            const controller = createUnderTest();

            controller.start();

            expect(fragmentModel.executeRequest).toHaveBeenCalledOnce();
            const request = lastRequest();
            expect(request).toBeInstanceOf(FragmentRequest);
            expect(request).toMatchObject({
                mediaType: 'audio',
                type: HTTPRequest.MSS_FRAGMENT_INFO_SEGMENT_TYPE,
                startTime: 1002,
                duration: 2,
                timescale: TIMESCALE,
                bandwidth: 128000,
                index: 0,
                adaptationIndex: 1,
                representation,
                url: `${BASE_URL}QualityLevels(128000)/FragmentInfo(audio=${1002 * TIMESCALE})`
            });
            expect(baseURLController.resolve).toHaveBeenCalledWith('representation-path');
        });

        it('uses the original manifest timestamp in the url when the segment has one', () => {
            segments[1].tManifest = '12345678901234567890';
            const controller = createUnderTest();

            controller.start();

            expect(lastRequest().url).toBe(`${BASE_URL}QualityLevels(128000)/FragmentInfo(audio=12345678901234567890)`);
            expect(lastRequest().startTime).toBe(1002);
        });

        it('requests only once when it is already started', () => {
            const controller = createUnderTest();

            controller.start();
            controller.start();

            expect(fragmentModel.executeRequest).toHaveBeenCalledOnce();
        });

        it('stops without a request when the FragmentInfo is already loaded or pending (end of timeline)', () => {
            fragmentModel.isFragmentLoadedOrPending.mockReturnValue(true);
            const controller = createUnderTest();

            controller.start();
            controller.start();

            expect(fragmentModel.isFragmentLoadedOrPending).toHaveBeenCalledTimes(2);
            expect(fragmentModel.isFragmentLoadedOrPending.mock.calls[0][0].startTime).toBe(1002);
            expect(fragmentModel.executeRequest).not.toHaveBeenCalled();
        });
    });

    describe('fragmentInfoLoaded', () => {
        it('requests the next FragmentInfo when the duration of the loaded fragment has elapsed', () => {
            const controller = createUnderTest();
            controller.start();

            controller.fragmentInfoLoaded(createLoadedEvent(lastRequest()));
            segments.push({ t: 1004 * TIMESCALE, d: 2 * TIMESCALE });
            vi.advanceTimersByTime(1999);

            expect(fragmentModel.executeRequest).toHaveBeenCalledOnce();

            vi.advanceTimersByTime(1);

            expect(fragmentModel.executeRequest).toHaveBeenCalledTimes(2);
            expect(lastRequest()).toMatchObject({
                startTime: 1004,
                index: 1,
                url: `${BASE_URL}QualityLevels(128000)/FragmentInfo(audio=${1004 * TIMESCALE})`
            });
        });

        it('subtracts the elapsed wall clock time from the delay of the next request', () => {
            const controller = createUnderTest();
            controller.start();
            controller.fragmentInfoLoaded(createLoadedEvent(lastRequest()));
            segments.push({ t: 1004 * TIMESCALE, d: 2 * TIMESCALE });
            vi.advanceTimersByTime(2000);
            vi.advanceTimersByTime(500);

            // Fragments from 1002 s to 1006 s loaded after 2.5 s wall clock time => next request in 1.5 s
            controller.fragmentInfoLoaded(createLoadedEvent(lastRequest()));
            segments.push({ t: 1006 * TIMESCALE, d: 2 * TIMESCALE });
            vi.advanceTimersByTime(1499);

            expect(fragmentModel.executeRequest).toHaveBeenCalledTimes(2);

            vi.advanceTimersByTime(1);

            expect(fragmentModel.executeRequest).toHaveBeenCalledTimes(3);
            expect(lastRequest().startTime).toBe(1006);
        });

        it('requests the next FragmentInfo immediately when the wall clock is ahead of the fragments', () => {
            const controller = createUnderTest();
            controller.start();
            controller.fragmentInfoLoaded(createLoadedEvent(lastRequest()));
            vi.advanceTimersByTime(2000);
            vi.advanceTimersByTime(10000);

            controller.fragmentInfoLoaded(createLoadedEvent(lastRequest()));
            vi.advanceTimersByTime(0);

            expect(fragmentModel.executeRequest).toHaveBeenCalledTimes(3);
        });

        it('replaces a pending request timer when a second FragmentInfo is loaded', () => {
            const controller = createUnderTest();
            controller.start();
            const request = lastRequest();

            controller.fragmentInfoLoaded(createLoadedEvent(request));
            controller.fragmentInfoLoaded(createLoadedEvent(request));
            vi.advanceTimersByTime(2000);

            expect(fragmentModel.executeRequest).toHaveBeenCalledTimes(2);
        });

        it('sends the second request immediately when the first FragmentInfo starts at 0', () => {
            segments.splice(0, 2, { t: 0, d: 2 * TIMESCALE });
            const controller = createUnderTest();
            controller.start();
            controller.fragmentInfoLoaded(createLoadedEvent(lastRequest()));
            segments.push({ t: 2 * TIMESCALE, d: 2 * TIMESCALE });
            vi.advanceTimersByTime(2000);

            controller.fragmentInfoLoaded(createLoadedEvent(lastRequest()));
            vi.advanceTimersByTime(0);

            // Current behaviour, not the intended one (#5283): a first fragment time of 0 is not kept as reference
            // (`!startFragmentTime`), so the reference moves to 2 s and the next request is sent immediately
            // instead of 2 s later.
            expect(fragmentModel.executeRequest).toHaveBeenCalledTimes(3);
        });

        it('does not schedule a request when the FragmentInfo has no response', () => {
            const controller = createUnderTest();
            controller.start();

            controller.fragmentInfoLoaded({ request: lastRequest(), response: null });
            vi.advanceTimersByTime(60000);

            expect(fragmentModel.executeRequest).toHaveBeenCalledOnce();
        });

        it('ignores a FragmentInfo loaded while it is not started', () => {
            const controller = createUnderTest();
            const request = { startTime: 1002, duration: 2 };

            controller.fragmentInfoLoaded(createLoadedEvent(request));
            vi.advanceTimersByTime(60000);

            expect(fragmentModel.executeRequest).not.toHaveBeenCalled();
        });
    });

    describe('reset', () => {
        it('cancels the pending request timer', () => {
            const controller = createUnderTest();
            controller.start();
            controller.fragmentInfoLoaded(createLoadedEvent(lastRequest()));

            controller.reset();

            expect(vi.getTimerCount()).toBe(0);
            vi.advanceTimersByTime(60000);
            expect(fragmentModel.executeRequest).toHaveBeenCalledOnce();
        });

        it('allows a restart with index 0 and a new time reference', () => {
            const controller = createUnderTest();
            controller.start();
            controller.fragmentInfoLoaded(createLoadedEvent(lastRequest()));
            vi.advanceTimersByTime(2000);
            vi.advanceTimersByTime(30000);

            controller.reset();
            controller.reset();
            controller.start();
            controller.fragmentInfoLoaded(createLoadedEvent(lastRequest()));
            vi.advanceTimersByTime(1999);

            expect(fragmentModel.executeRequest).toHaveBeenCalledTimes(3);
            expect(lastRequest().index).toBe(0);

            vi.advanceTimersByTime(1);

            expect(fragmentModel.executeRequest).toHaveBeenCalledTimes(4);
        });
    });
});
