import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import OfflineController from '../../../../src/offline/controllers/OfflineController.js';
import OfflineConstants from '../../../../src/offline/constants/OfflineConstants.js';
import OfflineErrors from '../../../../src/offline/errors/OfflineErrors.js';
import OfflineEvents from '../../../../src/offline/events/OfflineEvents.js';
import OfflineRecord from '../../../../src/offline/vo/OfflineDownloadVo.js';
import OfflineUrlUtils from '../../../../src/offline/utils/OfflineUrlUtils.js';
import IndexDBOfflineLoader from '../../../../src/offline/net/IndexDBOfflineLoader.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('OfflineController', () => {
    const NOW = 1700000000000;
    const MANIFEST_URL = 'https://cdn.example.com/content/manifest.mpd';
    const events = Object.assign({}, Events, OfflineEvents);

    let context;
    let config;
    let eventBus;
    let debug;
    let offlineStoreController;
    let storeConfigs;
    let downloads;
    let downloadFromUrlImpl;

    function createDownloadStub(downloadConfig) {
        const download = {
            config: downloadConfig,
            getId: vi.fn(() => downloadConfig.id),
            setInitialState: vi.fn(),
            downloadFromUrl: vi.fn(() => downloadFromUrlImpl()),
            initDownload: vi.fn(),
            isDownloading: vi.fn(() => false),
            deleteDownload: vi.fn(),
            startDownload: vi.fn(),
            stopDownload: vi.fn(),
            resumeDownload: vi.fn(),
            resetDownload: vi.fn(),
            getDownloadProgression: vi.fn(() => 42),
            getOfflineUrl: vi.fn(() => `offline_indexeddb://${downloadConfig.id}`),
            getManifestUrl: vi.fn(() => MANIFEST_URL),
            getStatus: vi.fn(() => OfflineConstants.OFFLINE_STATUS_STARTED)
        };
        downloads.push(download);
        return download;
    }

    function createUnderTest(overrides = {}) {
        return OfflineController(context).create({ ...config, ...overrides });
    }

    function storeRecord(manifestId, status) {
        return {
            manifestId,
            status,
            url: `offline_indexeddb://${manifestId}`,
            progress: 0.5,
            originalURL: MANIFEST_URL
        };
    }

    async function createControllerWithRecords(records) {
        offlineStoreController.getAllManifests.mockResolvedValue({ manifests: records });
        const offlineController = createUnderTest();
        await offlineController.loadRecordsFromStorage();
        return offlineController;
    }

    function flushPromises() {
        return new Promise((resolve) => setTimeout(resolve, 0));
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        debug = new DebugMock();
        downloads = [];
        downloadFromUrlImpl = () => Promise.resolve();
        storeConfigs = [];
        offlineStoreController = {
            getAllManifests: vi.fn(() => Promise.resolve({ manifests: [] })),
            deleteDownloadById: vi.fn(() => Promise.resolve())
        };
        config = {
            errHandler: { error: vi.fn() },
            events,
            errors: OfflineErrors,
            settings: { name: 'settings' },
            eventBus,
            debug,
            manifestLoader: { name: 'manifestLoader' },
            manifestModel: { name: 'manifestModel' },
            mediaPlayerModel: { name: 'mediaPlayerModel' },
            abrController: { name: 'abrController' },
            playbackController: { name: 'playbackController' },
            dashMetrics: { name: 'dashMetrics' },
            timelineConverter: { name: 'timelineConverter' },
            segmentBaseController: { name: 'segmentBaseController' },
            adapter: { name: 'adapter' },
            manifestUpdater: { name: 'manifestUpdater' },
            baseURLController: { name: 'baseURLController' },
            schemeLoaderFactory: { registerLoader: vi.fn(), unregisterLoader: vi.fn() },
            constants: { name: 'constants' },
            dashConstants: { name: 'dashConstants' },
            urlUtils: { registerUrlRegex: vi.fn() }
        };

        FactoryMaker.extend('OfflineStoreController', (storeConfig) => {
            storeConfigs.push(storeConfig);
            return offlineStoreController;
        }, false, context);
        FactoryMaker.extend('OfflineDownload', createDownloadStub, false, context);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('factory', () => {
        it('exposes the offline events and errors and is registered under its name', () => {
            expect(OfflineController.events).toBe(OfflineEvents);
            expect(OfflineController.errors).toBe(OfflineErrors);
            expect(FactoryMaker.getClassFactoryByName('OfflineController')).toBe(OfflineController);
        });
    });

    describe('create', () => {
        it('creates the store controller and registers the offline URL handling and loader', () => {
            createUnderTest();

            expect(storeConfigs).toEqual([{ eventBus, errHandler: config.errHandler }]);
            expect(config.urlUtils.registerUrlRegex).toHaveBeenCalledWith(
                OfflineConstants.OFFLINE_URL_REGEX,
                OfflineUrlUtils(context).getInstance()
            );
            expect(config.schemeLoaderFactory.registerLoader)
                .toHaveBeenCalledWith(OfflineConstants.OFFLINE_SCHEME, IndexDBOfflineLoader);
        });

        it('starts without records', () => {
            const offlineController = createUnderTest();

            expect(offlineController.getAllRecords()).toEqual([]);
        });
    });

    describe('loadRecordsFromStorage', () => {
        it('creates a download per stored manifest with its stored state', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_FINISHED),
                storeRecord(2, OfflineConstants.OFFLINE_STATUS_ERROR)
            ]);

            expect(downloads.map((download) => download.config.id)).toEqual([1, 2]);
            expect(downloads[0].setInitialState).toHaveBeenCalledWith({
                url: 'offline_indexeddb://1',
                progress: 0.5,
                originalUrl: MANIFEST_URL,
                status: OfflineConstants.OFFLINE_STATUS_FINISHED
            });
            expect(downloads[1].setInitialState).toHaveBeenCalledWith(
                expect.objectContaining({ status: OfflineConstants.OFFLINE_STATUS_ERROR })
            );
            expect(offlineController.getAllRecords()).toHaveLength(2);
        });

        it('restores a download that was started as stopped', async () => {
            await createControllerWithRecords([storeRecord(1, OfflineConstants.OFFLINE_STATUS_STARTED)]);

            expect(downloads[0].setInitialState).toHaveBeenCalledWith(
                expect.objectContaining({ status: OfflineConstants.OFFLINE_STATUS_STOPPED })
            );
        });

        it('creates one download for a manifest id that is stored twice', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_FINISHED),
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_STOPPED)
            ]);

            expect(downloads).toHaveLength(1);
            expect(downloads[0].setInitialState).toHaveBeenCalledOnce();
            expect(offlineController.getAllRecords()).toHaveLength(1);
        });

        it('does not create a second download for an id that is already loaded', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_FINISHED)
            ]);

            await offlineController.loadRecordsFromStorage();

            expect(downloads).toHaveLength(1);
        });

        it('passes its dependencies and the store controller to the downloads', async () => {
            await createControllerWithRecords([storeRecord(1, OfflineConstants.OFFLINE_STATUS_FINISHED)]);

            expect(downloads[0].config).toEqual({
                id: 1,
                eventBus,
                events,
                errors: OfflineErrors,
                settings: config.settings,
                manifestLoader: config.manifestLoader,
                manifestModel: config.manifestModel,
                mediaPlayerModel: config.mediaPlayerModel,
                manifestUpdater: config.manifestUpdater,
                baseURLController: config.baseURLController,
                abrController: config.abrController,
                playbackController: config.playbackController,
                adapter: config.adapter,
                dashMetrics: config.dashMetrics,
                timelineConverter: config.timelineConverter,
                errHandler: config.errHandler,
                segmentBaseController: config.segmentBaseController,
                offlineStoreController,
                debug,
                constants: config.constants,
                dashConstants: config.dashConstants,
                urlUtils: config.urlUtils
            });
        });

        it('rejects and logs when the store cannot be read', async () => {
            offlineStoreController.getAllManifests.mockRejectedValue('store failure');
            const offlineController = createUnderTest();

            await expect(offlineController.loadRecordsFromStorage()).rejects.toBe('store failure');

            expect(debug.log.error).toBe('Failed to load downloads store failure');
            expect(offlineController.getAllRecords()).toEqual([]);
        });
    });

    describe('getAllRecords', () => {
        it('returns a record built from each download', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_FINISHED)
            ]);

            const records = offlineController.getAllRecords();

            expect(records[0]).toBeInstanceOf(OfflineRecord);
            expect(records[0]).toEqual({
                id: 1,
                progress: 42,
                url: 'offline_indexeddb://1',
                originalUrl: MANIFEST_URL,
                status: OfflineConstants.OFFLINE_STATUS_STARTED
            });
        });
    });

    describe('createRecord', () => {
        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(NOW);
        });

        it('downloads the manifest, initializes the download and resolves with the new id', async () => {
            const offlineController = createUnderTest();

            const id = await offlineController.createRecord(MANIFEST_URL);

            expect(id).toBe(NOW);
            expect(downloads).toHaveLength(1);
            expect(downloads[0].config.id).toBe(NOW);
            expect(downloads[0].downloadFromUrl).toHaveBeenCalledWith(MANIFEST_URL);
            expect(downloads[0].initDownload).toHaveBeenCalledOnce();
            expect(offlineController.getAllRecords().map((record) => record.id)).toEqual([NOW]);
        });

        it('removes the download, logs and rejects when the manifest cannot be stored', async () => {
            downloadFromUrlImpl = () => Promise.reject('download failure');
            const offlineController = createUnderTest();

            await expect(offlineController.createRecord(MANIFEST_URL)).rejects.toBe('download failure');

            expect(debug.log.error).toBe('Failed to download download failure');
            expect(downloads[0].initDownload).not.toHaveBeenCalled();
            expect(downloads[0].deleteDownload).toHaveBeenCalledOnce();
            expect(offlineController.getAllRecords()).toEqual([]);
        });

        it('reuses the download of a record created in the same millisecond', async () => {
            const offlineController = createUnderTest();

            const firstId = await offlineController.createRecord(MANIFEST_URL);
            const secondId = await offlineController.createRecord('https://cdn.example.com/other.mpd');

            // Current behaviour, not the intended one (#5279): record ids are timestamps, so two records created in the
            // same millisecond share one id and one download, and the second manifest overwrites the first.
            expect(secondId).toBe(firstId);
            expect(downloads).toHaveLength(1);
            expect(downloads[0].downloadFromUrl).toHaveBeenCalledTimes(2);
            expect(offlineController.getAllRecords()).toHaveLength(1);
        });
    });

    describe('record commands', () => {
        [
            { method: 'startRecord', args: [['mediaInfo']], downloadMethod: 'startDownload' },
            { method: 'stopRecord', args: [], downloadMethod: 'stopDownload' },
            { method: 'resumeRecord', args: [], downloadMethod: 'resumeDownload' }
        ].forEach(({ method, args, downloadMethod }) => {
            it(`${method} calls ${downloadMethod} on the download with the id`, async () => {
                const offlineController = await createControllerWithRecords([
                    storeRecord(1, OfflineConstants.OFFLINE_STATUS_STOPPED),
                    storeRecord(2, OfflineConstants.OFFLINE_STATUS_STOPPED)
                ]);

                offlineController[method](2, ...args);

                expect(downloads[0][downloadMethod]).not.toHaveBeenCalled();
                expect(downloads[1][downloadMethod]).toHaveBeenCalledWith(...args);
            });

            it(`${method} does nothing for an unknown id`, async () => {
                const offlineController = await createControllerWithRecords([
                    storeRecord(1, OfflineConstants.OFFLINE_STATUS_STOPPED)
                ]);

                offlineController[method](99, ...args);

                expect(downloads[0][downloadMethod]).not.toHaveBeenCalled();
            });
        });
    });

    describe('getRecordProgression', () => {
        it('returns the progression of the download with the id', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_STOPPED)
            ]);

            expect(offlineController.getRecordProgression(1)).toBe(42);
        });

        it('returns 0 for an unknown id', () => {
            const offlineController = createUnderTest();

            expect(offlineController.getRecordProgression(99)).toBe(0);
        });
    });

    describe('deleteRecord', () => {
        it('deletes the stored data of an unknown id', async () => {
            const offlineController = createUnderTest();

            await offlineController.deleteRecord(99);

            expect(offlineStoreController.deleteDownloadById).toHaveBeenCalledOnce();
            expect(offlineStoreController.deleteDownloadById).toHaveBeenCalledWith(99);
        });

        it('deletes and removes a download that is not running', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_STOPPED),
                storeRecord(2, OfflineConstants.OFFLINE_STATUS_STOPPED)
            ]);

            await offlineController.deleteRecord(1);

            expect(downloads[0].deleteDownload).toHaveBeenCalledOnce();
            expect(downloads[1].deleteDownload).not.toHaveBeenCalled();
            expect(offlineStoreController.deleteDownloadById).toHaveBeenCalledOnce();
            expect(offlineStoreController.deleteDownloadById).toHaveBeenCalledWith(1);
            expect(offlineController.getAllRecords().map((record) => record.id)).toEqual([2]);
        });

        it('waits for a running download to stop before it resolves', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_STOPPED)
            ]);
            downloads[0].isDownloading.mockReturnValue(true);
            const onDeleted = vi.fn();

            offlineController.deleteRecord(1).then(onDeleted);
            await flushPromises();

            expect(downloads[0].deleteDownload).toHaveBeenCalledOnce();
            expect(offlineController.getAllRecords()).toEqual([]);
            expect(offlineStoreController.deleteDownloadById).not.toHaveBeenCalled();
            expect(onDeleted).not.toHaveBeenCalled();

            eventBus.trigger(events.OFFLINE_RECORD_STOPPED, { id: 1 });
            await flushPromises();

            expect(onDeleted).toHaveBeenCalledOnce();
            // Current behaviour, not the intended one (#5279): the stored data is deleted twice, once by the stop
            // handler and once more by deleteRecord.
            expect(offlineStoreController.deleteDownloadById).toHaveBeenCalledTimes(2);
            expect(offlineStoreController.deleteDownloadById).toHaveBeenNthCalledWith(1, 1);
            expect(offlineStoreController.deleteDownloadById).toHaveBeenNthCalledWith(2, 1);
        });

        it('stops listening for stopped downloads once the running download stopped', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_STOPPED)
            ]);
            downloads[0].isDownloading.mockReturnValue(true);
            const deletion = offlineController.deleteRecord(1);
            eventBus.trigger(events.OFFLINE_RECORD_STOPPED, { id: 1 });
            await deletion;
            offlineStoreController.deleteDownloadById.mockClear();

            eventBus.trigger(events.OFFLINE_RECORD_STOPPED, { id: 1 });
            await flushPromises();

            expect(offlineStoreController.deleteDownloadById).not.toHaveBeenCalled();
        });

        it('deletes a running download when any download reports that it stopped', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_STOPPED),
                storeRecord(2, OfflineConstants.OFFLINE_STATUS_STOPPED)
            ]);
            downloads[0].isDownloading.mockReturnValue(true);
            offlineController.deleteRecord(1);

            eventBus.trigger(events.OFFLINE_RECORD_STOPPED, { id: 2 });

            // Current behaviour, not the intended one (#5279): the stop handler does not check the id of the event, so
            // the stop of another download deletes the stored data of this one before it has stopped.
            expect(offlineStoreController.deleteDownloadById).toHaveBeenCalledWith(1);
        });

        it('rejects when deleting the stored data of a stopped download fails', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_STOPPED)
            ]);
            downloads[0].isDownloading.mockReturnValue(true);
            offlineStoreController.deleteDownloadById.mockRejectedValue('delete failure');
            const deletion = offlineController.deleteRecord(1);

            eventBus.trigger(events.OFFLINE_RECORD_STOPPED, { id: 1 });

            await expect(deletion).rejects.toBe('delete failure');
            expect(offlineStoreController.deleteDownloadById).toHaveBeenCalledOnce();
        });
    });

    describe('resetRecords', () => {
        it('resets every download', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_STOPPED),
                storeRecord(2, OfflineConstants.OFFLINE_STATUS_STOPPED)
            ]);

            offlineController.resetRecords();

            expect(downloads[0].resetDownload).toHaveBeenCalledOnce();
            expect(downloads[1].resetDownload).toHaveBeenCalledOnce();
        });
    });

    describe('reset', () => {
        it('resets every download and unregisters the offline loader', async () => {
            const offlineController = await createControllerWithRecords([
                storeRecord(1, OfflineConstants.OFFLINE_STATUS_STOPPED)
            ]);

            offlineController.reset();

            expect(downloads[0].resetDownload).toHaveBeenCalledOnce();
            expect(config.schemeLoaderFactory.unregisterLoader).toHaveBeenCalledWith(OfflineConstants.OFFLINE_SCHEME);
        });
    });
});
