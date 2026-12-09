import { describe, it, expect } from 'vite-plus/test';
import Metrics from '../../../../src/streaming/metrics/vo/Metrics.js';

describe('Metrics', () => {
    it('initializes an empty metrics key list, Range list and Reporting list', () => {
        const metrics = new Metrics();

        expect({ ...metrics }).toEqual({ metrics: '', Range: [], Reporting: [] });
    });
});
