import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import VoHelper from '../../helpers/VOHelper.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import FragmentModel from '../../../../src/streaming/models/FragmentModel.js';
import Debug from '../../../../src/core/Debug.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';

describe('FragmentModel', () => {
    const voHelper = new VoHelper();
    let context;
    let eventBus;
    let fragmentLoader;
    let fragmentModel;

    function createUnderTest(overrides = {}) {
        return FragmentModel(context).create({
            streamInfo: { id: 'streamId' },
            type: 'video',
            dashMetrics: new DashMetricsMock(),
            fragmentLoader,
            eventBus,
            events: Events,
            debug: Debug(context).getInstance(),
            ...overrides
        });
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        fragmentLoader = { load: vi.fn(), abort: vi.fn(), reset: vi.fn(), resetInitialSettings: vi.fn() };
    });

    afterEach(() => {
        fragmentModel.reset();
    });

    describe('getRequests', () => {
        [
            { name: 'no filter', filter: undefined },
            { name: 'loading', filter: { state: FragmentModel.FRAGMENT_MODEL_LOADING } },
            { name: 'executed', filter: { state: FragmentModel.FRAGMENT_MODEL_EXECUTED } },
            { name: 'canceled', filter: { state: FragmentModel.FRAGMENT_MODEL_CANCELED } },
            { name: 'failed', filter: { state: FragmentModel.FRAGMENT_MODEL_FAILED } }
        ].forEach(({ name, filter }) => {
            it(`returns no requests for ${name} after creation`, () => {
                fragmentModel = createUnderTest();

                const requests = fragmentModel.getRequests(filter);

                expect(requests).toEqual([]);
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
            eventBus.trigger(Events.LOADING_COMPLETED, { sender: fragmentLoader, request: initRequest, response: {} });
            expect(fragmentModel.getRequests({ state: FragmentModel.FRAGMENT_MODEL_EXECUTED })).toEqual([initRequest]);

            const isFragmentLoaded = fragmentModel.isFragmentLoaded();

            expect(isFragmentLoaded).toBe(false);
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
    });

    describe('abortRequests', () => {
        it('removes all loading requests', () => {
            fragmentModel = createUnderTest();
            fragmentModel.executeRequest(voHelper.getInitRequest());
            fragmentModel.executeRequest(voHelper.getMediaRequest());

            fragmentModel.abortRequests();

            expect(fragmentModel.getRequests({ state: FragmentModel.FRAGMENT_MODEL_LOADING })).toEqual([]);
        });
    });
});
