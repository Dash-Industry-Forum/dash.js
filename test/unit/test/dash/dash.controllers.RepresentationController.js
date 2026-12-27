import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import RepresentationController from '../../../../src/dash/controllers/RepresentationController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import Events from '../../../../src/core/events/Events.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import ObjectsHelper from '../../helpers/ObjectsHelper.js';
import VoHelper from '../../helpers/VOHelper.js';

describe('RepresentationController', () => {
    const STREAM_INFO = { id: 'DUMMY_STREAM-01', manifestInfo: { isDynamic: true } };
    const SIDX_FAILURE = { error: 'sidx request failed' };

    let context;
    let eventBus;
    let voHelper;
    let abrController;
    let dashMetrics;
    let playbackController;
    let segmentsController;
    let representationController;
    // Ids of the Representations whose segment list was loaded by loadSegmentData()
    let segmentDataLoadedFor;

    // Mirrors SegmentsController.updateSegmentData: the list is fetched once per Representation
    // and populated the way _onSegmentDataUpdated does for a real response.
    function loadSegmentData(representation, hasSegments) {
        if (!hasSegments && !representation.segments) {
            segmentDataLoadedFor.push(representation.id);
            representation.segments = [{ index: 0 }];
        }
        return Promise.resolve();
    }

    // Holds each segment list request until the test releases it
    function holdSegmentData() {
        const pending = [];
        segmentsController.updateSegmentData.mockImplementation((representation, hasSegments) => {
            if (hasSegments) {
                return Promise.resolve();
            }
            segmentDataLoadedFor.push(representation.id);
            return new Promise((resolve) => {
                pending.push(() => {
                    representation.segments = [{ index: 0 }];
                    resolve();
                });
            });
        });
        return () => pending.forEach((release) => release());
    }

    function failSegmentData() {
        segmentsController.updateSegmentData.mockImplementation(() => Promise.resolve(SIDX_FAILURE));
    }

    function exclusions() {
        return abrController.excludeRepresentation.mock.calls.map(([rep, duration]) => ({ id: rep.id, duration }));
    }

    function createUnderTest(overrides = {}) {
        return RepresentationController(context).create({
            streamInfo: STREAM_INFO,
            abrController,
            segmentsController,
            timelineConverter: new ObjectsHelper().getDummyTimelineConverter(),
            playbackController,
            dashMetrics,
            type: 'video',
            events: Events,
            eventBus,
            dashConstants: DashConstants,
            ...overrides
        });
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        voHelper = new VoHelper();
        segmentDataLoadedFor = [];
        abrController = { setPlaybackQuality: vi.fn(), excludeRepresentation: vi.fn() };
        dashMetrics = {
            addRepresentationSwitch: vi.fn(),
            getCurrentDVRInfo: vi.fn(),
            updateManifestUpdateInfo: vi.fn(),
            getCurrentManifestUpdate: vi.fn(),
            addManifestUpdateRepresentationInfo: vi.fn()
        };
        playbackController = { getTime: vi.fn(() => 0) };
        segmentsController = {
            updateInitData: vi.fn(() => Promise.resolve()),
            updateSegmentData: vi.fn(loadSegmentData),
            getMediaFinishedInformation: vi.fn()
        };
    });

    afterEach(() => {
        representationController.reset();
        vi.useRealTimers();
    });

    describe('with SegmentTemplate Representations', () => {
        let representations;

        beforeEach(async () => {
            representations = [0, 1, 2].map((index) => voHelper.createRepresentation('video', index));
            // Representation 3 is an enhancement representation that has a dependent representation 1.
            const enhancement = voHelper.createRepresentation('enhancement', 3);
            enhancement.dependentRepresentation = representations[1];
            representations.push(enhancement);
            representationController = createUnderTest();

            await representationController.updateData(representations, true, representations[0].id);
        });

        it('returns the selected Representation as the current one', () => {
            const current = representationController.getCurrentRepresentation();

            expect(current).toBe(representations[0]);
        });

        it('returns null from getRepresentationById when the id is undefined', () => {
            expect(representationController.getRepresentationById()).toBeNull();
        });

        it('updates the current Representation when preparing a quality change', () => {
            representationController.prepareQualityChange(representations[1]);

            expect(representationController.getCurrentRepresentation()).toBe(representations[1]);
        });

        it('updates the period duration of the current Representation on MANIFEST_VALIDITY_CHANGED', () => {
            const period = representationController.getCurrentRepresentation().adaptation.period;
            expect(period.duration).toBe(100);

            eventBus.trigger(Events.MANIFEST_VALIDITY_CHANGED, { sender: {}, newDuration: 150 });

            expect(period.duration).toBe(150);
        });

        it('returns the dependent Representation after a quality change to an enhancement Representation', () => {
            representationController.prepareQualityChange(representations[3]);

            expect(representationController.getCurrentRepresentation()).toBe(representations[1]);
            expect(representationController.getCurrentCompositeRepresentation()).toBe(representations[3]);
        });

        it('has no current Representation after reset', () => {
            expect(representationController.getCurrentRepresentation()).not.toBeNull();

            representationController.reset();

            expect(representationController.getCurrentRepresentation()).toBeNull();
        });
    });

    describe('SegmentBase segment lists are loaded lazily', () => {
        let segmentBaseRepresentations;

        beforeEach(() => {
            segmentBaseRepresentations = [0, 1, 2]
                .map((index) => voHelper.createSegmentBaseRepresentation('video', index));
            representationController = createUnderTest();
        });

        it('only loads the segment list of the selected Representation at startup', async () => {
            const [repA] = segmentBaseRepresentations;

            await representationController.updateData(segmentBaseRepresentations, true, repA.id);

            expect(segmentDataLoadedFor).toEqual([repA.id]);
        });

        it('does not load a segment list for non-fragmented text', async () => {
            const textRepresentationController = createUnderTest({ type: 'text' });
            // A single WebVTT file only referenced by a BaseURL
            const textRepresentation = voHelper.createRepresentation('text', 0);
            textRepresentation.segmentInfoType = DashConstants.BASE_URL;

            await textRepresentationController.updateData([textRepresentation], false, textRepresentation.id);
            const load = textRepresentationController.loadSegmentList(textRepresentation);
            textRepresentationController.reset();

            expect(load).toBeNull();
            expect(segmentsController.updateSegmentData).not.toHaveBeenCalled();
        });

        it('also loads the segment list of the dependent Representation of the selected one at startup', async () => {
            const [base, , enhancement] = segmentBaseRepresentations;
            enhancement.dependentRepresentation = base;

            await representationController.updateData(segmentBaseRepresentations, true, enhancement.id);

            expect(segmentDataLoadedFor).toHaveLength(2);
            expect(segmentDataLoadedFor).toEqual(expect.arrayContaining([base.id, enhancement.id]));
        });

        it('loads the segment list of each Representation only once across repeated quality switches', async () => {
            const [repA, repB] = segmentBaseRepresentations;
            const switchTo = async (rep) => {
                await representationController.loadSegmentList(rep);
                representationController.prepareQualityChange(rep);
            };
            await representationController.updateData(segmentBaseRepresentations, true, repA.id);

            await switchTo(repB);
            await switchTo(repA);
            await switchTo(repB);

            // A is loaded at startup, B on the first switch to it. Switching back must
            // reuse both lists rather than fetching and rebuilding them again.
            expect(segmentDataLoadedFor).toEqual([repA.id, repB.id]);
            expect(representationController.getCurrentRepresentation()).toBe(repB);
        });

        it('starts loading the segment lists of the new Representation and its dependent one on a quality change',
            async () => {
                const [repA, repB, enhancement] = segmentBaseRepresentations;
                enhancement.dependentRepresentation = repB;
                await representationController.updateData(segmentBaseRepresentations, true, repA.id);

                representationController.prepareQualityChange(enhancement);

                expect(segmentDataLoadedFor).toHaveLength(3);
                expect(segmentDataLoadedFor).toEqual(expect.arrayContaining([repA.id, enhancement.id, repB.id]));
            });

        it('shares the segment list load of the selected Representation started by updateData()', async () => {
            const [repA] = segmentBaseRepresentations;
            const release = holdSegmentData();

            const update = representationController.updateData(segmentBaseRepresentations, true, repA.id);
            const load = representationController.loadSegmentList(repA);
            release();
            await Promise.all([update, load]);

            expect(load).not.toBeNull();
            expect(segmentDataLoadedFor).toEqual([repA.id]);
        });

        it('keeps the current Representation while the segment list of another one loads', async () => {
            const [repA, repB] = segmentBaseRepresentations;
            await representationController.updateData(segmentBaseRepresentations, true, repA.id);

            const load = representationController.loadSegmentList(repB);

            expect(representationController.getCurrentRepresentation()).toBe(repA);
            expect(await load).toBe(repB);
            expect(repB.segments).toEqual([{ index: 0 }]);
        });

        it('loads a failing segment list only once and excludes the Representation from ABR', async () => {
            const [repA, repB] = segmentBaseRepresentations;
            await representationController.updateData(segmentBaseRepresentations, true, repA.id);
            // The sidx request failed, nothing is stored on the Representation
            failSegmentData();

            await representationController.loadSegmentList(repB);
            // A second request for the same Representation reuses the failed load
            const secondLoad = representationController.loadSegmentList(repB);

            expect(secondLoad).toBeNull();
            expect(segmentsController.updateSegmentData).toHaveBeenCalledTimes(2);
            expect(exclusions().map(({ id }) => id)).toEqual([repB.id]);
        });

        it('does not exclude a Representation whose failing load outlived a reset', async () => {
            const [repA, repB] = segmentBaseRepresentations;
            await representationController.updateData(segmentBaseRepresentations, true, repA.id);
            failSegmentData();

            const load = representationController.loadSegmentList(repB);
            representationController.reset();
            await load;

            expect(abrController.excludeRepresentation).not.toHaveBeenCalled();
        });

        it('retries a failed segment list load once the retry delay passed', async () => {
            const [repA, repB] = segmentBaseRepresentations;
            Settings(context).getInstance().update({ streaming: { scheduling: { segmentListRetryDelay: 5000 } } });
            await representationController.updateData(segmentBaseRepresentations, true, repA.id);
            vi.useFakeTimers({ toFake: ['Date'] });
            failSegmentData();

            await representationController.loadSegmentList(repB);

            expect(exclusions()).toEqual([{ id: repB.id, duration: 5000 }]);
            // Within the retry delay the failed load is neither waited for nor retried
            expect(representationController.loadSegmentList(repB)).toBeNull();
            expect(representationController.isSegmentListMissing(repB)).toBe(true);

            vi.advanceTimersByTime(4999);

            expect(representationController.loadSegmentList(repB)).toBeNull();

            vi.advanceTimersByTime(1);
            segmentsController.updateSegmentData.mockImplementation(loadSegmentData);
            const retry = representationController.loadSegmentList(repB);

            expect(retry).not.toBeNull();
            await retry;
            expect(segmentDataLoadedFor).toEqual([repA.id, repB.id]);
            expect(representationController.isSegmentListMissing(repB)).toBe(false);
        });

        it('doubles the retry delay with every failed segment list load in a row up to eight times the setting',
            async () => {
                const [repA, repB] = segmentBaseRepresentations;
                Settings(context).getInstance().update({ streaming: { scheduling: { segmentListRetryDelay: 1000 } } });
                await representationController.updateData(segmentBaseRepresentations, true, repA.id);
                vi.useFakeTimers({ toFake: ['Date'] });
                failSegmentData();

                // Fails, then checks the load is not retried before the expected delay passed
                for (const expectedDelay of [1000, 2000, 4000, 8000, 8000]) {
                    await representationController.loadSegmentList(repB);

                    expect(exclusions().at(-1).duration).toBe(expectedDelay);

                    vi.advanceTimersByTime(expectedDelay - 1);

                    expect(representationController.loadSegmentList(repB)).toBeNull();

                    vi.advanceTimersByTime(1);
                }

                expect(exclusions().map(({ duration }) => duration)).toEqual([1000, 2000, 4000, 8000, 8000]);
            });

        it('excludes the selected Representation if its segment list fails to load at startup', async () => {
            const [repA] = segmentBaseRepresentations;
            failSegmentData();

            const update = representationController.updateData(segmentBaseRepresentations, true, repA.id);
            const load = representationController.loadSegmentList(repA);
            await Promise.all([update, load]);

            expect(exclusions().map(({ id }) => id)).toEqual([repA.id]);
        });

        it('shares one segment list request between concurrent loads of the same Representation', async () => {
            const [repA, repB] = segmentBaseRepresentations;
            await representationController.updateData(segmentBaseRepresentations, true, repA.id);
            // Hold the request so the second call arrives while the first one is in flight.
            const release = holdSegmentData();

            const first = representationController.loadSegmentList(repB);
            const second = representationController.loadSegmentList(repB);
            release();
            await first;

            expect(second).toBe(first);
            expect(segmentDataLoadedFor).toEqual([repA.id, repB.id]);
            expect(representationController.loadSegmentList(repB)).toBeNull();
        });
    });
});
