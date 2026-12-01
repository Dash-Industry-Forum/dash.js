import { describe, it, beforeEach, expect } from 'vite-plus/test';
import KeySystemPlayReady from '../../../../src/streaming/protection/drm/KeySystemPlayReady.js';
import BASE64 from '../../../../externals/base64.js';
import Settings from '../../../../src/core/Settings.js';

describe('KeySystemPlayReady', () => {
    const CDM_DATA = '2lfuDn3JoEo0dM324cA5tSv1gNNw65mgysBqNJqtxGUk7ShUOE03N6LK0cryu2roCQtDghmF7cC6xyt1WTA86CmrUNFRjo1tcxQ' +
        'tTVEW9Xw68pH7/yU2GbtK4zbctx49sffi4fYy8fGEUB5079CesBONxoKli5j2ADM8CWz93a5mYegZWraOq3EH0nvwvRXZ';
    // CDM_DATA as UTF-16LE, base64 encoded
    const CUSTOM_DATA = 'MgBsAGYAdQBEAG4AMwBKAG8ARQBvADAAZABNADMAMgA0AGMAQQA1AHQAUwB2ADEAZwBOAE4AdwA2ADUAbQBnAHkAcwBCAHEATg' +
        'BKAHEAdAB4AEcAVQBrADcAUwBoAFUATwBFADAAMwBOADYATABLADAAYwByAHkAdQAyAHIAbwBDAFEAdABEAGcAaABtAEYANwBjAEMANgB4AHkAdAAx' +
        'AFcAVABBADgANgBDAG0AcgBVAE4ARgBSAGoAbwAxAHQAYwB4AFEAdABUAFYARQBXADkAWAB3ADYAOABwAEgANwAvAHkAVQAyAEcAYgB0AEsANAB6AG' +
        'IAYwB0AHgANAA5AHMAZgBmAGkANABmAFkAeQA4AGYARwBFAFUAQgA1ADAANwA5AEMAZQBzAEIATwBOAHgAbwBLAGwAaQA1AGoAMgBBAEQATQA4AEMA' +
        'VwB6ADkAMwBhADUAbQBZAGUAZwBaAFcAcgBhAE8AcQAzAEUASAAwAG4AdgB3AHYAUgBYAFoA';
    const EXPECTED_CDM_DATA = '<PlayReadyCDMData type="LicenseAcquisition">' +
        '<LicenseAcquisition version="1.0" Proactive="false">' +
        `<CustomData encoding="base64encoded">${CUSTOM_DATA}</CustomData>` +
        '</LicenseAcquisition></PlayReadyCDMData>';
    let context;

    beforeEach(() => {
        context = {};
    });

    describe('without config', () => {
        let keySystem;

        function createUnderTest() {
            return KeySystemPlayReady(context).getInstance();
        }

        beforeEach(() => {
            keySystem = createUnderTest();
        });

        it('returns the same instance for the same context', () => {
            expect(KeySystemPlayReady(context).getInstance()).toBe(keySystem);
        });

        ['getCDMData', 'getInitData', 'getLicenseRequestFromMessage'].forEach((method) => {
            it(`throws from ${method} when BASE64 is missing in the config`, () => {
                expect(() => keySystem[method]()).toThrow('Missing config parameter(s)');
            });
        });
    });

    describe('with config', () => {
        let keySystem;

        function createUnderTest() {
            return KeySystemPlayReady(context).getInstance({ BASE64, settings: Settings(context).getInstance() });
        }

        beforeEach(() => {
            keySystem = createUnderTest();
        });

        it('throws when the message format is neither utf-8 nor utf-16', () => {
            expect(() => keySystem.setPlayReadyMessageFormat('utf8'))
                .toThrow('Specified message format is not one of "utf-8" or "utf-16"');
        });

        it('accepts utf-8 as message format', () => {
            expect(() => keySystem.setPlayReadyMessageFormat('utf-8')).not.toThrow();
        });

        it('returns null from getCDMData when no CDM data is given', () => {
            expect(keySystem.getCDMData()).toBeNull();
        });

        it('returns null from getInitData when no ContentProtection element is given', () => {
            expect(keySystem.getInitData()).toBeNull();
        });

        it('returns null from getLicenseServerURLFromInitData when no init data is given', () => {
            expect(keySystem.getLicenseServerURLFromInitData()).toBeNull();
        });

        it('returns undefined from getLicenseRequestFromMessage when no message is given', () => {
            expect(keySystem.getLicenseRequestFromMessage()).toBeUndefined();
        });

        it('returns a text/xml Content-Type from getRequestHeadersFromMessage when no message is given', () => {
            const requestHeaders = keySystem.getRequestHeadersFromMessage();

            expect(requestHeaders['Content-Type']).toBe('text/xml; charset=utf-8');
        });

        it('wraps the CDM data in a UTF-16 PlayReadyCDMData document', () => {
            const cdmData = keySystem.getCDMData(CDM_DATA);

            expect(cdmData).toBeInstanceOf(ArrayBuffer);
            expect(String.fromCharCode.apply(null, new Uint16Array(cdmData))).toBe(EXPECTED_CDM_DATA);
        });
    });
});
