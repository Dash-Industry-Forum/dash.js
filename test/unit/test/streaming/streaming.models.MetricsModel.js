import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import MetricsModel from '../../../../src/streaming/models/MetricsModel.js';
import Events from '../../../../src/core/events/Events.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';

describe('MetricsModel', () => {
    let context;
    let eventBus;
    let metricsModel;

    function listenTo(event) {
        const listener = vi.fn();
        eventBus.on(event, listener);
        return listener;
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        metricsModel = MetricsModel(context).getInstance({ settings: Settings(context).getInstance() });
    });

    describe('getMetricsFor', () => {
        it('returns null when the type is undefined', () => {
            expect(metricsModel.getMetricsFor()).toBeNull();
        });

        it('returns an empty MetricsList for a type without metrics', () => {
            const metrics = metricsModel.getMetricsFor(Constants.VIDEO);

            expect(metrics.TcpList).toEqual([]);
        });

        it('returns null for a type without metrics when readOnly is true', () => {
            expect(metricsModel.getMetricsFor(Constants.VIDEO, true)).toBeNull();
        });
    });

    describe('addDroppedFrames', () => {
        it('does not trigger METRIC_ADDED when the quality is undefined', () => {
            const onMetricAdded = listenTo(Events.METRIC_ADDED);

            metricsModel.addDroppedFrames(Constants.VIDEO);

            expect(onMetricAdded).not.toHaveBeenCalled();
        });

        it('triggers METRIC_ADDED when the quality is defined', () => {
            const onMetricAdded = listenTo(Events.METRIC_ADDED);

            metricsModel.addDroppedFrames(Constants.VIDEO, {});

            expect(onMetricAdded).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                mediaType: Constants.VIDEO,
                metric: MetricsConstants.DROPPED_FRAMES
            }));
        });
    });

    describe('clearCurrentMetricsForType', () => {
        it('triggers METRIC_CHANGED when the type is undefined', () => {
            const onMetricChanged = listenTo(Events.METRIC_CHANGED);

            metricsModel.clearCurrentMetricsForType();

            expect(onMetricChanged).toHaveBeenCalledOnce();
        });
    });

    describe('clearAllCurrentMetrics', () => {
        it('removes the metrics of all types and triggers METRICS_CHANGED', () => {
            metricsModel.addBufferLevel(Constants.VIDEO, 50, 25);
            metricsModel.addBufferLevel(Constants.AUDIO, 50, 25);
            const onMetricsChanged = listenTo(Events.METRICS_CHANGED);

            metricsModel.clearAllCurrentMetrics();

            expect(metricsModel.getMetricsFor(Constants.VIDEO, true)).toBeNull();
            expect(metricsModel.getMetricsFor(Constants.AUDIO, true)).toBeNull();
            expect(onMetricsChanged).toHaveBeenCalledOnce();
        });
    });

    describe('addBufferLevel', () => {
        it('triggers METRIC_ADDED with the buffer level', () => {
            const onMetricAdded = listenTo(Events.METRIC_ADDED);

            metricsModel.addBufferLevel(Constants.VIDEO, 50, 25);

            expect(onMetricAdded).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                mediaType: Constants.VIDEO,
                metric: MetricsConstants.BUFFER_LEVEL,
                value: expect.objectContaining({ t: 50, level: 25 })
            }));
        });
    });

    describe('addManifestUpdateRepresentationInfo', () => {
        it('triggers METRIC_UPDATED with the manifest update', () => {
            const onMetricUpdated = listenTo(Events.METRIC_UPDATED);
            const manifestUpdate = { representationInfo: [], mediaType: Constants.VIDEO };

            metricsModel.addManifestUpdateRepresentationInfo(manifestUpdate);

            expect(onMetricUpdated).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                mediaType: Constants.VIDEO,
                metric: MetricsConstants.MANIFEST_UPDATE_TRACK_INFO,
                value: manifestUpdate
            }));
            expect(manifestUpdate.representationInfo).toHaveLength(1);
        });
    });

    describe('addRepresentationSwitch', () => {
        it('triggers METRIC_ADDED with a track switch without lto when none is given', () => {
            const onMetricAdded = listenTo(Events.METRIC_ADDED);

            metricsModel.addRepresentationSwitch(Constants.VIDEO, '', '', '');

            expect(onMetricAdded).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                mediaType: Constants.VIDEO,
                metric: MetricsConstants.TRACK_SWITCH
            }));
            expect(onMetricAdded.mock.calls[0][0].value).not.toHaveProperty('lto');
        });
    });

    describe('addHttpRequest', () => {
        const cmsd = { static: {}, dynamic: { etp: 5000 } };
        const request = { mediaType: Constants.VIDEO, type: 'MediaSegment', url: 'http://a/seg.m4s' };

        it('stores CMSD data in the private _cmsd field and not as part of the HttpList entry', () => {
            metricsModel.addHttpRequest(request, { url: request.url, status: 200, headers: {} }, null, cmsd);

            const entry = metricsModel.getMetricsFor(Constants.VIDEO).HttpList[0];
            expect(entry._cmsd).toBe(cmsd);
            expect(Object.hasOwn(entry, 'cmsd')).toBe(false);
        });

        it('sets _cmsd to null when no CMSD data is provided', () => {
            metricsModel.addHttpRequest(request, { url: request.url, status: 200, headers: {} }, null);

            const entry = metricsModel.getMetricsFor(Constants.VIDEO).HttpList[0];
            expect(entry._cmsd).toBeNull();
        });

        it('exposes CMSD data via the deprecated cmsd getter', () => {
            metricsModel.addHttpRequest(request, { url: request.url, status: 200, headers: {} }, null, cmsd);

            const entry = metricsModel.getMetricsFor(Constants.VIDEO).HttpList[0];
            expect(entry.cmsd).toBe(cmsd);
        });

        it('does not attach CMSD data to the redirect record', () => {
            metricsModel.addHttpRequest(request, { url: 'http://b/seg.m4s', status: 200, headers: {} }, null, cmsd);

            const httpList = metricsModel.getMetricsFor(Constants.VIDEO).HttpList;
            expect(httpList).toHaveLength(2);
            expect(httpList[0]._cmsd).toBeNull();
            expect(httpList[1]._cmsd).toBe(cmsd);
        });
    });
});
