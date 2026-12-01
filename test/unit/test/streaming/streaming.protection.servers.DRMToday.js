import { describe, it, beforeEach, expect } from 'vite-plus/test';
import DRMToday from '../../../../src/streaming/protection/servers/DRMToday.js';

describe('DRMToday', () => {
    let context;

    function createUnderTest(config) {
        return DRMToday(context).getInstance(config);
    }

    beforeEach(() => {
        context = {};
    });

    describe('getLicenseMessage', () => {
        it('throws when BASE64 is missing in the config', () => {
            const drmToday = createUnderTest();

            expect(() => drmToday.getLicenseMessage()).toThrow('Missing config parameter(s)');
        });
    });
});
