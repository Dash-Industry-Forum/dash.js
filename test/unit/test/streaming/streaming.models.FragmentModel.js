import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import VoHelper from '../../helpers/VOHelper.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FragmentModel from '../../../../src/streaming/models/FragmentModel.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import Debug from '../../../../src/core/Debug.js';

describe('FragmentModel', () => {
    const { FRAGMENT_MODEL_LOADING, FRAGMENT_MODEL_EXECUTED, FRAGMENT_MODEL_CANCELED, FRAGMENT_MODEL_FAILED } =
        FragmentModel;
    const voHelper = new VoHelper();
    let context;
    let eventBus;
    let dashMetrics;
    let fragmentLoader;
    let fragmentModel;

    function createUnderTest(overrides = {}) {
        return FragmentModel(context).create({
            streamInfo: { id: 'streamId' },
            type: 'video',
            dashMetrics,
            fragmentLoader,
            eventBus,
            events: Events,
            debug: Debug(context).getInstance(),
            ...overrides
        });
    }

    function createMediaRequest(overrides = {}) {
        return {
            ...voHelper.getMediaRequest(),
            adaptationIndex: 0,
            representation: { id: 'rep-1' },
            ...overrides
        };
    }

    function createInitRequest(overrides = {}) {
        return { ...voHelper.getInitRequest(), representation: { id: 'rep-1' }, ...overrides };
    }

    function completeRequest(request, payload = { response: {} }) {
        eventBus.trigger(Events.LOADING_COMPLETED, { sender: fragmentLoader, request, ...payload });
    }

    function addExecutedRequests(requests) {
        requests.forEach((request) => {
            fragmentModel.executeRequest(request);
            completeRequest(request);
        });
    }

    function getExecuted() {
        return fragmentModel.getRequests({ state: FRAGMENT_MODEL_EXECUTED });
    }

    function getLoading() {
        return fragmentModel.getRequests({ state: FRAGMENT_MODEL_LOADING });
    }

    function createRanges(ranges) {
        return {
            length: ranges.length,
            start: (i) => ranges[i][0],
            end: (i) => ranges[i][1]
        };
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        dashMetrics = { addSchedulingInfo: vi.fn(), addRequestsQueue: vi.fn() };
        fragmentLoader = { load: vi.fn(), abort: vi.fn(), reset: vi.fn(), resetInitialSettings: vi.fn() };
    });

    afterEach(() => {
        fragmentModel?.reset();
        fragmentModel = undefined;
    });

    describe('creation', () => {
        it('resets the initial settings of the fragment loader', () => {
            fragmentModel = createUnderTest();

            expect(fragmentLoader.resetInitialSettings).toHaveBeenCalledOnce();
        });

        it('returns the stream id and type of its configuration', () => {
            fragmentModel = createUnderTest({ streamInfo: { id: 'period-2' }, type: 'audio' });

            const ids = { streamId: fragmentModel.getStreamId(), type: fragmentModel.getType() };

            expect(ids).toEqual({ streamId: 'period-2', type: 'audio' });
        });

        it('resets its settings without a fragment loader', () => {
            fragmentModel = createUnderTest({ fragmentLoader: undefined });

            expect(() => fragmentModel.resetInitialSettings()).not.toThrow();
        });
    });

    describe('getRequests', () => {
        [
            { name: 'no filter', filter: undefined },
            { name: 'loading', filter: { state: FRAGMENT_MODEL_LOADING } },
            { name: 'executed', filter: { state: FRAGMENT_MODEL_EXECUTED } },
            { name: 'canceled', filter: { state: FRAGMENT_MODEL_CANCELED } },
            { name: 'failed', filter: { state: FRAGMENT_MODEL_FAILED } }
        ].forEach(({ name, filter }) => {
            it(`returns no requests for ${name} after creation`, () => {
                fragmentModel = createUnderTest();

                const requests = fragmentModel.getRequests(filter);

                expect(requests).toEqual([]);
            });
        });

        it('returns the requests of every state when the state is an array', () => {
            fragmentModel = createUnderTest();
            const executed = createMediaRequest({ index: 0 });
            const loading = createMediaRequest({ index: 1, startTime: 4 });
            addExecutedRequests([executed]);
            fragmentModel.executeRequest(loading);

            const requests = fragmentModel.getRequests({ state: [FRAGMENT_MODEL_LOADING, FRAGMENT_MODEL_EXECUTED] });

            expect(requests).toEqual([loading, executed]);
        });

        it('returns only the requests whose properties match all other filter properties', () => {
            fragmentModel = createUnderTest();
            const first = createMediaRequest({ index: 0, bandwidth: 1000 });
            const second = createMediaRequest({ index: 1, startTime: 4, bandwidth: 2000 });
            addExecutedRequests([first, second]);

            const requests = fragmentModel.getRequests({ state: FRAGMENT_MODEL_EXECUTED, bandwidth: 2000, index: 1 });

            expect(requests).toEqual([second]);
        });

        it('compares filter properties loosely', () => {
            fragmentModel = createUnderTest();
            const request = createMediaRequest({ index: 3 });
            addExecutedRequests([request]);

            const requests = fragmentModel.getRequests({ state: FRAGMENT_MODEL_EXECUTED, index: '3' });

            expect(requests).toEqual([request]);
        });

        describe('with a time filter', () => {
            [
                { time: 2, expected: 'first' },
                { time: 3.4, expected: 'first' },
                { time: 3.6, expected: 'second' },
                { time: 4, expected: 'second' },
                { time: -0.5, expected: 'first' },
                { time: -0.6, expected: null },
                { time: 8.4, expected: 'second' },
                { time: 8.5, expected: null }
            ].forEach(({ time, expected }) => {
                it(`returns ${expected} for time ${time} with the default threshold of half a second`, () => {
                    fragmentModel = createUnderTest();
                    const requests = {
                        first: createMediaRequest({ index: 0, startTime: 0, duration: 4 }),
                        second: createMediaRequest({ index: 1, startTime: 4, duration: 4 })
                    };
                    addExecutedRequests([requests.first, requests.second]);

                    const result = fragmentModel.getRequests({ state: FRAGMENT_MODEL_EXECUTED, time });

                    expect(result).toEqual([expected ? requests[expected] : null]);
                });
            });

            it('uses the given threshold instead of the default one', () => {
                fragmentModel = createUnderTest();
                const request = createMediaRequest({ startTime: 10, duration: 4 });
                addExecutedRequests([request]);

                const result = fragmentModel.getRequests({ state: FRAGMENT_MODEL_EXECUTED, time: 8, threshold: 2 });

                expect(result).toEqual([request]);
            });

            it('returns null for a request without duration and a numeric time', () => {
                fragmentModel = createUnderTest();
                const request = createMediaRequest({ startTime: 10, duration: NaN });
                addExecutedRequests([request]);

                const result = fragmentModel.getRequests({ state: FRAGMENT_MODEL_EXECUTED, time: 9.8 });

                // An end time of NaN never matches, so a request without duration is only found through NaN times
                expect(result).toEqual([null]);
            });

            it('returns a request without start time for a time of NaN', () => {
                fragmentModel = createUnderTest();
                const initRequest = createInitRequest();
                addExecutedRequests([createMediaRequest(), initRequest]);

                const result = fragmentModel.getRequests({ state: FRAGMENT_MODEL_EXECUTED, time: NaN });

                expect(result).toEqual([initRequest]);
            });

            it('does not return a request without start time for a numeric time', () => {
                fragmentModel = createUnderTest();
                addExecutedRequests([createMediaRequest({ startTime: 0, duration: 4 }), createInitRequest()]);

                const result = fragmentModel.getRequests({ state: FRAGMENT_MODEL_EXECUTED, time: 20 });

                expect(result).toEqual([null]);
            });

            it('scales the default threshold with short durations', () => {
                fragmentModel = createUnderTest();
                const request = createMediaRequest({ startTime: 10, duration: 1.6 });
                addExecutedRequests([request]);

                const inside = fragmentModel.getRequests({ state: FRAGMENT_MODEL_EXECUTED, time: 9.85 });
                const outside = fragmentModel.getRequests({ state: FRAGMENT_MODEL_EXECUTED, time: 9.75 });

                expect(inside).toEqual([request]);
                expect(outside).toEqual([null]);
            });

            it('applies the threshold of the last request to all earlier requests', () => {
                fragmentModel = createUnderTest();
                const first = createMediaRequest({ index: 0, startTime: 0, duration: 4 });
                const last = createMediaRequest({ index: 1, startTime: 10, duration: 0.8 });
                addExecutedRequests([first, last]);

                const result = fragmentModel.getRequests({ state: FRAGMENT_MODEL_EXECUTED, time: 4.3 });

                // Current behaviour, not the intended one (#5292): the threshold of the first request checked (0.1 s
                // for the last request) is kept for all earlier requests, so time 4.3 misses the first request although
                // its own threshold of 0.5 s covers it
                expect(result).toEqual([null]);
            });
        });
    });

    describe('isFragmentLoaded', () => {
        it('returns false when the request is undefined', () => {
            fragmentModel = createUnderTest();

            const isFragmentLoaded = fragmentModel.isFragmentLoaded();

            expect(isFragmentLoaded).toBe(false);
        });

        it('returns false when the request is undefined although executed requests exist', () => {
            fragmentModel = createUnderTest();
            const initRequest = voHelper.getInitRequest();
            fragmentModel.executeRequest(initRequest);
            completeRequest(initRequest);
            expect(getExecuted()).toEqual([initRequest]);

            const isFragmentLoaded = fragmentModel.isFragmentLoaded();

            expect(isFragmentLoaded).toBe(false);
        });

        it('returns false when no request has been executed', () => {
            fragmentModel = createUnderTest();

            const isFragmentLoaded = fragmentModel.isFragmentLoaded(createMediaRequest());

            expect(isFragmentLoaded).toBe(false);
        });

        [
            { name: 'the same start time, adaptation and type', overrides: {}, expected: true },
            { name: 'another start time', overrides: { startTime: 4 }, expected: false },
            { name: 'another adaptation', overrides: { adaptationIndex: 1 }, expected: false },
            { name: 'another type', overrides: { type: 'other' }, expected: false },
            { name: 'an index of NaN', overrides: { index: NaN }, expected: false }
        ].forEach(({ name, overrides, expected }) => {
            it(`returns ${expected} for a media request with ${name} as an executed one`, () => {
                fragmentModel = createUnderTest();
                addExecutedRequests([createMediaRequest()]);
                const request = createMediaRequest({ representation: { id: 'rep-2' }, ...overrides });

                const isFragmentLoaded = fragmentModel.isFragmentLoaded(request);

                expect(isFragmentLoaded).toBe(expected);
            });
        });

        [
            { representationId: 'rep-1', expected: true },
            { representationId: 'rep-2', expected: false }
        ].forEach(({ representationId, expected }) => {
            it(`returns ${expected} for an init request of representation ${representationId}`, () => {
                fragmentModel = createUnderTest();
                addExecutedRequests([createInitRequest()]);

                const isFragmentLoaded = fragmentModel.isFragmentLoaded(
                    createInitRequest({ representation: { id: representationId } })
                );

                expect(isFragmentLoaded).toBe(expected);
            });
        });

        it('returns true for a media request of another time when a request of its representation was executed', () => {
            fragmentModel = createUnderTest();
            addExecutedRequests([createMediaRequest({ index: 0, startTime: 0 })]);
            const request = createMediaRequest({ index: 5, startTime: 20 });

            const isFragmentLoaded = fragmentModel.isFragmentLoaded(request);

            // Current behaviour, not the intended one (#5292): the init comparison (same representation id) also
            // applies to media requests, so any segment of a representation counts as loaded once one segment of it was
            // executed
            expect(isFragmentLoaded).toBe(true);
        });
    });

    describe('isFragmentLoadedOrPending', () => {
        it('returns true when the request has been executed', () => {
            fragmentModel = createUnderTest();
            addExecutedRequests([createMediaRequest()]);

            const result = fragmentModel.isFragmentLoadedOrPending(createMediaRequest());

            expect(result).toBe(true);
        });

        [
            { name: 'the same url and start time', overrides: {}, expected: true },
            { name: 'another url', overrides: { url: 'https://other.example.com/0.m4s' }, expected: false },
            { name: 'another start time', overrides: { startTime: 4 }, expected: false }
        ].forEach(({ name, overrides, expected }) => {
            it(`returns ${expected} when a loading request has ${name}`, () => {
                fragmentModel = createUnderTest();
                fragmentModel.executeRequest(createMediaRequest());
                const request = createMediaRequest({ representation: { id: 'rep-2' }, index: NaN, ...overrides });

                const result = fragmentModel.isFragmentLoadedOrPending(request);

                expect(result).toBe(expected);
            });
        });
    });

    describe('removeExecutedRequestsBeforeTime', () => {
        it('keeps requests that start at or after the time minus the threshold and those without start time', () => {
            fragmentModel = createUnderTest();
            const initRequest = createInitRequest();
            const early = createMediaRequest({ index: 0, startTime: 0, duration: 4 });
            const withinThreshold = createMediaRequest({ index: 1, startTime: 3.5, duration: 4 });
            const late = createMediaRequest({ index: 2, startTime: 8, duration: 4 });
            addExecutedRequests([initRequest, early, withinThreshold, late]);

            fragmentModel.removeExecutedRequestsBeforeTime(4);

            expect(getExecuted()).toEqual([initRequest, withinThreshold, late]);
        });

        it('removes all requests with a start time when the time is undefined', () => {
            fragmentModel = createUnderTest();
            const initRequest = createInitRequest();
            addExecutedRequests([initRequest, createMediaRequest()]);

            fragmentModel.removeExecutedRequestsBeforeTime();

            expect(getExecuted()).toEqual([initRequest]);
        });
    });

    describe('removeExecutedRequestsAfterTime', () => {
        it('keeps requests that start before the time and those without start time', () => {
            fragmentModel = createUnderTest();
            const initRequest = createInitRequest();
            const early = createMediaRequest({ index: 0, startTime: 0 });
            const atTime = createMediaRequest({ index: 1, startTime: 4 });
            addExecutedRequests([initRequest, early, atTime]);

            fragmentModel.removeExecutedRequestsAfterTime(4);

            expect(getExecuted()).toEqual([initRequest, early]);
        });

        it('removes all requests with a start time when the time is undefined', () => {
            fragmentModel = createUnderTest();
            const initRequest = createInitRequest();
            addExecutedRequests([initRequest, createMediaRequest()]);

            fragmentModel.removeExecutedRequestsAfterTime();

            expect(getExecuted()).toEqual([initRequest]);
        });
    });

    describe('syncExecutedRequestsWithBufferedRange', () => {
        let initRequest;
        let segments;

        beforeEach(() => {
            fragmentModel = createUnderTest();
            initRequest = createInitRequest();
            segments = [0, 4, 8, 12].map((startTime, index) => createMediaRequest({ index, startTime, duration: 4 }));
            addExecutedRequests([initRequest, ...segments]);
        });

        [
            { name: 'no buffered ranges', ranges: null },
            { name: 'empty buffered ranges', ranges: createRanges([]) }
        ].forEach(({ name, ranges }) => {
            it(`keeps only requests without start time for ${name}`, () => {
                fragmentModel.syncExecutedRequestsWithBufferedRange(ranges);

                expect(getExecuted()).toEqual([initRequest]);
            });
        });

        it('removes the requests that lie in a gap between buffered ranges', () => {
            fragmentModel.syncExecutedRequestsWithBufferedRange(createRanges([[0, 4], [8, 16]]));

            expect(getExecuted()).toEqual([initRequest, segments[0], segments[2], segments[3]]);
        });

        it('removes the requests in front of the first buffered range', () => {
            fragmentModel.syncExecutedRequestsWithBufferedRange(createRanges([[8, 16]]));

            expect(getExecuted()).toEqual([initRequest, segments[2], segments[3]]);
        });

        it('ignores gaps of half a second or less, also when a request lies in them', () => {
            const inGap = createMediaRequest({ index: 9, startTime: 4.1, duration: 0.3 });
            addExecutedRequests([inGap]);

            fragmentModel.syncExecutedRequestsWithBufferedRange(createRanges([[0, 4], [4.5, 16]]));

            expect(getExecuted()).toEqual([initRequest, ...segments, inGap]);
        });

        it('removes the requests after the last buffered range up to the stream duration', () => {
            fragmentModel.syncExecutedRequestsWithBufferedRange(createRanges([[0, 8]]), 16);

            expect(getExecuted()).toEqual([initRequest, segments[0], segments[1]]);
        });

        it('keeps the requests after the last buffered range when the stream duration is unknown', () => {
            fragmentModel.syncExecutedRequestsWithBufferedRange(createRanges([[0, 8]]), 0);

            expect(getExecuted()).toEqual([initRequest, ...segments]);
        });

        it('keeps requests without duration in a gap', () => {
            const noDuration = createMediaRequest({ index: 9, startTime: 5, duration: NaN });
            addExecutedRequests([noDuration]);

            fragmentModel.syncExecutedRequestsWithBufferedRange(createRanges([[0, 4], [8, 16]]));

            expect(getExecuted()).toContain(noDuration);
        });
    });

    describe('executeRequest', () => {
        it('triggers FRAGMENT_LOADING_STARTED for a download request', () => {
            fragmentModel = createUnderTest();
            const onStarted = vi.fn();
            eventBus.on(Events.FRAGMENT_LOADING_STARTED, onStarted);

            fragmentModel.executeRequest(voHelper.getInitRequest());
            fragmentModel.executeRequest(voHelper.getMediaRequest());

            expect(onStarted).toHaveBeenCalled();
        });

        it('adds the download requests to the loading requests', () => {
            fragmentModel = createUnderTest();

            fragmentModel.executeRequest(voHelper.getInitRequest());
            fragmentModel.executeRequest(voHelper.getMediaRequest());

            expect(fragmentModel.getRequests({ state: FragmentModel.FRAGMENT_MODEL_LOADING }).length).toBe(2);
        });

        it('triggers FRAGMENT_LOADING_STARTED with the request, stream id and media type', () => {
            fragmentModel = createUnderTest();
            const onStarted = vi.fn();
            eventBus.on(Events.FRAGMENT_LOADING_STARTED, onStarted);
            const request = createMediaRequest();

            fragmentModel.executeRequest(request);

            expect(onStarted).toHaveBeenCalledOnce();
            expect(onStarted).toHaveBeenCalledWith(
                expect.objectContaining({ request, streamId: 'streamId', mediaType: 'video' })
            );
        });

        it('records the scheduling info and passes the request to the loader', () => {
            fragmentModel = createUnderTest();
            const request = createMediaRequest();

            fragmentModel.executeRequest(request);

            expect(dashMetrics.addSchedulingInfo).toHaveBeenCalledWith(request, FRAGMENT_MODEL_LOADING);
            expect(dashMetrics.addRequestsQueue).toHaveBeenCalledWith('video', [request], []);
            expect(fragmentLoader.load).toHaveBeenCalledWith(request);
        });

        it('ignores a request whose action is not download', () => {
            fragmentModel = createUnderTest();
            const onStarted = vi.fn();
            eventBus.on(Events.FRAGMENT_LOADING_STARTED, onStarted);

            fragmentModel.executeRequest(voHelper.getCompleteRequest(HTTPRequest.MEDIA_SEGMENT_TYPE));

            expect(fragmentLoader.load).not.toHaveBeenCalled();
            expect(onStarted).not.toHaveBeenCalled();
            expect(getLoading()).toEqual([]);
        });
    });

    describe('abortRequests', () => {
        it('removes all loading requests', () => {
            fragmentModel = createUnderTest();
            fragmentModel.executeRequest(voHelper.getInitRequest());
            fragmentModel.executeRequest(voHelper.getMediaRequest());

            fragmentModel.abortRequests();

            expect(fragmentModel.getRequests({ state: FragmentModel.FRAGMENT_MODEL_LOADING })).toEqual([]);
        });

        it('aborts the fragment loader', () => {
            fragmentModel = createUnderTest();

            fragmentModel.abortRequests();

            expect(fragmentLoader.abort).toHaveBeenCalledOnce();
        });
    });

    describe('on LOADING_COMPLETED', () => {
        it('moves a successful request from loading to executed', () => {
            fragmentModel = createUnderTest();
            const request = createMediaRequest();
            fragmentModel.executeRequest(request);

            completeRequest(request);

            expect(getLoading()).toEqual([]);
            expect(getExecuted()).toEqual([request]);
            expect(dashMetrics.addSchedulingInfo).toHaveBeenLastCalledWith(request, FRAGMENT_MODEL_EXECUTED);
        });

        [
            { name: 'an error', payload: { response: {}, error: new Error('failed') }, state: FRAGMENT_MODEL_FAILED },
            { name: 'no response', payload: {}, state: FRAGMENT_MODEL_EXECUTED }
        ].forEach(({ name, payload, state }) => {
            it(`removes a request with ${name} from loading without adding it to executed`, () => {
                fragmentModel = createUnderTest();
                const request = createMediaRequest();
                fragmentModel.executeRequest(request);

                completeRequest(request, payload);

                expect(getLoading()).toEqual([]);
                expect(getExecuted()).toEqual([]);
                expect(dashMetrics.addSchedulingInfo).toHaveBeenLastCalledWith(request, state);
            });
        });

        it('triggers FRAGMENT_LOADING_COMPLETED with the request, response, error and itself as sender', () => {
            fragmentModel = createUnderTest();
            const onCompleted = vi.fn();
            eventBus.on(Events.FRAGMENT_LOADING_COMPLETED, onCompleted);
            const request = createMediaRequest();
            const response = new ArrayBuffer(1);
            const error = new Error('failed');
            fragmentModel.executeRequest(request);

            completeRequest(request, { response, error });

            expect(onCompleted).toHaveBeenCalledOnce();
            expect(onCompleted).toHaveBeenCalledWith(expect.objectContaining({
                request, response, error, sender: fragmentModel, streamId: 'streamId', mediaType: 'video'
            }));
        });

        it('ignores events of another sender', () => {
            fragmentModel = createUnderTest();
            const onCompleted = vi.fn();
            eventBus.on(Events.FRAGMENT_LOADING_COMPLETED, onCompleted);
            const request = createMediaRequest();
            fragmentModel.executeRequest(request);

            eventBus.trigger(Events.LOADING_COMPLETED, { sender: {}, request, response: {} });

            expect(getLoading()).toEqual([request]);
            expect(onCompleted).not.toHaveBeenCalled();
        });

        it('removes the last loading request when the completed request is not loading', () => {
            fragmentModel = createUnderTest();
            const loading = createMediaRequest();
            fragmentModel.executeRequest(loading);

            completeRequest(createMediaRequest({ index: 7, startTime: 28 }));

            // Current behaviour, not the intended one (#5292): indexOf returns -1 for an unknown request and
            // splice(-1, 1) drops the last loading request, which is still being loaded
            expect(getLoading()).toEqual([]);
        });
    });

    describe('on LOADING_DATA_PROGRESS', () => {
        it('triggers FRAGMENT_LOADING_PROGRESS with the data of the loader event', () => {
            fragmentModel = createUnderTest();
            const onProgress = vi.fn();
            eventBus.on(Events.FRAGMENT_LOADING_PROGRESS, onProgress);
            const request = createMediaRequest();
            const response = new ArrayBuffer(1);

            eventBus.trigger(Events.LOADING_DATA_PROGRESS, { sender: fragmentLoader, request, response });

            expect(onProgress).toHaveBeenCalledOnce();
            expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({
                request, response, error: undefined, sender: fragmentModel, streamId: 'streamId', mediaType: 'video'
            }));
        });

        it('ignores events of another sender', () => {
            fragmentModel = createUnderTest();
            const onProgress = vi.fn();
            eventBus.on(Events.FRAGMENT_LOADING_PROGRESS, onProgress);

            eventBus.trigger(Events.LOADING_DATA_PROGRESS, { sender: {}, request: createMediaRequest() });

            expect(onProgress).not.toHaveBeenCalled();
        });
    });

    describe('on LOADING_ABANDONED', () => {
        it('triggers FRAGMENT_LOADING_ABANDONED with the request', () => {
            fragmentModel = createUnderTest();
            const onAbandoned = vi.fn();
            eventBus.on(Events.FRAGMENT_LOADING_ABANDONED, onAbandoned);
            const request = createMediaRequest();

            eventBus.trigger(Events.LOADING_ABANDONED, { sender: fragmentLoader, request });

            expect(onAbandoned).toHaveBeenCalledOnce();
            expect(onAbandoned).toHaveBeenCalledWith(
                expect.objectContaining({ request, streamId: 'streamId', mediaType: 'video' })
            );
        });

        it('ignores events of another sender', () => {
            fragmentModel = createUnderTest();
            const onAbandoned = vi.fn();
            eventBus.on(Events.FRAGMENT_LOADING_ABANDONED, onAbandoned);

            eventBus.trigger(Events.LOADING_ABANDONED, { sender: {}, request: createMediaRequest() });

            expect(onAbandoned).not.toHaveBeenCalled();
        });
    });

    describe('reset', () => {
        it('clears all requests and resets the fragment loader', () => {
            fragmentModel = createUnderTest();
            addExecutedRequests([createMediaRequest()]);
            fragmentModel.executeRequest(createMediaRequest({ index: 1, startTime: 4 }));
            fragmentLoader.resetInitialSettings.mockClear();

            fragmentModel.reset();

            expect(getLoading()).toEqual([]);
            expect(getExecuted()).toEqual([]);
            expect(fragmentLoader.reset).toHaveBeenCalledOnce();
            expect(fragmentLoader.resetInitialSettings).toHaveBeenCalledOnce();
        });

        it('stops listening to the loader events', () => {
            fragmentModel = createUnderTest();
            const listeners = {
                [Events.FRAGMENT_LOADING_COMPLETED]: vi.fn(),
                [Events.FRAGMENT_LOADING_PROGRESS]: vi.fn(),
                [Events.FRAGMENT_LOADING_ABANDONED]: vi.fn()
            };
            Object.entries(listeners).forEach(([event, listener]) => eventBus.on(event, listener));
            fragmentModel.reset();

            [Events.LOADING_COMPLETED, Events.LOADING_DATA_PROGRESS, Events.LOADING_ABANDONED].forEach((event) => {
                eventBus.trigger(event, { sender: fragmentLoader, request: createMediaRequest(), response: {} });
            });

            Object.values(listeners).forEach((listener) => expect(listener).not.toHaveBeenCalled());
        });

        it('works without a fragment loader', () => {
            fragmentModel = createUnderTest({ fragmentLoader: undefined });

            expect(() => fragmentModel.reset()).not.toThrow();
        });
    });

    describe('resetInitialSettings', () => {
        it('clears all requests', () => {
            fragmentModel = createUnderTest();
            addExecutedRequests([createMediaRequest()]);
            fragmentModel.executeRequest(createMediaRequest({ index: 1, startTime: 4 }));

            fragmentModel.resetInitialSettings();

            expect(getLoading()).toEqual([]);
            expect(getExecuted()).toEqual([]);
        });
    });
});
