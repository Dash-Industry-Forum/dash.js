import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import URLLoader from '../../../../src/streaming/net/URLLoader.js';
import SchemeLoaderFactory from '../../../../src/streaming/net/SchemeLoaderFactory.js';
import Errors from '../../../../src/core/errors/Errors.js';

describe('URLLoader', () => {
    let context;
    let customLoader;
    let otherLoader;
    let customLoaderFactory;
    let otherLoaderFactory;
    let urlLoader;

    // A loader class factory as FactoryMaker builds it: factory(context).create(cfg)
    function loaderFactoryFor(loader) {
        const create = vi.fn(() => loader);
        return Object.assign(vi.fn(() => ({ create })), { create });
    }

    function createLoader() {
        return { load: vi.fn(), abort: vi.fn(), reset: vi.fn(), resetInitialSettings: vi.fn() };
    }

    beforeEach(() => {
        context = {};
        customLoader = createLoader();
        otherLoader = createLoader();
        customLoaderFactory = loaderFactoryFor(customLoader);
        otherLoaderFactory = loaderFactoryFor(otherLoader);

        const schemeLoaderFactory = SchemeLoaderFactory(context).getInstance();
        schemeLoaderFactory.registerLoader('custom://', customLoaderFactory);
        schemeLoaderFactory.registerLoader('other://', otherLoaderFactory);
    });

    afterEach(() => {
        urlLoader?.reset();
        urlLoader = null;
    });

    describe('load', () => {
        it('passes the request to the loader registered for the scheme of its url', () => {
            const errHandler = {};
            const config = { request: { url: 'custom://manifest.mpd' } };
            urlLoader = URLLoader(context).create({ errHandler, errors: Errors });

            urlLoader.load(config);

            expect(customLoaderFactory).toHaveBeenCalledWith(context);
            expect(customLoaderFactory.create)
                .toHaveBeenCalledWith(expect.objectContaining({ errHandler, errors: Errors }));
            expect(customLoader.load).toHaveBeenCalledExactlyOnceWith(config);
            expect(otherLoaderFactory).not.toHaveBeenCalled();
        });

        it('keeps the loader of the first request for later requests', () => {
            urlLoader = URLLoader(context).create({});

            urlLoader.load({ request: { url: 'other://manifest.mpd' } });
            urlLoader.load({ request: { url: 'custom://segment.m4s' } });

            expect(otherLoaderFactory.create).toHaveBeenCalledOnce();
            expect(otherLoader.load).toHaveBeenCalledTimes(2);
            expect(customLoaderFactory).not.toHaveBeenCalled();
        });
    });

    describe('abort, resetInitialSettings and reset', () => {
        it('do nothing before a loader was created', () => {
            urlLoader = URLLoader(context).create({});

            urlLoader.abort();
            urlLoader.resetInitialSettings();
            urlLoader.reset();

            expect(customLoaderFactory).not.toHaveBeenCalled();
            expect(otherLoaderFactory).not.toHaveBeenCalled();
        });

        it('are forwarded to the created loader', () => {
            urlLoader = URLLoader(context).create({});
            urlLoader.load({ request: { url: 'custom://manifest.mpd' } });

            urlLoader.abort();
            urlLoader.resetInitialSettings();
            urlLoader.reset();

            expect(customLoader.abort).toHaveBeenCalledOnce();
            expect(customLoader.resetInitialSettings).toHaveBeenCalledOnce();
            expect(customLoader.reset).toHaveBeenCalledOnce();
        });
    });
});
