import { describe, it, expect } from 'vite-plus/test';
import HeadRequest from '../../../../src/streaming/vo/HeadRequest.js';
import FragmentRequest from '../../../../src/streaming/vo/FragmentRequest.js';

describe('HeadRequest', () => {
    describe('constructor', () => {
        [
            { url: 'https://cdn.example.com/segment_1.m4s', expectedUrl: 'https://cdn.example.com/segment_1.m4s' },
            { url: undefined, expectedUrl: null }
        ].forEach(({ url, expectedUrl }) => {
            it(`creates a FragmentRequest for ${expectedUrl} that only checks for existence`, () => {
                const headRequest = new HeadRequest(url);

                expect(headRequest).toBeInstanceOf(FragmentRequest);
                expect(headRequest.url).toBe(expectedUrl);
                expect(headRequest.checkForExistenceOnly).toBe(true);
                expect(headRequest.action).toBe(FragmentRequest.ACTION_DOWNLOAD);
            });
        });
    });
});
