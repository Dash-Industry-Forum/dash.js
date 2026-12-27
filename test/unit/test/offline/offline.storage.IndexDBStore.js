import { describe, it, beforeAll, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import localforage from 'localforage';
import { encode } from 'html-entities';
import IndexDBStore from '../../../../src/offline/storage/IndexDBStore.js';

// IndexDBStore uses real IndexedDB through localforage. Its database name is fixed, so every test redirects the
// localforage instances to a database of its own and deletes that database afterwards.
describe('IndexDBStore', () => {
    const MANIFEST_XML = '<MPD><BaseURL>offline_indexeddb://3/</BaseURL></MPD>';
    let context;
    let dbName;
    let realDropInstance;
    let createInstanceSpy;
    let dropInstanceSpy;

    function createUnderTest() {
        return IndexDBStore(context).getInstance();
    }

    function createManifest(manifestId, overrides = {}) {
        return { manifestId, manifest: encode(MANIFEST_XML), fragmentStore: manifestId, status: 'created', ...overrides };
    }

    // The localforage instance created for the given store name
    function getLocalforageInstance(storeName) {
        const index = createInstanceSpy.mock.calls.findIndex(([options]) => options.storeName === storeName);
        return createInstanceSpy.mock.results[index].value;
    }

    async function getStoredManifests() {
        const stored = await getLocalforageInstance('manifest').getItem('manifest');
        return stored.manifests;
    }

    async function storeManifests(store, manifests) {
        for (const manifest of manifests) {
            await store.storeManifest(manifest);
        }
    }

    beforeAll(async () => {
        // Until the default localforage instance is ready, it replaces its own methods once the driver is loaded,
        // which would also replace the spies set up below.
        await localforage.ready();
    });

    beforeEach(() => {
        context = {};
        dbName = `dash_offline_db_test_${crypto.randomUUID()}`;
        const realCreateInstance = localforage.createInstance.bind(localforage);
        // A localforage instance of the test database drops stores in it (and the database itself after the test)
        const testDb = realCreateInstance({ name: dbName });
        realDropInstance = (options) => testDb.dropInstance({ ...options, name: dbName });
        createInstanceSpy = vi.spyOn(localforage, 'createInstance')
            .mockImplementation((options) => realCreateInstance({ ...options, name: dbName }));
        dropInstanceSpy = vi.spyOn(localforage, 'dropInstance').mockImplementation(realDropInstance);
        vi.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(async () => {
        await realDropInstance({});
    });

    describe('setup', () => {
        it('creates the manifest store in the offline database', () => {
            createUnderTest();

            expect(createInstanceSpy).toHaveBeenCalledWith({
                driver: localforage.INDEXEDDB,
                name: 'dash_offline_db',
                version: 1.0,
                storeName: 'manifest'
            });
        });
    });

    describe('getAllManifests', () => {
        it('resolves with an empty manifest list when nothing is stored', async () => {
            const store = createUnderTest();

            const result = await store.getAllManifests();

            expect(result).toEqual({ manifests: [] });
        });

        it('resolves with all stored manifests', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1), createManifest(2)]);

            const result = await store.getAllManifests();

            expect(result).toEqual({ manifests: [createManifest(1), createManifest(2)] });
        });

        it('rejects with the error of the manifest store', async () => {
            const error = new Error('read failed');
            const store = createUnderTest();
            vi.spyOn(getLocalforageInstance('manifest'), 'getItem').mockRejectedValue(error);

            const result = store.getAllManifests();

            await expect(result).rejects.toBe(error);
        });
    });

    describe('getManifestById', () => {
        [
            { description: 'a numeric id', id: 2 },
            { description: 'a string id', id: '2' }
        ].forEach(({ description, id }) => {
            it(`resolves with the manifest with the decoded MPD for ${description}`, async () => {
                const store = createUnderTest();
                await storeManifests(store, [createManifest(1), createManifest(2, { status: 'started' })]);

                const result = await store.getManifestById(id);

                expect(result).toEqual({ ...createManifest(2, { status: 'started' }), manifest: MANIFEST_XML });
            });
        });

        it('rejects when no manifest has the id', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1)]);

            const result = store.getManifestById(9);

            await expect(result).rejects.toBe('Cannot found manifest with this manifestId : 9');
        });

        it('rejects with the error of the manifest store', async () => {
            const error = new Error('read failed');
            const store = createUnderTest();
            vi.spyOn(getLocalforageInstance('manifest'), 'getItem').mockRejectedValue(error);

            const result = store.getManifestById(1);

            await expect(result).rejects.toBe(error);
        });
    });

    describe('getCurrentHigherManifestId', () => {
        it('resolves with 0 when nothing is stored', async () => {
            const store = createUnderTest();

            const result = await store.getCurrentHigherManifestId();

            expect(result).toBe(0);
        });

        it('resolves with the highest stored manifest id', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(3), createManifest(10), createManifest(5)]);

            const result = await store.getCurrentHigherManifestId();

            expect(result).toBe(10);
        });

        it('rejects with the error of the manifest store', async () => {
            const error = new Error('read failed');
            const store = createUnderTest();
            vi.spyOn(getLocalforageInstance('manifest'), 'getItem').mockRejectedValue(error);

            const result = store.getCurrentHigherManifestId();

            await expect(result).rejects.toBe(error);
        });
    });

    describe('updateManifest', () => {
        it('replaces the stored manifest with the same id and keeps the others', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1), createManifest(2)]);

            await store.updateManifest(createManifest(2, { status: 'finished' }));

            expect(await getStoredManifests()).toEqual([createManifest(1), createManifest(2, { status: 'finished' })]);
        });

        it('rejects when the stored value has no manifest list', async () => {
            const store = createUnderTest();
            await getLocalforageInstance('manifest').setItem('manifest', {});

            const result = store.updateManifest(createManifest(1));

            await expect(result).rejects.toThrow('Any results found !');
        });
    });

    describe('setDownloadingStatus', () => {
        it('stores the new status of the manifest', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1)]);

            await store.setDownloadingStatus(1, 'started');

            expect((await getStoredManifests())[0].status).toBe('started');
        });

        it('rejects when the manifest cannot be written', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1)]);
            vi.spyOn(getLocalforageInstance('manifest'), 'setItem').mockRejectedValue(new Error('write failed'));

            const result = store.setDownloadingStatus(1, 'started');

            await expect(result).rejects.toBe('Cannot set status started for this stream !');
        });

        it('rejects when the manifest is not stored', async () => {
            const store = createUnderTest();

            const result = store.setDownloadingStatus(1, 'started');

            await expect(result).rejects.toBe('Cannot found manifest with this manifestId : 1');
        });

        it('decodes the stored MPD again on every read after an update', async () => {
            const xml = '<MPD><BaseURL>https://cdn.example.com/?a=1&amp;b=2</BaseURL></MPD>';
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1, { manifest: encode(xml) })]);

            await store.setDownloadingStatus(1, 'finished');
            const result = await store.getManifestById(1);

            // Current behaviour, not the intended one (#5277): getManifestById decodes the MPD in the item that the
            // update writes back, so the next read decodes it a second time and '&amp;' becomes a bare '&'
            // (invalid XML).
            expect(result.manifest).toBe('<MPD><BaseURL>https://cdn.example.com/?a=1&b=2</BaseURL></MPD>');
        });
    });

    describe('setRepresentationCurrentState', () => {
        it('stores the state of the representation and keeps the states of the others', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1, { state: { a1: { index: 4, downloaded: 5 } } })]);

            await store.setRepresentationCurrentState(1, 'v1', { index: 2, downloaded: 3 });

            expect((await getStoredManifests())[0].state).toEqual({
                a1: { index: 4, downloaded: 5 },
                v1: { index: 2, downloaded: 3 }
            });
        });

        it('replaces the stored state of the representation', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1, { state: { v1: { index: 4, downloaded: 5 } } })]);

            await store.setRepresentationCurrentState(1, 'v1', { index: 5, downloaded: 6 });

            expect((await getStoredManifests())[0].state).toEqual({ v1: { index: 5, downloaded: 6 } });
        });

        it('creates the state of a manifest that has none', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1)]);

            await store.setRepresentationCurrentState(1, 'v1', { index: 0, downloaded: 1 });

            expect((await getStoredManifests())[0].state).toEqual({ v1: { index: 0, downloaded: 1 } });
        });

        it('rejects when the manifest cannot be written', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1)]);
            vi.spyOn(getLocalforageInstance('manifest'), 'setItem').mockRejectedValue(new Error('write failed'));

            const result = store.setRepresentationCurrentState(1, 'v1', { index: 0, downloaded: 1 });

            await expect(result).rejects.toBe('Cannot set current index for represenation id v1');
        });

        it('rejects when the manifest is not stored', async () => {
            const store = createUnderTest();

            const result = store.setRepresentationCurrentState(1, 'v1', { index: 0, downloaded: 1 });

            await expect(result).rejects.toBe('Cannot found manifest with this manifestId : 1');
        });
    });

    describe('getRepresentationCurrentState', () => {
        [
            { description: 'the manifest has no state', overrides: {} },
            { description: 'the representation has no state', overrides: { state: { a1: { index: 4, downloaded: 5 } } } }
        ].forEach(({ description, overrides }) => {
            it(`resolves with the initial state when ${description}`, async () => {
                const store = createUnderTest();
                await storeManifests(store, [createManifest(1, overrides)]);

                const result = await store.getRepresentationCurrentState(1, 'v1');

                expect(result).toEqual({ index: -1, downloaded: 0 });
            });
        });

        it('resolves with the stored state of the representation', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1, { state: { v1: { index: 4, downloaded: 5 } } })]);

            const result = await store.getRepresentationCurrentState(1, 'v1');

            expect(result).toEqual({ index: 4, downloaded: 5 });
        });

        it('rejects when the manifest is not stored', async () => {
            const store = createUnderTest();

            const result = store.getRepresentationCurrentState(1, 'v1');

            await expect(result).rejects.toBe('Cannot found manifest with this manifestId : 1');
        });
    });

    describe('saveSelectedRepresentations', () => {
        it('replaces the selected representations of the manifest', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1, { selected: { audio: ['a1'] } })]);

            await store.saveSelectedRepresentations(1, { video: ['v1'] });

            expect((await getStoredManifests())[0].selected).toEqual({ video: ['v1'] });
        });

        it('rejects when the manifest cannot be written', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1)]);
            vi.spyOn(getLocalforageInstance('manifest'), 'setItem').mockRejectedValue(new Error('write failed'));

            const result = store.saveSelectedRepresentations(1, { video: ['v1'] });

            await expect(result).rejects.toBe('Cannot save selected representations');
        });

        it('rejects when the manifest is not stored', async () => {
            const store = createUnderTest();

            const result = store.saveSelectedRepresentations(1, { video: ['v1'] });

            await expect(result).rejects.toBe('Cannot found manifest with this manifestId : 1');
        });
    });

    describe('fragments', () => {
        it('stores a fragment and reads it back by its key', async () => {
            const data = new Uint8Array([1, 2, 3]).buffer;
            const store = createUnderTest();
            store.createFragmentStore(1);

            await store.storeFragment(1, 'v1_0', data);
            const result = await store.getFragmentByKey(1, 'v1_0');

            expect(new Uint8Array(result)).toEqual(new Uint8Array([1, 2, 3]));
        });

        it('creates the fragment store in the offline database only once', () => {
            const store = createUnderTest();

            store.createFragmentStore(1);
            store.createFragmentStore(1);

            const fragmentStoreCalls = createInstanceSpy.mock.calls.filter(([options]) => options.storeName === 1);
            expect(fragmentStoreCalls).toEqual([
                [{ driver: localforage.INDEXEDDB, name: 'dash_offline_db', version: 1.0, storeName: 1 }]
            ]);
        });

        it('resolves with null for an unknown key', async () => {
            const store = createUnderTest();
            store.createFragmentStore(1);

            const result = await store.getFragmentByKey(1, 'v1_9');

            expect(result).toBe(null);
        });

        [
            { method: 'getFragmentByKey', args: [1, 'v1_0'] },
            { method: 'storeFragment', args: [1, 'v1_0', new ArrayBuffer(1)] }
        ].forEach(({ method, args }) => {
            it(`${method} rejects when no fragment store exists for the manifest`, async () => {
                const store = createUnderTest();

                const result = store[method](...args);

                await expect(result).rejects.toThrow('No fragment store found for manifest 1');
            });
        });

        [
            { method: 'getFragmentByKey', storeMethod: 'getItem', args: [1, 'v1_0'] },
            { method: 'storeFragment', storeMethod: 'setItem', args: [1, 'v1_0', new ArrayBuffer(1)] }
        ].forEach(({ method, storeMethod, args }) => {
            it(`${method} rejects with the error of the fragment store`, async () => {
                const error = new Error('fragment store failed');
                const store = createUnderTest();
                store.createFragmentStore(1);
                vi.spyOn(getLocalforageInstance(1), storeMethod).mockRejectedValue(error);

                const result = store[method](...args);

                await expect(result).rejects.toBe(error);
            });
        });
    });

    describe('dropFragmentStore', () => {
        it('drops the fragment store and its fragments', async () => {
            const store = createUnderTest();
            store.createFragmentStore(1);
            await store.storeFragment(1, 'v1_0', new ArrayBuffer(1));

            store.dropFragmentStore(1);

            await expect(store.getFragmentByKey(1, 'v1_0')).resolves.toBeInstanceOf(ArrayBuffer);
            await dropInstanceSpy.mock.results[0].value;
            await expect(store.getFragmentByKey(1, 'v1_0')).rejects.toThrow('No fragment store found for manifest 1');
            store.createFragmentStore(1);
            await expect(store.getFragmentByKey(1, 'v1_0')).resolves.toBe(null);
        });

        it('keeps the fragment store and logs the error when dropping fails', async () => {
            const store = createUnderTest();
            store.createFragmentStore(1);
            dropInstanceSpy.mockRejectedValueOnce('drop failed');

            store.dropFragmentStore(1);
            await vi.waitFor(() => expect(console.log).toHaveBeenCalledWith('dropFragmentStore failed drop failed'));

            await expect(store.getFragmentByKey(1, 'v1_0')).resolves.toBe(null);
        });
    });

    describe('deleteDownloadById', () => {
        it('resolves without deleting anything when no manifest was ever stored', async () => {
            const store = createUnderTest();

            const result = await store.deleteDownloadById(1);

            expect(result).toBe('Nothing to delete !');
            expect(dropInstanceSpy).not.toHaveBeenCalled();
        });

        [
            { description: 'a numeric id', id: 2 },
            { description: 'a string id', id: '2' }
        ].forEach(({ description, id }) => {
            it(`deletes the manifest and its fragments for ${description}`, async () => {
                const store = createUnderTest();
                await storeManifests(store, [createManifest(1), createManifest(2)]);
                store.createFragmentStore(2);
                await store.storeFragment(2, 'v1_0', new ArrayBuffer(1));

                const result = await store.deleteDownloadById(id);

                expect(result).toBe('This stream has been successfull removed !');
                expect(await getStoredManifests()).toEqual([createManifest(1)]);
                await expect(store.getFragmentByKey(2, 'v1_0')).rejects.toThrow('No fragment store found');
                store.createFragmentStore(2);
                await expect(store.getFragmentByKey(2, 'v1_0')).resolves.toBe(null);
            });
        });

        it('rejects when the manifest list cannot be written', async () => {
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1)]);
            vi.spyOn(getLocalforageInstance('manifest'), 'setItem').mockRejectedValue(new Error('write failed'));

            const result = store.deleteDownloadById(1);

            await expect(result).rejects.toBe('An error occured when trying to delete this manifest');
        });

        it('rejects and keeps the manifest when the fragment store cannot be dropped', async () => {
            const error = new Error('drop failed');
            const store = createUnderTest();
            await storeManifests(store, [createManifest(1)]);
            dropInstanceSpy.mockRejectedValueOnce(error);

            const result = store.deleteDownloadById(1);

            await expect(result).rejects.toBe(error);
            expect(console.log).toHaveBeenCalledWith(error);
            expect(await getStoredManifests()).toEqual([createManifest(1)]);
        });

        it('rejects with the error of the manifest store', async () => {
            const error = new Error('read failed');
            const store = createUnderTest();
            vi.spyOn(getLocalforageInstance('manifest'), 'getItem').mockRejectedValue(error);

            const result = store.deleteDownloadById(1);

            await expect(result).rejects.toBe(error);
        });
    });

    describe('dropAll', () => {
        it('clears the default store of the offline database', async () => {
            const key = `dropAll_${dbName}`;
            await localforage.setItem(key, 'value');
            const store = createUnderTest();

            const result = await store.dropAll();

            expect(result).toBe(undefined);
            expect(await localforage.getItem(key)).toBe(null);
        });

        it('rejects with the error of localforage', async () => {
            const error = new Error('clear failed');
            vi.spyOn(localforage, 'clear').mockRejectedValue(error);
            const store = createUnderTest();

            const result = store.dropAll();

            await expect(result).rejects.toBe(error);
        });
    });
});
