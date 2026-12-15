import { describe, it, beforeEach, expect } from 'vite-plus/test';
import SchemeLoaderFactory from '../../../../src/streaming/net/SchemeLoaderFactory.js';
import HTTPLoader from '../../../../src/streaming/net/HTTPLoader.js';

describe('SchemeLoaderFactory', () => {
    const customLoader = function CustomLoader() {};
    const otherLoader = function OtherLoader() {};

    let factory;

    beforeEach(() => {
        factory = SchemeLoaderFactory({}).getInstance();
    });

    describe('getLoader', () => {
        it('returns HTTPLoader when no loader is registered for the scheme', () => {
            expect(factory.getLoader('https://example.com/manifest.mpd')).toBe(HTTPLoader);
        });

        it('returns the loader registered for the scheme the url starts with', () => {
            factory.registerLoader('custom://', customLoader);
            factory.registerLoader('other://', otherLoader);

            expect(factory.getLoader('custom://manifest.mpd')).toBe(customLoader);
            expect(factory.getLoader('other://manifest.mpd')).toBe(otherLoader);
            expect(factory.getLoader('https://example.com/manifest.mpd')).toBe(HTTPLoader);
        });
    });

    describe('unregisterLoader', () => {
        it('removes the loader of one scheme and keeps the others', () => {
            factory.registerLoader('custom://', customLoader);
            factory.registerLoader('other://', otherLoader);

            factory.unregisterLoader('custom://');

            expect(factory.getLoader('custom://manifest.mpd')).toBe(HTTPLoader);
            expect(factory.getLoader('other://manifest.mpd')).toBe(otherLoader);
        });

        it('ignores a scheme without a registered loader', () => {
            factory.registerLoader('other://', otherLoader);

            factory.unregisterLoader('custom://');

            expect(factory.getLoader('other://manifest.mpd')).toBe(otherLoader);
        });
    });

    describe.each([
        ['unregisterAllLoader', (f) => f.unregisterAllLoader()],
        ['reset', (f) => f.reset()]
    ])('%s', (_, clear) => {
        it('removes every registered loader', () => {
            factory.registerLoader('custom://', customLoader);
            factory.registerLoader('other://', otherLoader);

            clear(factory);

            expect(factory.getLoader('custom://manifest.mpd')).toBe(HTTPLoader);
            expect(factory.getLoader('other://manifest.mpd')).toBe(HTTPLoader);
        });
    });
});
