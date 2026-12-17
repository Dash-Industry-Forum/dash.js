import { describe, it, expect } from 'vite-plus/test';
import OfflineEvents from '../../../../src/offline/events/OfflineEvents.js';
import EventsBase from '../../../../src/core/events/EventsBase.js';

describe('OfflineEvents', () => {
    it('extends EventsBase', () => {
        expect(OfflineEvents).toBeInstanceOf(EventsBase);
    });

    [
        { name: 'OFFLINE_RECORD_LOADEDMETADATA', value: 'public_offlineRecordLoadedmetadata' },
        { name: 'OFFLINE_RECORD_STARTED', value: 'public_offlineRecordStarted' },
        { name: 'OFFLINE_RECORD_STOPPED', value: 'public_offlineRecordStopped' },
        { name: 'OFFLINE_RECORD_FINISHED', value: 'public_offlineRecordFinished' }
    ].forEach(({ name, value }) => {
        it(`defines the public event ${name} as '${value}'`, () => {
            expect(OfflineEvents[name]).toBe(value);
        });
    });

    it('keeps an existing event name when extended without override', () => {
        OfflineEvents.extend({ OFFLINE_RECORD_STARTED: 'other' });

        expect(OfflineEvents.OFFLINE_RECORD_STARTED).toBe('public_offlineRecordStarted');
    });
});
