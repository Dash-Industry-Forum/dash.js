import DashHandler from '../../../../src/dash/DashHandler.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import SegmentsController from '../../../../src/dash/controllers/SegmentsController.js';
import TimelineConverter from '../../../../src/dash/utils/TimelineConverter.js';
import Debug from '../../../../src/core/Debug.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import URLUtils from '../../../../src/streaming/utils/URLUtils.js';

import {expect} from 'chai';

describe('DashHandler repeatSegmentRequest', () => {
    const MEDIA_INFO = {};
    const HIGH = 0;
    const LOW = 1;
    const SEGMENT_DURATION = 2;
    let context;

    function createUnderTest() {
        const timelineConverter = TimelineConverter(context).getInstance();
        const segmentsController = SegmentsController(context).create({
            dashConstants: DashConstants,
            timelineConverter,
            type: Constants.VIDEO
        });
        segmentsController.initialize(true);
        const dashHandler = DashHandler(context).create({
            baseURLController: { resolve: () => ({ url: 'https://cdn.example.com/' }) },
            debug: Debug(context).getInstance(),
            eventBus: EventBus(context).getInstance(),
            events: Events,
            segmentsController,
            streamInfo: { id: 'stream-1' },
            timelineConverter,
            type: Constants.VIDEO,
            urlUtils: URLUtils(context).getInstance()
        });
        dashHandler.initialize(true);
        return dashHandler;
    }

    // Two AdaptationSets with one Representation each, as in a stream that uses AdaptationSet switching.
    function createRepresentations(addressing, segmentInfoType = DashConstants.SEGMENT_TIMELINE) {
        const manifest = {
            Period: [{
                AdaptationSet: ['high', 'low'].map((name) => ({ Representation: [addressing(name)] }))
            }]
        };
        const mpd = { availabilityStartTime: new Date(0), manifest };
        const period = { index: 0, start: 0, duration: Infinity, mpd };
        return [HIGH, LOW].map((adaptationIndex) => ({
            adaptation: { index: adaptationIndex, period },
            // All segments are available regardless of the wall clock
            availabilityTimeOffset: 'INF',
            id: `representation-${adaptationIndex}`,
            index: 0,
            presentationTimeOffset: 0,
            segmentDuration: SEGMENT_DURATION,
            segmentInfoType,
            startNumber: 1,
            timescale: 1
        }));
    }

    function createTimelineRepresentations(S, media = '$Time$.m4s') {
        return createRepresentations((name) => ({ SegmentTemplate: { media: `${name}-${media}`, SegmentTimeline: { S } } }));
    }

    // SegmentBase takes its segments from the sidx box instead of the manifest
    function createSegmentBaseRepresentations() {
        const representations = createRepresentations(() => ({}), DashConstants.SEGMENT_BASE);
        representations.forEach((representation) => {
            representation.segments = [0, 1, 2, 3, 4].map((index) => ({
                duration: SEGMENT_DURATION,
                index,
                media: 'video.mp4',
                mediaRange: `${index * 100}-${index * 100 + 99}`,
                presentationStartTime: index * SEGMENT_DURATION,
                representation
            }));
        });
        return representations;
    }

    beforeEach(() => {
        context = {};
    });

    it('requests the same SegmentTimeline segment again after a switch to another AdaptationSet', () => {
        const representations = createTimelineRepresentations([{ t: 10, d: 2, r: 4 }]);
        const dashHandler = createUnderTest();
        const abandoned = dashHandler.getSegmentRequestForTime(MEDIA_INFO, representations[HIGH], 14);

        const repeated = dashHandler.repeatSegmentRequest(MEDIA_INFO, representations[LOW]);

        expect(abandoned.url).to.equal('https://cdn.example.com/high-14.m4s');
        expect(repeated.url).to.equal('https://cdn.example.com/low-14.m4s');
    });

    it('requests the last segment of a SegmentTimeline again at the live edge', () => {
        const representations = createTimelineRepresentations([{ t: 10, d: 2, r: 4 }]);
        const dashHandler = createUnderTest();
        dashHandler.getSegmentRequestForTime(MEDIA_INFO, representations[HIGH], 18);

        const repeated = dashHandler.repeatSegmentRequest(MEDIA_INFO, representations[LOW]);

        expect(repeated.startTime).to.equal(18);
    });

    it('requests the same partial segment of a SegmentTimeline again', () => {
        const representations = createTimelineRepresentations([{ t: 10, d: 2, r: 4, k: 4 }], '$Time$-$SubNumber$.m4s');
        const dashHandler = createUnderTest();
        dashHandler.getSegmentRequestForTime(MEDIA_INFO, representations[HIGH], 14.6);

        const repeated = dashHandler.repeatSegmentRequest(MEDIA_INFO, representations[LOW]);

        expect(repeated.url).to.equal('https://cdn.example.com/low-14-1.m4s');
    });

    // The target Representation can divide the same interval into shorter segments. Starting later than the abandoned
    // segment would leave a gap.
    [
        {
            title: 'partial segments',
            highTimeline: [{ t: 10, d: 2, r: 4, k: 2 }],
            lowTimeline: [{ t: 10, d: 2, r: 4, k: 4 }],
            media: '$Time$-$SubNumber$.m4s',
            expectedUrl: 'https://cdn.example.com/low-14-0.m4s'
        },
        {
            title: 'full segments',
            highTimeline: [{ t: 10, d: 2, r: 4 }],
            lowTimeline: [{ t: 10, d: 1, r: 9 }],
            media: '$Time$.m4s',
            expectedUrl: 'https://cdn.example.com/low-14.m4s'
        }
    ].forEach(({ title, highTimeline, lowTimeline, media, expectedUrl }) => {
        it(`starts at the abandoned segment when the target SegmentTimeline has shorter ${title}`, () => {
            const [high] = createTimelineRepresentations(highTimeline, media);
            const [, low] = createTimelineRepresentations(lowTimeline, media);
            const dashHandler = createUnderTest();
            const abandoned = dashHandler.getSegmentRequestForTime(MEDIA_INFO, high, 14);

            const repeated = dashHandler.repeatSegmentRequest(MEDIA_INFO, low);

            expect(repeated.startTime).to.equal(abandoned.startTime);
            expect(repeated.url).to.equal(expectedUrl);
        });

        it(`finds the start of the segment by its repeat time when the target has shorter ${title}`, () => {
            const [high] = createTimelineRepresentations(highTimeline, media);
            const [, low] = createTimelineRepresentations(lowTimeline, media);
            const dashHandler = createUnderTest();
            const abandoned = dashHandler.getSegmentRequestForTime(MEDIA_INFO, high, 14);

            const time = dashHandler.getTimeToRepeatRequest(abandoned);

            expect(dashHandler.getSegmentRequestForTime(MEDIA_INFO, low, time).url).to.equal(expectedUrl);
        });
    });

    it('requests every segment of a live SegmentTimeline with epoch based times again', () => {
        const numberOfSegments = 100;
        const representations = createTimelineRepresentations([{ t: 1078389096605, d: 1200, r: numberOfSegments - 1 }]);
        representations.forEach((representation) => {
            representation.timescale = 600;
        });
        const dashHandler = createUnderTest();
        const requests = [];
        let request = dashHandler.getSegmentRequestForTime(MEDIA_INFO, representations[HIGH], 1078389096605 / 600 + 1);

        while (request) {
            const repeated = dashHandler.repeatSegmentRequest(MEDIA_INFO, representations[LOW]);
            requests.push({ index: request.index, repeatedIndex: repeated && repeated.index });
            request = dashHandler.getNextSegmentRequest(MEDIA_INFO, representations[HIGH]);
        }

        expect(requests).to.have.lengthOf(numberOfSegments);
        expect(requests.filter(({ index, repeatedIndex }) => index !== repeatedIndex)).to.deep.equal([]);
    });

    it('requests the following segment when the target SegmentTimeline does not contain the last one', () => {
        const [high] = createTimelineRepresentations([{ t: 10, d: 2, r: 4 }]);
        const [, lowWithGap] = createTimelineRepresentations([{ t: 10, d: 2, r: 1 }, { t: 16, d: 2 }]);
        const dashHandler = createUnderTest();
        dashHandler.getSegmentRequestForTime(MEDIA_INFO, high, 14);

        const repeated = dashHandler.repeatSegmentRequest(MEDIA_INFO, lowWithGap);

        expect(repeated.startTime).to.equal(16);
    });

    // Every addressing type has its own segment lookup. They all have to keep the same contract.
    [
        {
            addressing: 'SegmentTimeline',
            createTestRepresentations: () => createTimelineRepresentations([{ t: 0, d: SEGMENT_DURATION, r: 4 }])
        },
        {
            addressing: 'SegmentTemplate with @duration',
            createTestRepresentations: () => createRepresentations(
                (name) => ({ SegmentTemplate: { media: `${name}-$Number$.m4s`, duration: SEGMENT_DURATION } }),
                DashConstants.SEGMENT_TEMPLATE
            )
        },
        {
            addressing: 'SegmentList',
            createTestRepresentations: () => createRepresentations(
                (name) => ({
                    SegmentList: { SegmentURL: [0, 1, 2, 3, 4].map((index) => ({ media: `${name}-${index}.m4s` })) }
                }),
                DashConstants.SEGMENT_LIST
            )
        },
        {
            addressing: 'SegmentBase',
            createTestRepresentations: createSegmentBaseRepresentations
        }
    ].forEach(({ addressing, createTestRepresentations }) => {
        describe(`with ${addressing}`, () => {
            let dashHandler, representations, abandoned;

            beforeEach(() => {
                representations = createTestRepresentations();
                dashHandler = createUnderTest();
                abandoned = dashHandler.getSegmentRequestForTime(MEDIA_INFO, representations[HIGH], 5);
            });

            it('requests the abandoned segment again in the new Representation', () => {
                const repeated = dashHandler.repeatSegmentRequest(MEDIA_INFO, representations[LOW]);

                expect(abandoned.startTime).to.equal(4);
                expect(repeated.startTime).to.equal(4);
                expect(repeated.index).to.equal(abandoned.index);
            });

            it('requests the same segment when it is repeated more than once', () => {
                dashHandler.repeatSegmentRequest(MEDIA_INFO, representations[LOW]);

                const repeatedAgain = dashHandler.repeatSegmentRequest(MEDIA_INFO, representations[LOW]);

                expect(repeatedAgain.startTime).to.equal(4);
            });

            it('finds the same segment again by its repeat time', () => {
                const time = dashHandler.getTimeToRepeatRequest(abandoned);

                const repeated = dashHandler.getSegmentRequestForTime(MEDIA_INFO, representations[LOW], time);

                expect(repeated.startTime).to.equal(4);
            });

            it('continues with the following segment after the repeated one', () => {
                dashHandler.repeatSegmentRequest(MEDIA_INFO, representations[LOW]);

                const next = dashHandler.getNextSegmentRequest(MEDIA_INFO, representations[LOW]);

                expect(next.startTime).to.equal(6);
            });
        });
    });
});
