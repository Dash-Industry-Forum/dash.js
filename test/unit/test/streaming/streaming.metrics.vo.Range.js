import { describe, it, expect } from 'vite-plus/test';
import Range from '../../../../src/streaming/metrics/vo/Range.js';

describe('Range', () => {
    it('covers the whole presentation in media time by default', () => {
        const range = new Range();

        expect({ ...range }).toEqual({ starttime: 0, duration: Infinity, _useWallClockTime: false });
    });
});
