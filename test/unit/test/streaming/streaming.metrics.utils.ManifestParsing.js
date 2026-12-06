import { describe, it, beforeEach, expect } from 'vite-plus/test';
import ManifestParsing from '../../../../src/streaming/metrics/utils/ManifestParsing.js';
import AdapterMock from '../../mocks/AdapterMock.js';

describe('ManifestParsing', () => {
    let context;

    function createUnderTest(overrides = {}) {
        return ManifestParsing(context).getInstance({
            adapter: new AdapterMock(),
            ...overrides
        });
    }

    beforeEach(() => {
        context = {};
    });

    describe('getMetrics', () => {
        it('returns an empty array when no manifest is given', () => {
            const manifestParsing = createUnderTest();

            const metrics = manifestParsing.getMetrics();

            expect(metrics).toEqual([]);
        });
    });
});
