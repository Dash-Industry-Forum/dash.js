import { describe, it, expect } from 'vite-plus/test';
import OfflineErrors from '../../../../src/offline/errors/OfflineErrors.js';
import ErrorsBase from '../../../../src/core/errors/ErrorsBase.js';

describe('OfflineErrors', () => {
    it('extends ErrorsBase', () => {
        expect(OfflineErrors).toBeInstanceOf(ErrorsBase);
    });

    [
        { name: 'OFFLINE_ERROR', code: 11000 },
        { name: 'INDEXEDDB_QUOTA_EXCEED_ERROR', code: 11001 },
        { name: 'INDEXEDDB_INVALID_STATE_ERROR', code: 11002 },
        { name: 'INDEXEDDB_NOT_READABLE_ERROR', code: 11003 },
        { name: 'INDEXEDDB_NOT_FOUND_ERROR', code: 11004 },
        { name: 'INDEXEDDB_NETWORK_ERROR', code: 11005 },
        { name: 'INDEXEDDB_DATA_ERROR', code: 11006 },
        { name: 'INDEXEDDB_TRANSACTION_INACTIVE_ERROR', code: 11007 },
        { name: 'INDEXEDDB_NOT_ALLOWED_ERROR', code: 11008 },
        { name: 'INDEXEDDB_NOT_SUPPORTED_ERROR', code: 11009 },
        { name: 'INDEXEDDB_VERSION_ERROR', code: 11010 },
        { name: 'INDEXEDDB_TIMEOUT_ERROR', code: 11011 },
        { name: 'INDEXEDDB_ABORT_ERROR', code: 11012 },
        { name: 'INDEXEDDB_UNKNOWN_ERROR', code: 11013 }
    ].forEach(({ name, code }) => {
        it(`defines ${name} as ${code}`, () => {
            expect(OfflineErrors[name]).toBe(code);
        });
    });

    it('keeps an existing code when extended without override', () => {
        OfflineErrors.extend({ OFFLINE_ERROR: 1 });

        expect(OfflineErrors.OFFLINE_ERROR).toBe(11000);
    });
});
