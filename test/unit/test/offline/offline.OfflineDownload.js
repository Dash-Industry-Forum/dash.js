import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import OfflineDownload from '../../../../src/offline/OfflineDownload.js';
import OfflineConstants from '../../../../src/offline/constants/OfflineConstants.js';
import OfflineErrors from '../../../../src/offline/errors/OfflineErrors.js';
import OfflineEvents from '../../../../src/offline/events/OfflineEvents.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('OfflineDownload', () => {
    const MANIFEST_ID = 1700000000000;
    const MANIFEST_URL = 'https://cdn.example.com/content/manifest.mpd';
    const XML_MANIFEST = '<MPD type="static"></MPD>';
    const PARSED_OFFLINE_MANIFEST = '<MPD offline="true"></MPD>';
    const events = Object.assign({}, Events, OfflineEvents);

    let context;
    let eventBus;
    let debug;
    let errHandler;
    let offlineStoreController;
    let storedItem;
    let adapter;
    let baseURLController;
    let manifestUpdater;
    let manifestLoader;
    let streamsInfo;
    let streams;
    let parser;
    let parserConfigs;
    let dashParser;
    let dashParserConfigs;

    function createManifest(overrides = {}) {
        return { type: DashConstants.STATIC, Period: [{ id: 'p0' }], url: MANIFEST_URL, ...overrides };
    }

    function createStreamStub(config) {
        const stream = {
            config,
            initialize: vi.fn(),
            getMediaInfos: vi.fn(),
            initializeAllMediasInfoList: vi.fn(),
            startOfflineStreamProcessors: vi.fn(),
            stopOfflineStreamProcessors: vi.fn(),
            reset: vi.fn()
        };
        streams.push(stream);
        return stream;
    }

    function createUnderTest(overrides = {}) {
        return OfflineDownload(context).create({
            id: MANIFEST_ID,
            eventBus,
            events,
            errors: OfflineErrors,
            settings: {},
            manifestLoader,
            manifestModel: {},
            mediaPlayerModel: {},
            manifestUpdater,
            baseURLController,
            abrController: {},
            playbackController: {},
            adapter,
            dashMetrics: {},
            timelineConverter: {},
            errHandler,
            segmentBaseController: {},
            offlineStoreController,
            debug,
            constants: Constants,
            dashConstants: DashConstants,
            urlUtils: {},
            ...overrides
        });
    }

    function flushPromises() {
        return new Promise((resolve) => setTimeout(resolve, 0));
    }

    // Walks a download through downloadFromUrl, initDownload and the two manifest events until its streams exist
    async function createComposedDownload(manifest = createManifest(), overrides = {}) {
        const download = createUnderTest(overrides);
        await download.downloadFromUrl(MANIFEST_URL);
        download.initDownload();
        eventBus.trigger(events.MANIFEST_UPDATED, { manifest });
        eventBus.trigger(events.ORIGINAL_MANIFEST_LOADED, { originalManifest: XML_MANIFEST });
        return download;
    }

    // A thenable that records the fulfilment callbacks of a promise chain without running them, so a test can run
    // each step itself and observe a rejection that the code under test leaves unhandled.
    function createRecordingThenable() {
        const callbacks = [];
        const thenable = {
            then: vi.fn((onFulfilled) => {
                callbacks.push(onFulfilled);
                return thenable;
            })
        };
        return { thenable, callbacks };
    }

    function expectOfflineError(message, data = {}) {
        expect(errHandler.error).toHaveBeenCalledWith({
            code: OfflineErrors.OFFLINE_ERROR,
            message,
            data: { id: MANIFEST_ID, status: OfflineConstants.OFFLINE_STATUS_ERROR, ...data }
        });
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        debug = new DebugMock();
        errHandler = { error: vi.fn() };
        storedItem = { manifestId: MANIFEST_ID, originalManifest: XML_MANIFEST, selected: { video: ['v1'] } };
        offlineStoreController = {
            createOfflineManifest: vi.fn(() => Promise.resolve('created')),
            updateOfflineManifest: vi.fn(() => Promise.resolve()),
            getManifestById: vi.fn(() => Promise.resolve(storedItem)),
            saveSelectedRepresentations: vi.fn(() => Promise.resolve()),
            createFragmentStore: vi.fn(() => Promise.resolve()),
            setDownloadingStatus: vi.fn(() => Promise.resolve())
        };
        streamsInfo = [{ id: 'p0' }];
        adapter = { updatePeriods: vi.fn(), getStreamsInfo: vi.fn(() => streamsInfo) };
        baseURLController = { initialize: vi.fn(), reset: vi.fn() };
        manifestUpdater = { initialize: vi.fn(), reset: vi.fn() };
        manifestLoader = { load: vi.fn() };
        streams = [];
        parserConfigs = [];
        parser = { parse: vi.fn(() => Promise.resolve(PARSED_OFFLINE_MANIFEST)) };
        dashParserConfigs = [];
        dashParser = { parse: vi.fn(() => createManifest({ url: 'parsed' })) };

        FactoryMaker.extend('OfflineStream', createStreamStub, false, context);
        FactoryMaker.extend('OfflineIndexDBManifestParser', (config) => {
            parserConfigs.push(config);
            return parser;
        }, false, context);
        FactoryMaker.extend('DashParser', (config) => {
            dashParserConfigs.push(config);
            return dashParser;
        }, false, context);
    });

    describe('create', () => {
        it('initializes the manifest updater and starts in an empty state', () => {
            const download = createUnderTest();

            expect(manifestUpdater.initialize).toHaveBeenCalledOnce();
            expect(download.getId()).toBe(MANIFEST_ID);
            expect(download.getStatus()).toBeUndefined();
            expect(download.getOfflineUrl()).toBeUndefined();
            expect(download.getManifestUrl()).toBeUndefined();
            expect(download.getDownloadProgression()).toBe(0);
            expect(download.isDownloading()).toBe(false);
        });

        it('throws when it is created without a config', () => {
            expect(() => OfflineDownload(context).create()).toThrow(TypeError);
        });
    });

    describe('setInitialState', () => {
        it('restores url, progression, original url and status', () => {
            const download = createUnderTest();

            download.setInitialState({
                url: 'offline_indexeddb://1',
                progress: 0.456,
                originalUrl: MANIFEST_URL,
                status: OfflineConstants.OFFLINE_STATUS_STOPPED
            });

            expect(download.getOfflineUrl()).toBe('offline_indexeddb://1');
            expect(download.getDownloadProgression()).toBe(46);
            expect(download.getManifestUrl()).toBe(MANIFEST_URL);
            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_STOPPED);
            expect(download.isDownloading()).toBe(false);
        });
    });

    describe('downloadFromUrl', () => {
        it('stores an offline manifest record in the created state and returns the store promise', async () => {
            const download = createUnderTest();

            const result = await download.downloadFromUrl(MANIFEST_URL);

            expect(result).toBe('created');
            expect(offlineStoreController.createOfflineManifest).toHaveBeenCalledWith({
                fragmentStore: MANIFEST_ID,
                status: OfflineConstants.OFFLINE_STATUS_CREATED,
                manifestId: MANIFEST_ID,
                url: `offline_indexeddb://${MANIFEST_ID}`,
                originalURL: MANIFEST_URL
            });
            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_CREATED);
            expect(download.getManifestUrl()).toBe(MANIFEST_URL);
            expect(download.getOfflineUrl()).toBe(`offline_indexeddb://${MANIFEST_ID}`);
        });

        it('ignores manifest events before it is called', () => {
            createUnderTest();

            eventBus.trigger(events.MANIFEST_UPDATED, { manifest: createManifest() });
            eventBus.trigger(events.ORIGINAL_MANIFEST_LOADED, { originalManifest: XML_MANIFEST });

            expect(adapter.updatePeriods).not.toHaveBeenCalled();
            expect(streams).toHaveLength(0);
        });
    });

    describe('initDownload', () => {
        it('loads the manifest and switches to downloading', async () => {
            const download = createUnderTest();
            await download.downloadFromUrl(MANIFEST_URL);

            download.initDownload();

            expect(manifestLoader.load).toHaveBeenCalledWith(MANIFEST_URL);
            expect(download.isDownloading()).toBe(true);
        });
    });

    describe('manifest updated', () => {
        it('ignores an update that carries an error', async () => {
            const manifest = createManifest();
            const download = createUnderTest();
            await download.downloadFromUrl(MANIFEST_URL);

            eventBus.trigger(events.MANIFEST_UPDATED, { manifest });
            eventBus.trigger(events.MANIFEST_UPDATED, {
                manifest: createManifest({ url: 'https://other.example.com/' }),
                error: new Error('failed')
            });
            eventBus.trigger(events.ORIGINAL_MANIFEST_LOADED, { originalManifest: XML_MANIFEST });

            expect(adapter.updatePeriods).toHaveBeenCalledWith(manifest);
        });

        it('ignores updates once the streams are composed', async () => {
            const download = await createComposedDownload();

            eventBus.trigger(events.MANIFEST_UPDATED, { manifest: createManifest({ url: 'https://other.example.com/' }) });
            download.startDownload([]);
            await flushPromises();

            expect(offlineStoreController.updateOfflineManifest).toHaveBeenCalledWith(
                expect.objectContaining({ originalURL: MANIFEST_URL })
            );
        });
    });

    describe('original manifest loaded', () => {
        it('composes one offline stream per stream info and announces the composition', async () => {
            streamsInfo = [{ id: 'p0' }, { id: 'p1' }];
            const manifest = createManifest();
            const onStreamsComposed = vi.fn();
            eventBus.on(events.STREAMS_COMPOSED, onStreamsComposed);

            await createComposedDownload(manifest);

            expect(adapter.updatePeriods).toHaveBeenCalledWith(manifest);
            expect(baseURLController.initialize).toHaveBeenCalledWith(manifest);
            expect(streams).toHaveLength(2);
            expect(streams[0].config).toEqual(expect.objectContaining({
                id: MANIFEST_ID,
                eventBus,
                events,
                adapter,
                baseURLController,
                offlineStoreController,
                constants: Constants,
                dashConstants: DashConstants,
                callbacks: {
                    started: expect.any(Function),
                    progression: expect.any(Function),
                    finished: expect.any(Function),
                    updateManifestNeeded: expect.any(Function)
                }
            }));
            expect(streams[0].initialize).toHaveBeenCalledWith(streamsInfo[0]);
            expect(streams[1].initialize).toHaveBeenCalledWith(streamsInfo[1]);
            expect(streams[0].getMediaInfos).toHaveBeenCalledOnce();
            expect(streams[1].getMediaInfos).toHaveBeenCalledOnce();
            expect(onStreamsComposed).toHaveBeenCalledOnce();
            expect(errHandler.error).not.toHaveBeenCalled();
        });

        it('handles only the first original manifest', async () => {
            await createComposedDownload();

            eventBus.trigger(events.ORIGINAL_MANIFEST_LOADED, { originalManifest: XML_MANIFEST });

            expect(streams).toHaveLength(1);
        });

        [
            {
                description: 'a dynamic manifest',
                manifest: { type: DashConstants.DYNAMIC, Period: [{}] },
                message: 'Cannot handle DYNAMIC manifest'
            },
            {
                description: 'a multi period manifest',
                manifest: { type: DashConstants.STATIC, Period: [{}, {}] },
                message: 'MultiPeriod manifest are not yet supported'
            }
        ].forEach(({ description, manifest, message }) => {
            it(`reports an offline error and composes no stream for ${description}`, async () => {
                const onStreamsComposed = vi.fn();
                eventBus.on(events.STREAMS_COMPOSED, onStreamsComposed);

                const download = await createComposedDownload(manifest);

                expectOfflineError(message);
                expect(debug.log.error).toBe(message);
                expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_ERROR);
                expect(adapter.updatePeriods).not.toHaveBeenCalled();
                expect(streams).toHaveLength(0);
                expect(onStreamsComposed).not.toHaveBeenCalled();
            });
        });

        it('reports an offline error when the manifest has no streams', async () => {
            streamsInfo = [];

            const download = await createComposedDownload();

            expectOfflineError('Cannot download - no streams');
            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_ERROR);
            expect(streams).toHaveLength(0);
        });

        it('reports an offline error when composing the streams throws', async () => {
            const failure = new Error('cannot update periods');
            adapter.updatePeriods.mockImplementation(() => {
                throw failure;
            });

            const download = await createComposedDownload();

            expectOfflineError('cannot update periods', { error: undefined });
            expect(debug.log.info).toBe(failure);
            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_ERROR);
            expect(streams).toHaveLength(0);
        });
    });

    describe('stream started callback', () => {
        it('stores the started status and dispatches OFFLINE_RECORD_STARTED', async () => {
            const onStarted = vi.fn();
            eventBus.on(events.OFFLINE_RECORD_STARTED, onStarted);
            const download = await createComposedDownload();

            streams[0].config.callbacks.started({ id: MANIFEST_ID });

            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_STARTED);
            expect(offlineStoreController.setDownloadingStatus)
                .toHaveBeenCalledWith(MANIFEST_ID, OfflineConstants.OFFLINE_STATUS_STARTED);
            expect(onStarted).not.toHaveBeenCalled();
            await flushPromises();
            expect(onStarted).toHaveBeenCalledWith(expect.objectContaining({
                id: MANIFEST_ID,
                message: 'Downloading started for this stream !'
            }));
        });

        it('ignores the callback of another download', async () => {
            const download = await createComposedDownload();

            streams[0].config.callbacks.started({ id: 42 });

            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_CREATED);
            expect(offlineStoreController.setDownloadingStatus).not.toHaveBeenCalled();
            expect(errHandler.error).not.toHaveBeenCalled();
        });

        [
            { description: 'the event carries an error', id: MANIFEST_ID, error: 'start failed' },
            { description: 'the download has no id', id: null, error: undefined }
        ].forEach(({ description, id, error }) => {
            it(`reports an offline error when ${description}`, async () => {
                const download = await createComposedDownload(createManifest(), { id });

                streams[0].config.callbacks.started({ id, error });

                expect(errHandler.error).toHaveBeenCalledWith({
                    code: OfflineErrors.OFFLINE_ERROR,
                    message: 'Cannot start download ',
                    data: { id, status: OfflineConstants.OFFLINE_STATUS_ERROR, error }
                });
                expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_ERROR);
                expect(offlineStoreController.setDownloadingStatus).not.toHaveBeenCalled();
            });
        });
    });

    describe('stream finished callback', () => {
        it('stores the finished status, dispatches OFFLINE_RECORD_FINISHED and resets the download', async () => {
            const onFinished = vi.fn();
            eventBus.on(events.OFFLINE_RECORD_FINISHED, onFinished);
            const download = await createComposedDownload();

            streams[0].config.callbacks.finished({ id: MANIFEST_ID });

            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_FINISHED);
            expect(offlineStoreController.setDownloadingStatus)
                .toHaveBeenCalledWith(MANIFEST_ID, OfflineConstants.OFFLINE_STATUS_FINISHED);
            expect(download.isDownloading()).toBe(true);
            await flushPromises();
            expect(onFinished).toHaveBeenCalledWith(expect.objectContaining({
                id: MANIFEST_ID,
                message: 'Downloading has been successfully completed for this stream !'
            }));
            expect(streams[0].reset).toHaveBeenCalledOnce();
            expect(download.isDownloading()).toBe(false);
        });

        it('ignores the callback of another download', async () => {
            const download = await createComposedDownload();

            streams[0].config.callbacks.finished({ id: 42 });

            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_CREATED);
            expect(offlineStoreController.setDownloadingStatus).not.toHaveBeenCalled();
        });

        [
            { description: 'the event carries an error', id: MANIFEST_ID, error: 'finish failed' },
            { description: 'the download has no id', id: null, error: undefined }
        ].forEach(({ description, id, error }) => {
            it(`reports an offline error when ${description}`, async () => {
                const download = await createComposedDownload(createManifest(), { id });

                streams[0].config.callbacks.finished({ id, error });

                expect(errHandler.error).toHaveBeenCalledWith({
                    code: OfflineErrors.OFFLINE_ERROR,
                    message: 'Error finishing download ',
                    data: { id, status: OfflineConstants.OFFLINE_STATUS_ERROR, error }
                });
                expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_ERROR);
                expect(download.isDownloading()).toBe(true);
            });
        });
    });

    describe('stream progression callback', () => {
        function createStreamRef(id) {
            return { getStreamInfo: () => ({ id }) };
        }

        it('waits until every stream reported progress before it computes and stores the progression', async () => {
            streamsInfo = [{ id: 'p0' }, { id: 'p1' }];
            const download = await createComposedDownload();
            const { progression } = streams[0].config.callbacks;

            progression(createStreamRef('p0'), 1, 4);

            expect(download.getDownloadProgression()).toBe(0);
            expect(offlineStoreController.getManifestById).not.toHaveBeenCalled();

            progression(createStreamRef('p1'), 3, 4);

            expect(download.getDownloadProgression()).toBe(50);
            expect(offlineStoreController.getManifestById).toHaveBeenCalledWith(MANIFEST_ID);
            await flushPromises();
            expect(offlineStoreController.updateOfflineManifest).toHaveBeenCalledWith(
                expect.objectContaining({ manifestId: MANIFEST_ID, progress: 0.5 })
            );
        });

        it('replaces the earlier progress of the same stream', async () => {
            const download = await createComposedDownload();
            const { progression } = streams[0].config.callbacks;

            progression(createStreamRef('p0'), 1, 4);
            progression(createStreamRef('p0'), 3, 4);

            expect(download.getDownloadProgression()).toBe(75);
        });
    });

    describe('startDownload', () => {
        const MEDIA_INFOS = [
            { type: 'video', bitrateList: [{ id: 'v1' }, { id: 'v2' }] },
            { type: 'audio', bitrateList: [{ id: 'a1' }] }
        ];
        const SELECTED = { video: ['v1', 'v2'], audio: ['a1'], text: [] };

        it('saves the selection, creates the fragment store, stores the offline manifest and starts the streams',
            async () => {
                storedItem = { manifestId: MANIFEST_ID };
                const download = await createComposedDownload();

                download.startDownload(MEDIA_INFOS);
                await flushPromises();

                expect(offlineStoreController.saveSelectedRepresentations).toHaveBeenCalledWith(MANIFEST_ID, SELECTED);
                expect(offlineStoreController.createFragmentStore).toHaveBeenCalledWith(MANIFEST_ID);
                expect(parserConfigs[0]).toEqual(expect.objectContaining({
                    manifestId: MANIFEST_ID,
                    allMediaInfos: SELECTED,
                    debug,
                    dashConstants: DashConstants,
                    constants: Constants
                }));
                expect(parser.parse).toHaveBeenCalledWith(XML_MANIFEST);
                expect(offlineStoreController.getManifestById).toHaveBeenCalledWith(MANIFEST_ID);
                expect(offlineStoreController.updateOfflineManifest).toHaveBeenCalledWith(expect.objectContaining({
                    originalURL: MANIFEST_URL,
                    originalManifest: XML_MANIFEST,
                    manifest: PARSED_OFFLINE_MANIFEST
                }));
                expect(streams[0].initializeAllMediasInfoList).toHaveBeenCalledWith(SELECTED);
            });

        it('runs the steps in order', async () => {
            const order = [];
            const record = (step) => () => {
                order.push(step);
                return Promise.resolve();
            };
            offlineStoreController.saveSelectedRepresentations.mockImplementation(record('save'));
            offlineStoreController.createFragmentStore.mockImplementation(record('fragmentStore'));
            offlineStoreController.updateOfflineManifest.mockImplementation(record('manifest'));
            const download = await createComposedDownload();
            streams[0].initializeAllMediasInfoList.mockImplementation(record('streams'));

            download.startDownload(MEDIA_INFOS);
            await flushPromises();

            expect(order).toEqual(['save', 'fragmentStore', 'manifest', 'streams']);
        });

        it('reports an offline error when a media info has an unknown type', async () => {
            const download = await createComposedDownload();

            download.startDownload([{ type: 'image', bitrateList: [{ id: 'i1' }] }]);

            expect(errHandler.error).toHaveBeenCalledWith(expect.objectContaining({
                code: OfflineErrors.OFFLINE_ERROR,
                data: { id: MANIFEST_ID, status: OfflineConstants.OFFLINE_STATUS_ERROR }
            }));
            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_ERROR);
            expect(offlineStoreController.saveSelectedRepresentations).not.toHaveBeenCalled();
        });

        [
            {
                description: 'the parser returns no manifest',
                parseResult: () => Promise.resolve(null),
                reason: 'falling parsing offline manifest'
            },
            {
                description: 'the parser fails',
                parseResult: () => Promise.reject('parser failure'),
                reason: 'parser failure'
            }
        ].forEach(({ description, parseResult, reason }) => {
            it(`rejects the offline manifest step without handling it when ${description}`, async () => {
                const { thenable, callbacks } = createRecordingThenable();
                offlineStoreController.saveSelectedRepresentations.mockReturnValue(thenable);
                parser.parse.mockImplementation(parseResult);
                const download = await createComposedDownload();

                download.startDownload(MEDIA_INFOS);
                const generateOfflineManifest = callbacks[1];

                await expect(generateOfflineManifest()).rejects.toBe(reason);
                expect(offlineStoreController.updateOfflineManifest).not.toHaveBeenCalled();
                // Current behaviour, not the intended one (#5275): the promise chain in startDownload has no rejection
                // handler, so a failing step is an unhandled rejection; no error is reported and the status stays.
                expect(thenable.then.mock.calls.every((args) => args.length === 1)).toBe(true);
                expect(errHandler.error).not.toHaveBeenCalled();
                expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_CREATED);
            });
        });
    });

    describe('stream update manifest needed callback', () => {
        async function createStartedDownload() {
            const download = await createComposedDownload();
            download.startDownload([{ type: 'video', bitrateList: [{ id: 'v1' }] }]);
            await flushPromises();
            parser.parse.mockClear();
            offlineStoreController.updateOfflineManifest.mockClear();
            offlineStoreController.getManifestById.mockClear();
            return download;
        }

        it('reparses the manifest with the representations, stores it and restarts the stream processors',
            async () => {
                streamsInfo = [{ id: 'p0' }, { id: 'p1' }];
                await createStartedDownload();
                const representations = [{ id: 'v1' }];

                streams[0].config.callbacks.updateManifestNeeded({ id: MANIFEST_ID, representations });
                await flushPromises();

                expect(parser.parse).toHaveBeenCalledWith(XML_MANIFEST, representations);
                expect(offlineStoreController.updateOfflineManifest).toHaveBeenCalledWith(
                    expect.objectContaining({ manifest: PARSED_OFFLINE_MANIFEST })
                );
                expect(streams[0].startOfflineStreamProcessors).toHaveBeenCalledOnce();
                expect(streams[1].startOfflineStreamProcessors).toHaveBeenCalledOnce();
            });

        [
            { description: 'the callback of another download', event: { id: 42, representations: [{ id: 'v1' }] } },
            { description: 'an empty representation list', event: { id: MANIFEST_ID, representations: [] } }
        ].forEach(({ description, event }) => {
            it(`does nothing for ${description}`, async () => {
                await createStartedDownload();

                streams[0].config.callbacks.updateManifestNeeded(event);
                await flushPromises();

                expect(parser.parse).not.toHaveBeenCalled();
                expect(streams[0].startOfflineStreamProcessors).not.toHaveBeenCalled();
            });
        });

        it('throws inside the parse promise when the parser returns no manifest', async () => {
            await createStartedDownload();
            const onFulfilled = [];
            const onRejected = [];
            parser.parse.mockReturnValue({
                then: (callback) => {
                    onFulfilled.push(callback);
                    return { catch: (callback) => onRejected.push(callback) };
                }
            });

            streams[0].config.callbacks.updateManifestNeeded({ id: MANIFEST_ID, representations: [{ id: 'v1' }] });

            // Current behaviour, not the intended one (#5275): the failure is thrown inside the promise chain and
            // rethrown by its catch handler, so it ends as an unhandled rejection instead of an offline error.
            expect(() => onFulfilled[0](null)).toThrow('falling parsing offline manifest');
            expect(() => onRejected[0]('parser failure')).toThrow('parser failure');
            expect(offlineStoreController.getManifestById).not.toHaveBeenCalled();
            expect(errHandler.error).not.toHaveBeenCalled();
        });
    });

    describe('stopDownload', () => {
        it('stops the stream processors, stores the stopped status and then dispatches OFFLINE_RECORD_STOPPED',
            async () => {
                const onStopped = vi.fn();
                eventBus.on(events.OFFLINE_RECORD_STOPPED, onStopped);
                const download = await createComposedDownload();

                download.stopDownload();

                expect(streams[0].stopOfflineStreamProcessors).toHaveBeenCalledOnce();
                expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_STOPPED);
                expect(offlineStoreController.setDownloadingStatus)
                    .toHaveBeenCalledWith(MANIFEST_ID, OfflineConstants.OFFLINE_STATUS_STOPPED);
                expect(download.isDownloading()).toBe(true);
                expect(onStopped).not.toHaveBeenCalled();
                await flushPromises();
                expect(onStopped).toHaveBeenCalledWith(expect.objectContaining({
                    id: MANIFEST_ID,
                    status: OfflineConstants.OFFLINE_STATUS_STOPPED,
                    message: 'Downloading has been stopped for this stream !'
                }));
                expect(download.isDownloading()).toBe(false);
            });

        it('drops the streams', async () => {
            const download = await createComposedDownload();

            download.stopDownload();
            download.resetDownload();

            expect(streams[0].reset).not.toHaveBeenCalled();
        });

        it('accepts manifest updates again after it stopped', async () => {
            const download = await createComposedDownload();
            download.stopDownload();

            eventBus.trigger(events.MANIFEST_UPDATED, { manifest: createManifest({ url: 'https://other.example.com/' }) });
            download.startDownload([]);
            await flushPromises();

            expect(offlineStoreController.updateOfflineManifest).toHaveBeenCalledWith(
                expect.objectContaining({ originalURL: 'https://other.example.com/' })
            );
        });

        [
            { description: 'the download is not running', initDownload: false, id: MANIFEST_ID },
            { description: 'the download has no id', initDownload: true, id: null }
        ].forEach(({ description, initDownload, id }) => {
            it(`does nothing when ${description}`, async () => {
                const download = createUnderTest({ id });
                await download.downloadFromUrl(MANIFEST_URL);
                if (initDownload) {
                    download.initDownload();
                }

                download.stopDownload();

                expect(offlineStoreController.setDownloadingStatus).not.toHaveBeenCalled();
                expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_CREATED);
            });
        });
    });

    describe('deleteDownload', () => {
        it('stops the running download', async () => {
            const download = await createComposedDownload();

            download.deleteDownload();

            expect(streams[0].stopOfflineStreamProcessors).toHaveBeenCalledOnce();
            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_STOPPED);
        });
    });

    describe('resumeDownload', () => {
        function createStoppedDownload() {
            const download = createUnderTest();
            download.setInitialState({
                url: `offline_indexeddb://${MANIFEST_ID}`,
                progress: 0.2,
                originalUrl: MANIFEST_URL,
                status: OfflineConstants.OFFLINE_STATUS_STOPPED
            });
            return download;
        }

        it('reparses the stored manifest, composes the streams and restarts them with the stored selection',
            async () => {
                const onStreamsComposed = vi.fn();
                eventBus.on(events.STREAMS_COMPOSED, onStreamsComposed);
                const download = createStoppedDownload();

                download.resumeDownload();

                expect(download.isDownloading()).toBe(true);
                expect(offlineStoreController.getManifestById).toHaveBeenCalledWith(MANIFEST_ID);
                await flushPromises();
                expect(dashParser.parse).toHaveBeenCalledWith(XML_MANIFEST);
                expect(adapter.updatePeriods).toHaveBeenCalledWith(createManifest({ url: 'parsed' }));
                expect(streams).toHaveLength(1);
                expect(onStreamsComposed).toHaveBeenCalledOnce();
                expect(offlineStoreController.createFragmentStore).toHaveBeenCalledWith(MANIFEST_ID);
                expect(streams[0].initializeAllMediasInfoList).toHaveBeenCalledWith(storedItem.selected);
            });

        it('creates the DASH parser with the debug module', async () => {
            createStoppedDownload().resumeDownload();
            await flushPromises();

            expect(dashParserConfigs).toEqual([{ debug }]);
        });

        it('does nothing while the download is running', async () => {
            const download = await createComposedDownload();

            download.resumeDownload();

            expect(offlineStoreController.getManifestById).not.toHaveBeenCalled();
        });

        it('does not stop a resumed download on an IndexedDB error', async () => {
            const download = createStoppedDownload();
            download.resumeDownload();
            await flushPromises();

            eventBus.trigger(events.ERROR, { error: { code: OfflineErrors.INDEXEDDB_QUOTA_EXCEED_ERROR } });

            // Current behaviour, not the intended one (#5275): only downloadFromUrl registers the ERROR handler, so a
            // download restored from storage and resumed keeps running when the storage quota is exceeded.
            expect(streams[0].stopOfflineStreamProcessors).not.toHaveBeenCalled();
            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_STOPPED);
        });
    });

    describe('IndexedDB errors', () => {
        [
            OfflineErrors.INDEXEDDB_QUOTA_EXCEED_ERROR,
            OfflineErrors.INDEXEDDB_INVALID_STATE_ERROR
        ].forEach((code) => {
            it(`stops the download on error code ${code}`, async () => {
                const download = await createComposedDownload();

                eventBus.trigger(events.ERROR, { error: { code } });

                expect(streams[0].stopOfflineStreamProcessors).toHaveBeenCalledOnce();
                expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_STOPPED);
            });
        });

        it('keeps downloading on other errors', async () => {
            const download = await createComposedDownload();

            eventBus.trigger(events.ERROR, { error: { code: OfflineErrors.INDEXEDDB_NOT_FOUND_ERROR } });

            expect(streams[0].stopOfflineStreamProcessors).not.toHaveBeenCalled();
            expect(download.getStatus()).toBe(OfflineConstants.OFFLINE_STATUS_CREATED);
        });
    });

    describe('resetDownload', () => {
        it('resets the streams and leaves the downloading state', async () => {
            streamsInfo = [{ id: 'p0' }, { id: 'p1' }];
            const download = await createComposedDownload();

            download.resetDownload();

            expect(streams[0].reset).toHaveBeenCalledOnce();
            expect(streams[1].reset).toHaveBeenCalledOnce();
            expect(download.isDownloading()).toBe(false);
        });

        it('unregisters the manifest listeners', async () => {
            const download = createUnderTest();
            await download.downloadFromUrl(MANIFEST_URL);

            download.resetDownload();
            eventBus.trigger(events.MANIFEST_UPDATED, { manifest: createManifest() });
            eventBus.trigger(events.ORIGINAL_MANIFEST_LOADED, { originalManifest: XML_MANIFEST });

            expect(adapter.updatePeriods).not.toHaveBeenCalled();
            expect(streams).toHaveLength(0);
        });

        it('ignores manifest updates after the reset', async () => {
            const download = createUnderTest();
            await download.downloadFromUrl(MANIFEST_URL);
            eventBus.trigger(events.MANIFEST_UPDATED, { manifest: createManifest() });

            download.resetDownload();
            eventBus.trigger(events.MANIFEST_UPDATED, { manifest: createManifest({ url: 'https://other.example.com/' }) });
            download.startDownload([]);
            await flushPromises();

            expect(offlineStoreController.updateOfflineManifest).toHaveBeenCalledWith(
                expect.objectContaining({ originalURL: MANIFEST_URL })
            );
        });

        it('keeps the IndexedDB error listener registered', async () => {
            const download = createUnderTest();
            await download.downloadFromUrl(MANIFEST_URL);
            download.resetDownload();
            download.resumeDownload();
            await flushPromises();

            eventBus.trigger(events.ERROR, { error: { code: OfflineErrors.INDEXEDDB_QUOTA_EXCEED_ERROR } });

            // Current behaviour, not the intended one (#5275): resetIndexedDBEvents calls eventBus.on instead of
            // eventBus.off, so a reset download still reacts to IndexedDB errors.
            expect(streams[0].stopOfflineStreamProcessors).toHaveBeenCalledOnce();
        });

        it('drops the offline manifest parser', async () => {
            const download = await createComposedDownload();
            download.startDownload([{ type: 'video', bitrateList: [{ id: 'v1' }] }]);
            await flushPromises();

            download.resetDownload();

            expect(() => streams[0].config.callbacks.updateManifestNeeded({
                id: MANIFEST_ID,
                representations: [{ id: 'v1' }]
            })).toThrow(TypeError);
        });
    });

    describe('reset', () => {
        it('resets the running download, the base URL controller and the manifest updater', async () => {
            const download = await createComposedDownload();

            download.reset();

            expect(streams[0].reset).toHaveBeenCalledOnce();
            expect(download.isDownloading()).toBe(false);
            expect(baseURLController.reset).toHaveBeenCalledOnce();
            expect(manifestUpdater.reset).toHaveBeenCalledOnce();
        });

        it('does not reset the streams of a download that is not running', async () => {
            const download = createUnderTest();
            await download.downloadFromUrl(MANIFEST_URL);
            eventBus.trigger(events.MANIFEST_UPDATED, { manifest: createManifest() });
            eventBus.trigger(events.ORIGINAL_MANIFEST_LOADED, { originalManifest: XML_MANIFEST });

            download.reset();

            expect(streams).toHaveLength(1);
            expect(streams[0].reset).not.toHaveBeenCalled();
            expect(baseURLController.reset).toHaveBeenCalledOnce();
            expect(manifestUpdater.reset).toHaveBeenCalledOnce();
        });
    });
});
