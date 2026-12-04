import { describe, it, expect } from 'vite-plus/test';
import dashjs, { MssHandler as NamedMssHandler } from '../../../../src/mss/index.js';
import MssHandler from '../../../../src/mss/MssHandler.js';

describe('mss/index', () => {
    it('exports the MssHandler factory as a named export', () => {
        expect(NamedMssHandler).toBe(MssHandler);
    });

    it('registers the MssHandler factory on the global dashjs object and exports that object', () => {
        expect(window.dashjs).toBe(dashjs);
        expect(dashjs.MssHandler).toBe(MssHandler);
    });
});
