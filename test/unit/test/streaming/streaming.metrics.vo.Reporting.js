import { describe, it, expect } from 'vite-plus/test';
import Reporting from '../../../../src/streaming/metrics/vo/Reporting.js';

describe('Reporting', () => {
    it('initializes empty strings and the DVB default probability of 1000', () => {
        const reporting = new Reporting();

        expect({ ...reporting }).toEqual({ schemeIdUri: '', value: '', dvbReportingUrl: '', dvbProbability: 1000 });
    });
});
