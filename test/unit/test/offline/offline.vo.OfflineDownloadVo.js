import { describe, it, expect } from 'vite-plus/test';
import OfflineDownload from '../../../../src/offline/vo/OfflineDownloadVo.js';

describe('OfflineDownloadVo', () => {
    it('creates a record with all fields set to null', () => {
        const record = new OfflineDownload();

        expect({ ...record }).toEqual({ id: null, url: null, originalUrl: null, status: null, progress: null });
    });

    it('creates independent records', () => {
        const first = new OfflineDownload();
        const second = new OfflineDownload();

        first.id = 1;

        expect(second.id).toBe(null);
    });
});
