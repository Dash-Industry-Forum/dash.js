import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import DashMetrics from '../../../../src/dash/DashMetrics.js';
import MetricsModel from '../../../../src/streaming/models/MetricsModel.js';
import Settings from '../../../../src/core/Settings.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import { PlayList, PlayListTrace } from '../../../../src/streaming/vo/metrics/PlayList.js';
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

    // A metrics model stub that returns the given metrics lists per media type
    function createMetricsModel(metricsByType = {}) {
        return {
            getMetricsFor: vi.fn((type) => metricsByType[type] ?? null),
            addRepresentationSwitch: vi.fn(),
            addBufferLevel: vi.fn(),
            addBufferState: vi.fn(),
            clearAllCurrentMetrics: vi.fn(),
            addRequestsQueue: vi.fn(),
            addDroppedFrames: vi.fn(),
            addSchedulingInfo: vi.fn(),
            updateManifestUpdateInfo: vi.fn(),
            addManifestUpdateStreamInfo: vi.fn(),
            addManifestUpdate: vi.fn(),
            addHttpRequest: vi.fn(),
            addManifestUpdateRepresentationInfo: vi.fn(),
            addDVRInfo: vi.fn(),
            addPlayList: vi.fn(),
            addDVBErrors: vi.fn()
        };
    }

    describe('without a metrics model in the config', () => {
        it('uses the MetricsModel of the context', () => {
            const settings = Settings(context).getInstance();
            const dashMetrics = createUnderTest({ metricsModel: undefined, settings });

            dashMetrics.addBufferLevel('video', new Date(), 2500);

            expect(dashMetrics.getCurrentBufferLevel('video')).toBe(2.5);
            expect(MetricsModel(context).getInstance().getMetricsFor('video', true).BufferLevel).toHaveLength(1);
        });

        it('uses the MetricsModel of the context when called without a config', () => {
            const settings = Settings(context).getInstance();
            const metricsModel = MetricsModel(context).getInstance({ settings });
            const dashMetrics = DashMetrics(context).getInstance();

            dashMetrics.addBufferLevel('audio', new Date(), 1000);

            expect(dashMetrics.getCurrentBufferLevel('audio')).toBe(1);
            expect(metricsModel.getMetricsFor('audio', true).BufferLevel).toHaveLength(1);
        });
    });

    describe('getters for the latest metric of a list', () => {
        [
            { method: 'getCurrentRepresentationSwitch', list: MetricsConstants.TRACK_SWITCH, type: 'audio' },
            { method: 'getCurrentBufferState', list: MetricsConstants.BUFFER_STATE, type: 'audio' },
            { method: 'getCurrentSchedulingInfo', list: MetricsConstants.SCHEDULING_INFO, type: 'audio' },
            { method: 'getCurrentDVRInfo', list: MetricsConstants.DVR_INFO, type: 'audio' },
            { method: 'getCurrentDroppedFrames', list: MetricsConstants.DROPPED_FRAMES, type: 'video', noArgs: true },
            {
                method: 'getCurrentManifestUpdate',
                list: MetricsConstants.MANIFEST_UPDATE,
                type: 'stream',
                noArgs: true,
                writable: true
            }
        ].forEach(({ method, list, type, noArgs, writable }) => {
            describe(method, () => {
                it(`returns the last entry of the ${list} list of the ${type} metrics`, () => {
                    const metricsModel = createMetricsModel({ [type]: { [list]: [{ id: 1 }, { id: 2 }] } });
                    const dashMetrics = createUnderTest({ metricsModel });

                    const current = noArgs ? dashMetrics[method]() : dashMetrics[method](type);

                    expect(current).toEqual({ id: 2 });
                    expect(metricsModel.getMetricsFor).toHaveBeenCalledWith(type, ...(writable ? [] : [true]));
                });

                it(`returns null when the ${list} list is empty`, () => {
                    const metricsModel = createMetricsModel({ [type]: { [list]: [] } });
                    const dashMetrics = createUnderTest({ metricsModel });

                    const current = noArgs ? dashMetrics[method]() : dashMetrics[method](type);

                    expect(current).toBeNull();
                });
            });
        });
    });

    describe('getCurrentBufferLevel', () => {
        [
            { level: 2500, seconds: 2.5 },
            { level: 1234.5678, seconds: 1.235 },
            { level: 0, seconds: 0 }
        ].forEach(({ level, seconds }) => {
            it(`returns ${seconds} s for the latest buffer level of ${level} ms`, () => {
                const metricsModel = createMetricsModel({
                    video: { [MetricsConstants.BUFFER_LEVEL]: [{ level: 99999 }, { level }] }
                });
                const dashMetrics = createUnderTest({ metricsModel });

                const bufferLevel = dashMetrics.getCurrentBufferLevel('video');

                expect(bufferLevel).toBe(seconds);
            });
        });
    });

    describe('getCurrentDVRInfo without a media type', () => {
        it('returns the DVR info of the video metrics when they exist', () => {
            const metricsModel = createMetricsModel({
                video: { [MetricsConstants.DVR_INFO]: [{ id: 'video' }] },
                audio: { [MetricsConstants.DVR_INFO]: [{ id: 'audio' }] }
            });
            const dashMetrics = createUnderTest({ metricsModel });

            const dvrInfo = dashMetrics.getCurrentDVRInfo();

            expect(dvrInfo).toEqual({ id: 'video' });
        });

        it('returns the DVR info of the audio metrics when no video metrics exist', () => {
            const metricsModel = createMetricsModel({ audio: { [MetricsConstants.DVR_INFO]: [{ id: 'audio' }] } });
            const dashMetrics = createUnderTest({ metricsModel });

            const dvrInfo = dashMetrics.getCurrentDVRInfo();

            expect(dvrInfo).toEqual({ id: 'audio' });
            expect(metricsModel.getMetricsFor).toHaveBeenCalledWith('audio', true);
        });

        it('returns null when neither video nor audio metrics exist', () => {
            const dashMetrics = createUnderTest({ metricsModel: createMetricsModel() });

            const dvrInfo = dashMetrics.getCurrentDVRInfo();

            expect(dvrInfo).toBeNull();
        });
    });

    describe('getCurrentHttpRequest with requests', () => {
        [
            {
                title: 'the last request with a response code',
                httpList: [{ id: 1, responsecode: 200 }, { id: 2, responsecode: 404 }],
                expected: { id: 2, responsecode: 404 }
            },
            {
                title: 'the latest request with a response code, skipping later ones without',
                httpList: [{ id: 1, responsecode: 200 }, { id: 2, responsecode: null }, { id: 3 }],
                expected: { id: 1, responsecode: 200 }
            },
            { title: 'null when no request has a response code', httpList: [{ id: 1 }, { id: 2 }], expected: null },
            { title: 'null when the request list is empty', httpList: [], expected: null }
        ].forEach(({ title, httpList, expected }) => {
            it(`returns ${title}`, () => {
                const metricsModel = createMetricsModel({ video: { HttpList: httpList } });
                const dashMetrics = createUnderTest({ metricsModel });

                const currentHttpRequest = dashMetrics.getCurrentHttpRequest('video');

                expect(currentHttpRequest).toEqual(expected);
                expect(metricsModel.getMetricsFor).toHaveBeenCalledWith('video', true);
            });
        });
    });

    describe('getHttpRequests with requests', () => {
        it('returns the HttpList of the media type', () => {
            const httpList = [{ id: 1 }, { id: 2 }];
            const metricsModel = createMetricsModel({ audio: { HttpList: httpList } });
            const dashMetrics = createUnderTest({ metricsModel });

            const httpRequests = dashMetrics.getHttpRequests('audio');

            expect(httpRequests).toBe(httpList);
            expect(metricsModel.getMetricsFor).toHaveBeenCalledWith('audio', true);
        });
    });

    describe('getLatestMPDRequestHeaderValueByID with requests', () => {
        it('reads the headers of the latest MPD request of the stream metrics', () => {
            const metricsModel = createMetricsModel({
                stream: {
                    HttpList: [
                        { type: 'MPD', _responseHeaders: 'date: old\r\n' },
                        { type: 'MPD', _responseHeaders: 'date: new\r\n' },
                        { type: 'MediaSegment', _responseHeaders: 'date: segment\r\n' }
                    ]
                }
            });
            const dashMetrics = createUnderTest({ metricsModel });

            const headerValue = dashMetrics.getLatestMPDRequestHeaderValueByID('Date');

            expect(headerValue).toBe('new');
            expect(metricsModel.getMetricsFor).toHaveBeenCalledWith('stream', true);
        });

        [
            { title: 'the MPD response has no such header', httpList: [{ type: 'MPD', _responseHeaders: 'age: 1' }] },
            { title: 'no MPD request is stored', httpList: [{ type: 'MediaSegment', _responseHeaders: 'date: x' }] }
        ].forEach(({ title, httpList }) => {
            it(`returns null when ${title}`, () => {
                const metricsModel = createMetricsModel({ stream: { HttpList: httpList } });
                const dashMetrics = createUnderTest({ metricsModel });

                const headerValue = dashMetrics.getLatestMPDRequestHeaderValueByID('date');

                expect(headerValue).toBeNull();
            });
        });
    });

    describe('getLatestFragmentRequestHeaderValueByID with requests', () => {
        it('reads the headers of the latest request with a response code of the media type', () => {
            const metricsModel = createMetricsModel({
                video: {
                    HttpList: [
                        { responsecode: 200, _responseHeaders: 'date: done\r\n' },
                        { _responseHeaders: 'date: pending\r\n' }
                    ]
                }
            });
            const dashMetrics = createUnderTest({ metricsModel });

            const headerValue = dashMetrics.getLatestFragmentRequestHeaderValueByID('video', 'date');

            expect(headerValue).toBe('done');
        });

        [
            { title: 'the response has no such header', metrics: { video: { HttpList: [{ responsecode: 200 }] } } },
            { title: 'no request with a response code is stored', metrics: { video: { HttpList: [{ id: 1 }] } } },
            { title: 'no metrics exist for the media type', metrics: {} }
        ].forEach(({ title, metrics }) => {
            it(`returns null when ${title}`, () => {
                const dashMetrics = createUnderTest({ metricsModel: createMetricsModel(metrics) });

                const headerValue = dashMetrics.getLatestFragmentRequestHeaderValueByID('video', 'date');

                expect(headerValue).toBeNull();
            });
        });
    });

    describe('methods that pass their arguments to the metrics model', () => {
        const date = new Date(1000);
        [
            {
                method: 'addRepresentationSwitch',
                args: ['video', date, 10, 'rep-1', 'sub-1'],
                expected: ['video', date, 10, 'rep-1', 'sub-1']
            },
            { method: 'addBufferLevel', args: ['audio', date, 4000], expected: ['audio', date, 4000] },
            {
                method: 'addBufferState',
                args: ['video', 'bufferLoaded', 12],
                expected: ['video', 'bufferLoaded', 12]
            },
            { method: 'clearAllCurrentMetrics', args: [], expected: [] },
            { method: 'addRequestsQueue', args: ['video', ['a'], ['b']], expected: ['video', ['a'], ['b']] },
            {
                method: 'addDroppedFrames',
                args: [{ droppedVideoFrames: 3 }],
                expected: ['video', { droppedVideoFrames: 3 }]
            },
            {
                method: 'addDVRInfo',
                args: ['video', 20, { type: 'dynamic' }, { start: 0, end: 20 }],
                expected: ['video', 20, { type: 'dynamic' }, { start: 0, end: 20 }]
            },
            { method: 'addDVBErrors', args: [{ errorcode: 'A' }], expected: [{ errorcode: 'A' }] }
        ].forEach(({ method, args, expected }) => {
            it(`${method} calls the metrics model with the arguments`, () => {
                const metricsModel = createMetricsModel();
                const dashMetrics = createUnderTest({ metricsModel });

                dashMetrics[method](...args);

                expect(metricsModel[method]).toHaveBeenCalledOnce();
                expect(metricsModel[method]).toHaveBeenCalledWith(...expected);
            });
        });

        it('addHttpRequest passes the response status, headers and url as a response object', () => {
            const metricsModel = createMetricsModel();
            const dashMetrics = createUnderTest({ metricsModel });
            const request = { url: 'https://cdn.example.com/seg.m4s' };
            const traces = [{ s: date, d: 10, b: [100] }];

            dashMetrics.addHttpRequest(request, 'https://cdn.example.com/redirect', 200, { age: '1' }, traces,
                { d: 1 });

            expect(metricsModel.addHttpRequest).toHaveBeenCalledWith(
                request,
                { status: 200, headers: { age: '1' }, url: 'https://cdn.example.com/redirect' },
                traces,
                { d: 1 }
            );
        });

        it('addManifestUpdate adds the update to the stream metrics', () => {
            const metricsModel = createMetricsModel();
            const dashMetrics = createUnderTest({ metricsModel });
            const startDate = new Date(1000);
            const endDate = new Date(2000);

            dashMetrics.addManifestUpdate({ type: 'MPD', startDate, endDate });

            expect(metricsModel.addManifestUpdate).toHaveBeenCalledWith('stream', 'MPD', startDate, endDate);
        });

        describe('addSchedulingInfo', () => {
            beforeEach(() => {
                vi.useFakeTimers();
            });

            afterEach(() => {
                vi.useRealTimers();
            });

            it('passes the request fields, the current date and the state', () => {
                vi.setSystemTime(new Date(5000));
                const metricsModel = createMetricsModel();
                const dashMetrics = createUnderTest({ metricsModel });
                const request = {
                    mediaType: 'video',
                    type: 'MediaSegment',
                    startTime: 4,
                    availabilityStartTime: new Date(0),
                    duration: 2,
                    bandwidth: 1000,
                    range: '0-99'
                };

                dashMetrics.addSchedulingInfo(request, 'loaded');

                expect(metricsModel.addSchedulingInfo).toHaveBeenCalledWith(
                    'video', new Date(5000), 'MediaSegment', 4, request.availabilityStartTime, 2, 1000, '0-99', 'loaded'
                );
            });
        });
    });

    describe('manifest update info', () => {
        const manifestUpdate = { id: 'latest' };
        let metricsModel;

        beforeEach(() => {
            metricsModel = createMetricsModel({
                stream: { [MetricsConstants.MANIFEST_UPDATE]: [{ id: 'old' }, manifestUpdate] }
            });
        });

        it('updateManifestUpdateInfo updates the latest manifest update with the fields', () => {
            const dashMetrics = createUnderTest({ metricsModel });

            dashMetrics.updateManifestUpdateInfo({ latency: 3 });

            expect(metricsModel.updateManifestUpdateInfo).toHaveBeenCalledWith(manifestUpdate, { latency: 3 });
        });

        it('addManifestUpdateStreamInfo adds the stream info to the latest manifest update', () => {
            const dashMetrics = createUnderTest({ metricsModel });

            dashMetrics.addManifestUpdateStreamInfo({ id: 'p0', index: 1, start: 10, duration: 30, extra: true });

            expect(metricsModel.addManifestUpdateStreamInfo).toHaveBeenCalledWith(manifestUpdate, 'p0', 1, 10, 30);
        });

        it('addManifestUpdateRepresentationInfo adds the representation to the latest manifest update', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            const representation = { id: 'rep-1' };

            dashMetrics.addManifestUpdateRepresentationInfo(representation, 'video');

            expect(metricsModel.addManifestUpdateRepresentationInfo)
                .toHaveBeenCalledWith(manifestUpdate, representation, 'video');
        });

        [
            { method: 'addManifestUpdateStreamInfo', modelMethod: 'addManifestUpdateStreamInfo', args: [null] },
            {
                method: 'addManifestUpdateRepresentationInfo',
                modelMethod: 'addManifestUpdateRepresentationInfo',
                args: [undefined, 'video']
            }
        ].forEach(({ method, modelMethod, args }) => {
            it(`${method} does nothing without the info object`, () => {
                const dashMetrics = createUnderTest({ metricsModel });

                dashMetrics[method](...args);

                expect(metricsModel[modelMethod]).not.toHaveBeenCalled();
            });
        });
    });

    describe('playlist metrics', () => {
        let metricsModel;

        function getAddedPlayList() {
            expect(metricsModel.addPlayList).toHaveBeenCalledOnce();
            return metricsModel.addPlayList.mock.calls[0][0];
        }

        beforeEach(() => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date(10000));
            metricsModel = createMetricsModel();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it('addPlayList adds the created playlist once', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            dashMetrics.createPlaylistMetrics(4000, PlayList.SEEK_START_REASON);

            dashMetrics.addPlayList();
            dashMetrics.addPlayList();

            const playList = getAddedPlayList();
            expect(playList).toBeInstanceOf(PlayList);
            expect(playList.start).toEqual(new Date(10000));
            expect(playList.mstart).toBe(4000);
            expect(playList.starttype).toBe(PlayList.SEEK_START_REASON);
            expect(playList.trace).toEqual([]);
        });

        it('addPlayList does nothing when no playlist was created', () => {
            const dashMetrics = createUnderTest({ metricsModel });

            dashMetrics.addPlayList();

            expect(metricsModel.addPlayList).not.toHaveBeenCalled();
        });

        it('pushPlayListTraceMetrics adds the open trace with its duration and stop reason to the playlist', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            dashMetrics.createPlaylistMetrics(0, PlayList.INITIAL_PLAYOUT_START_REASON);
            dashMetrics.createPlaylistTraceMetrics('rep-1', 500, 1.5);

            dashMetrics.pushPlayListTraceMetrics(new Date(12500), PlayListTrace.USER_REQUEST_STOP_REASON);
            dashMetrics.addPlayList();

            const trace = getAddedPlayList().trace;
            expect(trace).toHaveLength(1);
            expect(trace[0]).toBeInstanceOf(PlayListTrace);
            expect(trace[0]).toEqual(expect.objectContaining({
                representationid: 'rep-1',
                start: new Date(10000),
                mstart: 500,
                playbackspeed: '1.5',
                duration: 2500,
                stopreason: PlayListTrace.USER_REQUEST_STOP_REASON
            }));
        });

        it('createPlaylistTraceMetrics sets the playback speed to null when the speed is null', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            dashMetrics.createPlaylistMetrics(0, PlayList.INITIAL_PLAYOUT_START_REASON);

            dashMetrics.createPlaylistTraceMetrics('rep-1', 0, null);
            dashMetrics.pushPlayListTraceMetrics(new Date(10000), PlayListTrace.USER_REQUEST_STOP_REASON);
            dashMetrics.addPlayList();

            expect(getAddedPlayList().trace[0].playbackspeed).toBeNull();
        });

        it('createPlaylistTraceMetrics keeps the open trace until it is pushed', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            dashMetrics.createPlaylistMetrics(0, PlayList.INITIAL_PLAYOUT_START_REASON);

            dashMetrics.createPlaylistTraceMetrics('rep-1', 0, 1);
            dashMetrics.createPlaylistTraceMetrics('rep-2', 100, 1);
            dashMetrics.pushPlayListTraceMetrics(new Date(11000), PlayListTrace.REPRESENTATION_SWITCH_STOP_REASON);
            dashMetrics.createPlaylistTraceMetrics('rep-3', 200, 1);
            dashMetrics.pushPlayListTraceMetrics(new Date(12000), PlayListTrace.END_OF_CONTENT_STOP_REASON);
            dashMetrics.addPlayList();

            const trace = getAddedPlayList().trace;
            expect(trace.map((entry) => entry.representationid)).toEqual(['rep-1', 'rep-3']);
        });

        it('pushPlayListTraceMetrics keeps the trace open while no playlist exists', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            dashMetrics.createPlaylistTraceMetrics('rep-1', 0, 1);

            dashMetrics.pushPlayListTraceMetrics(new Date(11000), PlayListTrace.REBUFFERING_REASON);
            dashMetrics.createPlaylistMetrics(0, PlayList.RESUME_FROM_PAUSE_START_REASON);
            dashMetrics.pushPlayListTraceMetrics(new Date(12000), PlayListTrace.USER_REQUEST_STOP_REASON);
            dashMetrics.addPlayList();

            const trace = getAddedPlayList().trace;
            expect(trace).toHaveLength(1);
            expect(trace[0].duration).toBe(2000);
            expect(trace[0].stopreason).toBe(PlayListTrace.USER_REQUEST_STOP_REASON);
        });

        it('pushPlayListTraceMetrics adds nothing when no trace is open', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            dashMetrics.createPlaylistMetrics(0, PlayList.INITIAL_PLAYOUT_START_REASON);

            dashMetrics.pushPlayListTraceMetrics(new Date(11000), PlayListTrace.USER_REQUEST_STOP_REASON);
            dashMetrics.addPlayList();

            expect(getAddedPlayList().trace).toEqual([]);
        });

        it('updatePlayListTraceMetrics does nothing when no trace was created', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            dashMetrics.createPlaylistMetrics(0, PlayList.INITIAL_PLAYOUT_START_REASON);

            dashMetrics.updatePlayListTraceMetrics({ playbackspeed: '2' });
            dashMetrics.createPlaylistTraceMetrics('rep-1', 0, 1);
            dashMetrics.pushPlayListTraceMetrics(new Date(11000), PlayListTrace.USER_REQUEST_STOP_REASON);
            dashMetrics.addPlayList();

            expect(getAddedPlayList().trace[0].playbackspeed).toBe('1');
        });

        it('updatePlayListTraceMetrics overwrites the fields of the open trace with those of the update', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            dashMetrics.createPlaylistMetrics(0, PlayList.INITIAL_PLAYOUT_START_REASON);
            dashMetrics.createPlaylistTraceMetrics('rep-1', 0, 1);
            const update = {
                representationid: 'rep-1',
                subreplevel: null,
                start: new Date(10000),
                mstart: 0,
                duration: null,
                playbackspeed: '2',
                stopreason: null
            };

            dashMetrics.updatePlayListTraceMetrics(update);
            dashMetrics.pushPlayListTraceMetrics(new Date(11000), PlayListTrace.USER_REQUEST_STOP_REASON);
            dashMetrics.addPlayList();

            expect(getAddedPlayList().trace[0]).toEqual(expect.objectContaining({
                representationid: 'rep-1',
                playbackspeed: '2',
                duration: 1000
            }));
        });

        it('updatePlayListTraceMetrics ignores fields that a trace does not have', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            dashMetrics.createPlaylistMetrics(0, PlayList.INITIAL_PLAYOUT_START_REASON);
            dashMetrics.createPlaylistTraceMetrics('rep-1', 0, 1);

            dashMetrics.updatePlayListTraceMetrics({ playbackspeed: '2', unknown: 'x', hasOwnProperty: 'x' });
            dashMetrics.pushPlayListTraceMetrics(new Date(), PlayListTrace.USER_REQUEST_STOP_REASON);
            dashMetrics.addPlayList();

            const trace = getAddedPlayList().trace[0];
            expect(trace.playbackspeed).toBe('2');
            expect(Object.keys(trace)).not.toContain('unknown');
            expect(Object.keys(trace)).not.toContain('hasOwnProperty');
        });

        it('updatePlayListTraceMetrics does not change a trace that was already pushed', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            dashMetrics.createPlaylistMetrics(0, PlayList.INITIAL_PLAYOUT_START_REASON);
            dashMetrics.createPlaylistTraceMetrics('rep-1', 0, 1);
            dashMetrics.pushPlayListTraceMetrics(new Date(), PlayListTrace.USER_REQUEST_STOP_REASON);

            dashMetrics.updatePlayListTraceMetrics({ playbackspeed: '2' });
            dashMetrics.addPlayList();

            expect(getAddedPlayList().trace[0].playbackspeed).toBe('1');
        });

        it('updatePlayListTraceMetrics with only the playback speed keeps the other fields of the open trace', () => {
            const dashMetrics = createUnderTest({ metricsModel });
            dashMetrics.createPlaylistMetrics(0, PlayList.INITIAL_PLAYOUT_START_REASON);
            dashMetrics.createPlaylistTraceMetrics('rep-1', 0, 1);

            // ScheduleController passes only { playbackspeed } on a playback rate change
            dashMetrics.updatePlayListTraceMetrics({ playbackspeed: '2' });
            dashMetrics.pushPlayListTraceMetrics(new Date(), PlayListTrace.REPRESENTATION_SWITCH_STOP_REASON);
            dashMetrics.createPlaylistTraceMetrics('rep-2', 1000, 2);
            dashMetrics.pushPlayListTraceMetrics(new Date(), PlayListTrace.USER_REQUEST_STOP_REASON);
            dashMetrics.addPlayList();

            const trace = getAddedPlayList().trace;
            expect(trace).toHaveLength(2);
            expect(trace[0]).toEqual(expect.objectContaining({
                representationid: 'rep-1',
                start: expect.any(Date),
                mstart: 0,
                playbackspeed: '2',
                stopreason: PlayListTrace.REPRESENTATION_SWITCH_STOP_REASON
            }));
            expect(trace[1]).toEqual(expect.objectContaining({
                representationid: 'rep-2',
                mstart: 1000,
                playbackspeed: '2',
                stopreason: PlayListTrace.USER_REQUEST_STOP_REASON
            }));
        });
    });
});
