import { describe, it, expect } from 'vite-plus/test';
import RequestsQueue from '../../../../src/streaming/vo/metrics/RequestsQueue.js';

describe('RequestsQueue', () => {
    describe('constructor', () => {
        it('starts with empty loading and executed request lists', () => {
            const requestsQueue = new RequestsQueue();

            expect({ ...requestsQueue }).toEqual({ loadingRequests: [], executedRequests: [] });
        });

        it('gives each instance its own lists', () => {
            const first = new RequestsQueue();
            const second = new RequestsQueue();

            first.loadingRequests.push({ url: 'https://cdn.example.com/segment_1.m4s' });

            expect(second.loadingRequests).toEqual([]);
            expect(second.executedRequests).not.toBe(first.executedRequests);
        });
    });
});
