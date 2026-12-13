import { describe, it, expect } from 'vite-plus/test';
import SchedulingInfo from '../../../../src/streaming/vo/metrics/SchedulingInfo.js';

describe('SchedulingInfo', () => {
    describe('constructor', () => {
        it('sets every field to null', () => {
            const schedulingInfo = new SchedulingInfo();

            expect({ ...schedulingInfo }).toEqual({
                mediaType: null,
                t: null,
                type: null,
                startTime: null,
                availabilityStartTime: null,
                duration: null,
                bandwidth: null,
                range: null,
                state: null
            });
        });
    });
});
