import { describe, it, expect } from 'vite-plus/test';
import dashjs, { OfflineController as ExportedOfflineController } from '../../../../src/offline/index.js';
import OfflineController from '../../../../src/offline/controllers/OfflineController.js';

describe('offline index', () => {
    it('exports the OfflineController factory', () => {
        expect(ExportedOfflineController).toBe(OfflineController);
    });

    it('registers the OfflineController on the global dashjs object and exports that object', () => {
        expect(window.dashjs).toBe(dashjs);
        expect(dashjs.OfflineController).toBe(OfflineController);
    });

    it('adds the OfflineController to a dashjs object that already exists', async () => {
        const existing = { MediaPlayer: 'player' };
        const previous = window.dashjs;
        window.dashjs = existing;

        try {
            // A query string makes the browser evaluate a second copy of the entry point
            const module = await import('../../../../src/offline/index.js?existing-dashjs');

            expect(module.default).toBe(existing);
            expect(existing).toEqual({ MediaPlayer: 'player', OfflineController });
        } finally {
            window.dashjs = previous;
        }
    });
});
