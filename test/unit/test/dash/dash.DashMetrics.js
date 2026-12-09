import { describe, it, beforeEach, expect } from 'vite-plus/test';
import DashMetrics from '../../../../src/dash/DashMetrics.js';
import MetricsModelMock from '../../mocks/MetricsModelMock.js';

describe('DashMetrics', () => {
    let context;
    let metricsModelMock;

    function createUnderTest(overrides = {}) {
        return DashMetrics(context).getInstance({ metricsModel: metricsModelMock, ...overrides });
    }

    beforeEach(() => {
        context = {};
        metricsModelMock = new MetricsModelMock();
    });

    describe('getCurrentRepresentationSwitch', () => {
        it('returns null when no metrics are stored for the media type', () => {
            const dashMetrics = createUnderTest();

            const representationSwitch = dashMetrics.getCurrentRepresentationSwitch();

            expect(representationSwitch).toBeNull();
        });
    });

    describe('getCurrentBufferLevel', () => {
        it('returns 0 when no metrics are stored for the media type', () => {
            const dashMetrics = createUnderTest();

            const bufferLevel = dashMetrics.getCurrentBufferLevel();

            expect(bufferLevel).toBe(0);
        });
    });

    describe('getCurrentHttpRequest', () => {
        it('returns null when no metrics are stored for the media type', () => {
            const dashMetrics = createUnderTest();

            const currentHttpRequest = dashMetrics.getCurrentHttpRequest();

            expect(currentHttpRequest).toBeNull();
        });

        it('returns null when the metrics have no HttpList', () => {
            metricsModelMock.setMetrics({});
            const dashMetrics = createUnderTest();

            const currentHttpRequest = dashMetrics.getCurrentHttpRequest('audio');

            expect(currentHttpRequest).toBeNull();
        });
    });

    describe('getHttpRequests', () => {
        [
            { title: 'no metrics are stored', metrics: null },
            { title: 'the metrics have no HttpList', metrics: {} }
        ].forEach(({ title, metrics }) => {
            it(`returns an empty array when ${title}`, () => {
                metricsModelMock.setMetrics(metrics);
                const dashMetrics = createUnderTest();

                const httpRequests = dashMetrics.getHttpRequests();

                expect(httpRequests).toEqual([]);
            });
        });
    });

    describe('getCurrentDroppedFrames', () => {
        it('returns null when the metrics have no dropped frames', () => {
            metricsModelMock.setMetrics({});
            const dashMetrics = createUnderTest();

            const droppedFrames = dashMetrics.getCurrentDroppedFrames();

            expect(droppedFrames).toBeNull();
        });
    });

    describe('getLatestMPDRequestHeaderValueByID', () => {
        it('treats the header name case-insensitively', () => {
            metricsModelMock.setMetrics({ HttpList: [{ type: 'MPD', _responseHeaders: 'date: mock' }] });
            const dashMetrics = createUnderTest();

            const lowerCaseValue = dashMetrics.getLatestMPDRequestHeaderValueByID('date');
            const upperCaseValue = dashMetrics.getLatestMPDRequestHeaderValueByID('Date');

            expect(lowerCaseValue).toBe('mock');
            expect(upperCaseValue).toBe('mock');
        });

        [
            { title: 'no metrics are stored', metrics: {} },
            {
                title: 'MPD requests are stored',
                metrics: { HttpList: [{ type: 'MPD', _responseHeaders: '' }, { type: 'MPD', _responseHeaders: '' }] }
            }
        ].forEach(({ title, metrics }) => {
            it(`returns null when the id is undefined and ${title}`, () => {
                metricsModelMock.setMetrics(metrics);
                const dashMetrics = createUnderTest();

                const headerValue = dashMetrics.getLatestMPDRequestHeaderValueByID();

                expect(headerValue).toBeNull();
            });
        });
    });

    describe('getLatestFragmentRequestHeaderValueByID', () => {
        it('treats the header name case-insensitively', () => {
            metricsModelMock.setMetrics({ HttpList: [{ responsecode: 200, _responseHeaders: 'date: mock' }] });
            const dashMetrics = createUnderTest();

            const lowerCaseValue = dashMetrics.getLatestFragmentRequestHeaderValueByID('stream', 'date');
            const upperCaseValue = dashMetrics.getLatestFragmentRequestHeaderValueByID('stream', 'Date');

            expect(lowerCaseValue).toBe('mock');
            expect(upperCaseValue).toBe('mock');
        });

        [
            { title: 'the media type is undefined and no metrics are stored', metrics: {}, mediaType: undefined },
            {
                title: 'requests without response headers are stored',
                metrics: { HttpList: [{ responsecode: 200 }, { responsecode: 200 }] },
                mediaType: 'stream'
            }
        ].forEach(({ title, metrics, mediaType }) => {
            it(`returns null when the id is undefined and ${title}`, () => {
                metricsModelMock.setMetrics(metrics);
                const dashMetrics = createUnderTest();

                const headerValue = dashMetrics.getLatestFragmentRequestHeaderValueByID(mediaType);

                expect(headerValue).toBeNull();
            });
        });
    });
});
