import { describe, it, expect } from 'vite-plus/test';
import BufferState from '../../../../src/streaming/vo/metrics/BufferState.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';

describe('BufferState', () => {
    describe('constructor', () => {
        it('starts without a target in the buffer empty state', () => {
            const bufferState = new BufferState();

            expect({ ...bufferState }).toEqual({ target: null, state: MetricsConstants.BUFFER_EMPTY });
        });
    });
});
