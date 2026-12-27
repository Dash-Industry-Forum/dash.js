import { describe, it, expect } from 'vite-plus/test';
import DVBErrors from '../../../../src/streaming/metrics/vo/DVBErrors.js';

describe('DVBErrors', () => {
    it('initializes all fields with null', () => {
        const dvbErrors = new DVBErrors();

        expect({ ...dvbErrors }).toEqual({
            mpdurl: null,
            errorcode: null,
            terror: null,
            url: null,
            ipaddress: null,
            servicelocation: null
        });
    });

    [
        { name: 'SSL_CONNECTION_FAILED_PREFIX', value: 'SSL' },
        { name: 'DNS_RESOLUTION_FAILED', value: 'C00' },
        { name: 'HOST_UNREACHABLE', value: 'C01' },
        { name: 'CONNECTION_REFUSED', value: 'C02' },
        { name: 'CONNECTION_ERROR', value: 'C03' },
        { name: 'CORRUPT_MEDIA_ISOBMFF', value: 'M00' },
        { name: 'CORRUPT_MEDIA_OTHER', value: 'M01' },
        { name: 'BASE_URL_CHANGED', value: 'F00' },
        { name: 'BECAME_REPORTER', value: 'S00' }
    ].forEach(({ name, value }) => {
        it(`defines the error code ${name} as ${value}`, () => {
            expect(DVBErrors[name]).toBe(value);
        });
    });
});
