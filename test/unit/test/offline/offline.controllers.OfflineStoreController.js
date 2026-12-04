import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import OfflineStoreController from '../../../../src/offline/controllers/OfflineStoreController.js';
import OfflineErrors from '../../../../src/offline/errors/OfflineErrors.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';

describe('OfflineStoreController', () => {
    const MANIFEST = { manifestId: 3, manifest: '<MPD/>' };
    let context;
    let errHandler;
    let indexDBStore;

    function createUnderTest() {
        FactoryMaker.extend('IndexDBStore', () => indexDBStore, false, context);
        return OfflineStoreController(context).create({ errHandler });
    }

    function createDOMError(name) {
        return new DOMException('failed', name);
    }

    beforeEach(() => {
        context = {};
        errHandler = { error: vi.fn() };
        indexDBStore = {
            createFragmentStore: vi.fn(),
            storeFragment: vi.fn(),
            storeManifest: vi.fn(),
            updateManifest: vi.fn(),
            getManifestById: vi.fn(),
            saveSelectedRepresentations: vi.fn(),
            getCurrentHigherManifestId: vi.fn(),
            getAllManifests: vi.fn(),
            deleteDownloadById: vi.fn(),
            setDownloadingStatus: vi.fn(),
            setRepresentationCurrentState: vi.fn(),
            getRepresentationCurrentState: vi.fn()
        };
    });

    // Every asynchronous method delegates to the store method of the same purpose
    const DELEGATIONS = [
        { method: 'storeFragment', storeMethod: 'storeFragment', args: [3, 'video_0_1', new ArrayBuffer(4)] },
        { method: 'createOfflineManifest', storeMethod: 'storeManifest', args: [MANIFEST] },
        { method: 'updateOfflineManifest', storeMethod: 'updateManifest', args: [MANIFEST] },
        { method: 'getManifestById', storeMethod: 'getManifestById', args: [3] },
        { method: 'saveSelectedRepresentations', storeMethod: 'saveSelectedRepresentations', args: [3, { video: [] }] },
        { method: 'getCurrentHigherManifestId', storeMethod: 'getCurrentHigherManifestId', args: [] },
        { method: 'getAllManifests', storeMethod: 'getAllManifests', args: [] },
        { method: 'deleteDownloadById', storeMethod: 'deleteDownloadById', args: [3] },
        { method: 'setDownloadingStatus', storeMethod: 'setDownloadingStatus', args: [3, 'started'] },
        {
            method: 'setRepresentationCurrentState',
            storeMethod: 'setRepresentationCurrentState',
            args: [3, 'video_0', { index: 2, downloaded: 3 }]
        },
        { method: 'getRepresentationCurrentState', storeMethod: 'getRepresentationCurrentState', args: [3, 'video_0'] }
    ];

    DELEGATIONS.forEach(({ method, storeMethod, args }) => {
        describe(method, () => {
            it(`passes the arguments to IndexDBStore.${storeMethod} and resolves with its result`, async () => {
                indexDBStore[storeMethod].mockResolvedValue('result');
                const offlineStoreController = createUnderTest();

                const result = await offlineStoreController[method](...args);

                expect(indexDBStore[storeMethod]).toHaveBeenCalledWith(...args);
                expect(result).toBe('result');
                expect(errHandler.error).not.toHaveBeenCalled();
            });

            it('reports a failure of the store to the error handler and resolves with undefined', async () => {
                const error = createDOMError('QuotaExceededError');
                indexDBStore[storeMethod].mockRejectedValue(error);
                const offlineStoreController = createUnderTest();

                const result = await offlineStoreController[method](...args);

                expect(result).toBe(undefined);
                expect(errHandler.error).toHaveBeenCalledExactlyOnceWith({
                    code: OfflineErrors.INDEXEDDB_QUOTA_EXCEED_ERROR,
                    message: 'QuotaExceededError',
                    data: error
                });
            });
        });
    });

    describe('error mapping', () => {
        [
            { name: 'QuotaExceededError', code: OfflineErrors.INDEXEDDB_QUOTA_EXCEED_ERROR },
            { name: 'InvalidStateError', code: OfflineErrors.INDEXEDDB_INVALID_STATE_ERROR },
            { name: 'NotFoundError', code: OfflineErrors.INDEXEDDB_NOT_FOUND_ERROR },
            { name: 'VersionError', code: OfflineErrors.INDEXEDDB_VERSION_ERROR }
        ].forEach(({ name, code }) => {
            it(`reports a ${name} with code ${code}`, async () => {
                indexDBStore.getAllManifests.mockRejectedValue(createDOMError(name));
                const offlineStoreController = createUnderTest();

                await offlineStoreController.getAllManifests();

                expect(errHandler.error).toHaveBeenCalledWith(expect.objectContaining({ code, message: name }));
            });
        });

        it('reports an unmapped DOM error without a code', async () => {
            const error = createDOMError('AbortError');
            indexDBStore.getAllManifests.mockRejectedValue(error);
            const offlineStoreController = createUnderTest();

            await offlineStoreController.getAllManifests();

            // Current behaviour, not the intended one (#5280): errors without a mapping (here an AbortError, for which
            // INDEXEDDB_ABORT_ERROR exists) are reported with code undefined instead of a defined offline error code.
            expect(errHandler.error).toHaveBeenCalledWith({ code: undefined, message: 'AbortError', data: error });
        });

        it('reports a rejection with a plain string without code and message', async () => {
            indexDBStore.getManifestById.mockRejectedValue('Cannot found manifest with this manifestId : 3');
            const offlineStoreController = createUnderTest();

            await offlineStoreController.getManifestById(3);

            // Current behaviour, not the intended one (#5280): IndexDBStore rejects with strings, which have no name,
            // so the error is reported with code and message undefined and the string only in data.
            expect(errHandler.error).toHaveBeenCalledWith({
                code: undefined,
                message: undefined,
                data: 'Cannot found manifest with this manifestId : 3'
            });
        });

        it('does not report a rejection without a reason', async () => {
            indexDBStore.getAllManifests.mockRejectedValue(undefined);
            const offlineStoreController = createUnderTest();

            const result = await offlineStoreController.getAllManifests();

            expect(result).toBe(undefined);
            expect(errHandler.error).not.toHaveBeenCalled();
        });
    });

    it('delegates to IndexDBStore when created without config', async () => {
        indexDBStore.getAllManifests.mockResolvedValue({ manifests: [] });
        FactoryMaker.extend('IndexDBStore', () => indexDBStore, false, context);
        const offlineStoreController = OfflineStoreController(context).create();

        const result = await offlineStoreController.getAllManifests();

        expect(result).toEqual({ manifests: [] });
    });

    describe('createFragmentStore', () => {
        it('creates the fragment store in IndexDBStore', () => {
            const offlineStoreController = createUnderTest();

            offlineStoreController.createFragmentStore(3, 'store_3');

            expect(indexDBStore.createFragmentStore).toHaveBeenCalledWith(3, 'store_3');
        });

        it('reports an error thrown by IndexDBStore to the error handler', () => {
            const error = createDOMError('InvalidStateError');
            indexDBStore.createFragmentStore.mockImplementation(() => {
                throw error;
            });
            const offlineStoreController = createUnderTest();

            offlineStoreController.createFragmentStore(3);

            expect(errHandler.error).toHaveBeenCalledWith({
                code: OfflineErrors.INDEXEDDB_INVALID_STATE_ERROR,
                message: 'InvalidStateError',
                data: error
            });
        });
    });
});
