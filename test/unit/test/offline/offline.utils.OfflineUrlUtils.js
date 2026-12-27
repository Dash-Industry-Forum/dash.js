import { describe, it, beforeEach, expect } from 'vite-plus/test';
import OfflineUrlUtils from '../../../../src/offline/utils/OfflineUrlUtils.js';
import OfflineConstants from '../../../../src/offline/constants/OfflineConstants.js';

describe('OfflineUrlUtils', () => {
    let context;

    function createUnderTest() {
        return OfflineUrlUtils(context).getInstance();
    }

    beforeEach(() => {
        context = {};
    });

    describe('getRegex', () => {
        it('returns the offline URL regex', () => {
            const offlineUrlUtils = createUnderTest();

            expect(offlineUrlUtils.getRegex()).toBe(OfflineConstants.OFFLINE_URL_REGEX);
        });
    });

    describe('isRelative', () => {
        it('returns false for every URL', () => {
            const offlineUrlUtils = createUnderTest();

            expect(offlineUrlUtils.isRelative('1/rep_0')).toBe(false);
        });
    });

    describe('removeHostname', () => {
        [
            { url: 'offline_indexeddb://12/rep_0', expected: '12/rep_0' },
            { url: 'https://example.com/a', expected: 'example.com/a' },
            { url: '//example.com/a', expected: 'example.com/a' },
            { url: '12/rep_0', expected: '12/rep_0' }
        ].forEach(({ url, expected }) => {
            it(`returns ${expected} for ${url}`, () => {
                const offlineUrlUtils = createUnderTest();

                expect(offlineUrlUtils.removeHostname(url)).toBe(expected);
            });
        });
    });

    describe('resolve', () => {
        [
            { url: 'rep_0', baseUrl: 'offline_indexeddb://12/', expected: 'offline_indexeddb://12/rep_0' },
            { url: 'rep_0', baseUrl: 'offline_indexeddb://12', expected: 'offline_indexeddb://12/rep_0' }
        ].forEach(({ url, baseUrl, expected }) => {
            it(`appends ${url} to ${baseUrl}`, () => {
                const offlineUrlUtils = createUnderTest();

                expect(offlineUrlUtils.resolve(url, baseUrl)).toBe(expected);
            });
        });
    });
});
