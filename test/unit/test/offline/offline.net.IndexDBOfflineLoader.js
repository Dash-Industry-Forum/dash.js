import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import IndexDBOfflineLoader from '../../../../src/offline/net/IndexDBOfflineLoader.js';
import OfflineUrlUtils from '../../../../src/offline/utils/OfflineUrlUtils.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';

describe('IndexDBOfflineLoader', () => {
    let context;
    let indexDBStore;

    function createUnderTest() {
        FactoryMaker.extend('IndexDBStore', () => indexDBStore, false, context);
        return IndexDBOfflineLoader(context).create({
            urlUtils: OfflineUrlUtils(context).getInstance(),
            constants: Constants,
            dashConstants: DashConstants
        });
    }

    // Loads the request and resolves with the name and the arguments of the first callback the loader calls
    function load(loader, request) {
        return new Promise((resolve) => {
            loader.load({
                request,
                success: (...args) => resolve({ callback: 'success', args }),
                error: (...args) => resolve({ callback: 'error', args })
            });
        });
    }

    async function flushPromises() {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }

    beforeEach(() => {
        context = {};
        indexDBStore = {
            getFragmentByKey: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
            getManifestById: vi.fn().mockResolvedValue({ manifest: '<MPD/>', fragmentStore: 12 }),
            createFragmentStore: vi.fn()
        };
    });

    describe('load of a segment', () => {
        [Constants.AUDIO, Constants.VIDEO, Constants.TEXT, Constants.MUXED, Constants.IMAGE].forEach((mediaType) => {
            it(`returns the stored ${mediaType} media segment as ArrayBuffer`, async () => {
                const fragment = new ArrayBuffer(8);
                indexDBStore.getFragmentByKey.mockResolvedValue(fragment);
                const loader = createUnderTest();
                const url = 'offline_indexeddb://12/rep_1';
                const request = { url, mediaType, type: 'MediaSegment', representationId: 'rep', index: 4 };

                const result = await load(loader, request);

                expect(indexDBStore.getFragmentByKey).toHaveBeenCalledWith('12', 'rep_4');
                expect(result).toEqual({ callback: 'success', args: [fragment, null, url, Constants.ARRAY_BUFFER] });
            });
        });

        it('reads the initialization segment from the key <representationId>_init', async () => {
            const loader = createUnderTest();
            const request = {
                url: 'offline_indexeddb://12/rep_init',
                mediaType: Constants.VIDEO,
                type: 'InitializationSegment',
                representationId: 'rep',
                index: NaN
            };

            await load(loader, request);

            expect(indexDBStore.getFragmentByKey).toHaveBeenCalledWith('12', 'rep_init');
        });

        it('calls the error callback with the store error when the fragment cannot be read', async () => {
            const error = new Error('No fragment store found for manifest 12');
            indexDBStore.getFragmentByKey.mockRejectedValue(error);
            const loader = createUnderTest();
            const request = { url: 'offline_indexeddb://12/rep_1', mediaType: Constants.VIDEO, representationId: 'rep' };

            const result = await load(loader, request);

            // Current behaviour, not the intended one (#5280): the error is passed in place of the request, so callers
            // that expect (request, statusText, errorText), like FragmentLoader, lose the error text.
            expect(result).toEqual({ callback: 'error', args: [error] });
        });
    });

    describe('load of a manifest', () => {
        it('opens the fragment store of the manifest and returns the stored manifest as XML', async () => {
            const loader = createUnderTest();
            const url = 'offline_indexeddb://12';
            const request = { url, type: DashConstants.MPD };

            const result = await load(loader, request);

            expect(indexDBStore.getManifestById).toHaveBeenCalledWith('12');
            expect(indexDBStore.createFragmentStore).toHaveBeenCalledWith(12);
            expect(result).toEqual({ callback: 'success', args: ['<MPD/>', null, url, Constants.XML] });
        });

        it('calls the error callback with status 404 when the manifest is not stored', async () => {
            indexDBStore.getManifestById.mockRejectedValue('Cannot found manifest with this manifestId : 12');
            const loader = createUnderTest();
            const request = { url: 'offline_indexeddb://12', type: DashConstants.MPD };

            const result = await load(loader, request);

            expect(indexDBStore.createFragmentStore).not.toHaveBeenCalled();
            expect(result).toEqual({
                callback: 'error',
                args: [request, 404, 'Cannot found manifest with this manifestId : 12']
            });
        });
    });

    describe('load of an invalid request', () => {
        it('calls the error callback when the manifest id in the URL is not a number', async () => {
            const loader = createUnderTest();
            const request = { url: 'offline_indexeddb://abc/rep_1', mediaType: Constants.VIDEO };

            const result = await load(loader, request);

            expect(indexDBStore.getFragmentByKey).not.toHaveBeenCalled();
            expect(result).toEqual({ callback: 'error', args: [request, null, 'MediaType can not be found'] });
        });

        it('calls no callback for a request that is neither a known media type nor a manifest', async () => {
            const success = vi.fn();
            const error = vi.fn();
            const loader = createUnderTest();

            loader.load({ request: { url: 'offline_indexeddb://12/x', mediaType: 'other' }, success, error });
            await flushPromises();

            // Current behaviour, not the intended one (#5280): the request is neither answered nor rejected, so the
            // caller waits forever.
            expect(success).not.toHaveBeenCalled();
            expect(error).not.toHaveBeenCalled();
            expect(indexDBStore.getFragmentByKey).not.toHaveBeenCalled();
            expect(indexDBStore.getManifestById).not.toHaveBeenCalled();
        });

        it('ignores a load without request', async () => {
            const success = vi.fn();
            const error = vi.fn();
            const loader = createUnderTest();

            loader.load({ success, error });
            await flushPromises();

            expect(success).not.toHaveBeenCalled();
            expect(error).not.toHaveBeenCalled();
        });
    });

    describe('abort', () => {
        it('does not call the store', () => {
            const loader = createUnderTest();

            loader.abort();

            expect(indexDBStore.getFragmentByKey).not.toHaveBeenCalled();
            expect(indexDBStore.getManifestById).not.toHaveBeenCalled();
        });
    });

    it('can be created without config', () => {
        FactoryMaker.extend('IndexDBStore', () => indexDBStore, false, context);

        const loader = IndexDBOfflineLoader(context).create();

        expect(Object.keys(loader)).toEqual(expect.arrayContaining(['load', 'abort']));
    });
});
