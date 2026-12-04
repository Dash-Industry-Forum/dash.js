import { describe, it, expect } from 'vite-plus/test';
import OfflineConstants from '../../../../src/offline/constants/OfflineConstants.js';

describe('OfflineConstants', () => {
    [
        { name: 'OFFLINE_SCHEME', value: 'offline_indexeddb' },
        { name: 'OFFLINE_STATUS_CREATED', value: 'created' },
        { name: 'OFFLINE_STATUS_STARTED', value: 'started' },
        { name: 'OFFLINE_STATUS_STOPPED', value: 'stopped' },
        { name: 'OFFLINE_STATUS_FINISHED', value: 'finished' },
        { name: 'OFFLINE_STATUS_ERROR', value: 'error' }
    ].forEach(({ name, value }) => {
        it(`defines ${name} as '${value}'`, () => {
            expect(OfflineConstants[name]).toBe(value);
        });
    });

    [
        { url: 'offline_indexeddb://1/rep_0', matches: true },
        { url: 'OFFLINE_INDEXEDDB://1/rep_0', matches: true },
        { url: 'https://example.com/offline_indexeddb://1', matches: false },
        { url: 'offline_indexeddb:/1/rep_0', matches: false }
    ].forEach(({ url, matches }) => {
        it(`OFFLINE_URL_REGEX ${matches ? 'matches' : 'does not match'} ${url}`, () => {
            expect(OfflineConstants.OFFLINE_URL_REGEX.test(url)).toBe(matches);
        });
    });
});
