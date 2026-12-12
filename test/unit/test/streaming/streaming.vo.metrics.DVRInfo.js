import { describe, it, expect } from 'vite-plus/test';
import DVRInfo from '../../../../src/streaming/vo/metrics/DVRInfo.js';

describe('DVRInfo', () => {
    describe('constructor', () => {
        it('sets time, range and manifest info to null', () => {
            const dvrInfo = new DVRInfo();

            expect({ ...dvrInfo }).toEqual({ time: null, range: null, manifestInfo: null });
        });
    });
});
