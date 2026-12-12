import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ManifestModel from '../../../../src/streaming/models/ManifestModel.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';

describe('ManifestModel', () => {
    let context;
    let onManifestLoaded;

    function createUnderTest() {
        return ManifestModel(context).getInstance();
    }

    beforeEach(() => {
        context = {};
        onManifestLoaded = vi.fn();
        EventBus(context).getInstance().on(Events.MANIFEST_LOADED, onManifestLoaded);
    });

    describe('getValue', () => {
        it('returns undefined before a manifest is set', () => {
            const manifestModel = createUnderTest();

            expect(manifestModel.getValue()).toBeUndefined();
        });
    });

    describe('setValue', () => {
        it('stores the manifest and dispatches MANIFEST_LOADED with it', () => {
            const manifestModel = createUnderTest();
            const manifest = { url: 'https://example.com/manifest.mpd' };

            manifestModel.setValue(manifest);

            expect(manifestModel.getValue()).toBe(manifest);
            expect(onManifestLoaded).toHaveBeenCalledOnce();
            expect(onManifestLoaded).toHaveBeenCalledWith(expect.objectContaining({ data: manifest }));
        });

        [null, undefined].forEach((value) => {
            it(`clears the manifest without dispatching MANIFEST_LOADED when the value is ${value}`, () => {
                const manifestModel = createUnderTest();
                manifestModel.setValue({ url: 'https://example.com/manifest.mpd' });
                onManifestLoaded.mockClear();

                manifestModel.setValue(value);

                expect(manifestModel.getValue()).toBe(value);
                expect(onManifestLoaded).not.toHaveBeenCalled();
            });
        });
    });
});
