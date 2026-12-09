import { describe, it, beforeEach, expect } from 'vite-plus/test';
import URIFragmentModel from '../../../../src/streaming/models/URIFragmentModel.js';
import URIFragmentData from '../../../../src/streaming/vo/URIFragmentData.js';

describe('URIFragmentModel', () => {
    let context;

    function createUnderTest() {
        return URIFragmentModel(context).getInstance();
    }

    function fragmentData(values = {}) {
        return Object.assign(new URIFragmentData(), values);
    }

    beforeEach(() => {
        context = {};
    });

    describe('getURIFragmentData', () => {
        it('returns undefined before initialize is called', () => {
            const uriFragmentModel = createUnderTest();

            expect(uriFragmentModel.getURIFragmentData()).toBeUndefined();
        });
    });

    describe('initialize', () => {
        [
            { uri: undefined, expected: {} },
            { uri: '', expected: {} },
            { uri: 'https://example.com/manifest.mpd', expected: {} },
            { uri: 'https://example.com/manifest.mpd#', expected: {} },
            { uri: 'https://example.com/manifest.mpd#s=10', expected: { s: '10' } },
            {
                uri: 'https://example.com/manifest.mpd#t=10,20&xywh=1,2,3,4&track=audio&id=chapter2&s=5&r=1',
                expected: { t: '10,20', xywh: '1,2,3,4', track: 'audio', id: 'chapter2', s: '5', r: '1' }
            },
            { uri: 'https://example.com/manifest.mpd#t=a=b', expected: { t: 'a=b' } },
            { uri: 'https://example.com/manifest.mpd#t=', expected: { t: '' } },
            { uri: 'https://example.com/manifest.mpd#unknown=1&t=3', expected: { t: '3' } },
            { uri: 'https://example.com/manifest.mpd#t&s=3', expected: { s: '3' } },
            { uri: 'https://example.com/manifest.mpd#constructor=1', expected: {} },
            { uri: 'https://example.com/manifest.mpd?t=10&s=5', expected: {} },
            { uri: '#t=10', expected: { t: '10' } }
        ].forEach(({ uri, expected }) => {
            it(`stores ${JSON.stringify(expected)} for the uri ${JSON.stringify(uri)}`, () => {
                const uriFragmentModel = createUnderTest();

                uriFragmentModel.initialize(uri);

                expect(uriFragmentModel.getURIFragmentData()).toEqual(fragmentData(expected));
            });
        });

        it('returns null when no uri is given', () => {
            const uriFragmentModel = createUnderTest();

            expect(uriFragmentModel.initialize(undefined)).toBeNull();
        });

        it('replaces the fragment data of an earlier call', () => {
            const uriFragmentModel = createUnderTest();
            uriFragmentModel.initialize('https://example.com/manifest.mpd#t=10&s=5');
            const firstData = uriFragmentModel.getURIFragmentData();

            uriFragmentModel.initialize('https://example.com/manifest.mpd#t=20');

            expect(uriFragmentModel.getURIFragmentData()).not.toBe(firstData);
            expect(uriFragmentModel.getURIFragmentData()).toEqual(fragmentData({ t: '20' }));
        });
    });
});
