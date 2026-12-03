import KeySystemPlayReady from '../../../../src/streaming/protection/drm/KeySystemPlayReady.js';
import BASE64 from '../../../../externals/base64.js';
import Settings from '../../../../src/core/Settings.js';
import {expect} from 'chai';

describe('KeySystemPlayready', function () {


    let context = {};
    let settings = Settings(context).getInstance();
    let keySystem;
    let cdmData = null;


    const protData = {
        cdmData: '2lfuDn3JoEo0dM324cA5tSv1gNNw65mgysBqNJqtxGUk7ShUOE03N6LK0cryu2roCQtDghmF7cC6xyt1WTA86CmrUNFRjo1tcxQtTVEW9Xw68pH7/yU2GbtK4zbctx49sffi4fYy8fGEUB5079CesBONxoKli5j2ADM8CWz93a5mYegZWraOq3EH0nvwvRXZ'
    };

    const expectedCDMData = '<PlayReadyCDMData type="LicenseAcquisition"><LicenseAcquisition version="1.0" Proactive="false"><CustomData encoding="base64encoded">MgBsAGYAdQBEAG4AMwBKAG8ARQBvADAAZABNADMAMgA0AGMAQQA1AHQAUwB2ADEAZwBOAE4AdwA2ADUAbQBnAHkAcwBCAHEATgBKAHEAdAB4AEcAVQBrADcAUwBoAFUATwBFADAAMwBOADYATABLADAAYwByAHkAdQAyAHIAbwBDAFEAdABEAGcAaABtAEYANwBjAEMANgB4AHkAdAAxAFcAVABBADgANgBDAG0AcgBVAE4ARgBSAGoAbwAxAHQAYwB4AFEAdABUAFYARQBXADkAWAB3ADYAOABwAEgANwAvAHkAVQAyAEcAYgB0AEsANAB6AGIAYwB0AHgANAA5AHMAZgBmAGkANABmAFkAeQA4AGYARwBFAFUAQgA1ADAANwA5AEMAZQBzAEIATwBOAHgAbwBLAGwAaQA1AGoAMgBBAEQATQA4AEMAVwB6ADkAMwBhADUAbQBZAGUAZwBaAFcAcgBhAE8AcQAzAEUASAAwAG4AdgB3AHYAUgBYAFoA</CustomData></LicenseAcquisition></PlayReadyCDMData>';

    describe('Not well initialized', () => {
        beforeEach(function () {
            keySystem = KeySystemPlayReady(context).getInstance();
        });

        afterEach(function () {
            keySystem = null;
            context = {};
        });

        it('should exist', () => {
            expect(KeySystemPlayReady).to.exist;
        });

        it('should throw an exception when getCDMData is called while the config attribute has not been set properly', function () {
            expect(keySystem.getCDMData.bind(keySystem)).to.throw('Missing config parameter(s)');
        });

        it('should throw an exception when getInitData is called while the config attribute has not been set properly', function () {
            expect(keySystem.getInitData.bind(keySystem)).to.throw('Missing config parameter(s)');
        });

        it('should throw an exception when getLicenseRequestFromMessage is called while the config attribute has not been set properly', function () {
            expect(keySystem.getLicenseRequestFromMessage.bind(keySystem)).to.throw('Missing config parameter(s)');
        });
    });

    describe('Well initialized', () => {
        beforeEach(function () {
            keySystem = KeySystemPlayReady(context).getInstance({ BASE64: BASE64, settings: settings });
        });

        afterEach(function () {
            keySystem = null;
            context = {};
        });

        /* only allow utf-8 and utf-16 formats */
        it('should throw an exception when messageformat is not supported', function () {
            expect(keySystem.setPlayReadyMessageFormat.bind(keySystem, 'utf8')).to.throw('Specified message format is not one of "utf-8" or "utf-16"');
        });

        it('should not throw an exception when messageformat is supported', function () {
            expect(keySystem.setPlayReadyMessageFormat.bind(keySystem, 'utf-8')).not.to.throw('Specified message format is not one of "utf-8" or "utf-16"');
        });

        it('should return null when getCDMData is called and protData is undefined', function () {
            const cdmData = keySystem.getCDMData();
            expect(cdmData).to.be.null;
        });

        it('should return null when getInitData is called without parameter', function () {
            const initData = keySystem.getInitData();
            expect(initData).to.be.null;
        });

        it('should return null when getLicenseServerURLFromInitData is called without parameter', function () {
            const licenseServerUrl = keySystem.getLicenseServerURLFromInitData();
            expect(licenseServerUrl).to.be.null;
        });

        it('should return null when getLicenseRequestFromMessage is called without parameter', function () {
            const licenseRequest = keySystem.getLicenseRequestFromMessage();
            expect(licenseRequest).to.be.undefined;
        });

        it('should return at least Content-Type header when getRequestHeadersFromMessage is called without parameter', function () {
            const requestHeaders = keySystem.getRequestHeadersFromMessage();
            expect(requestHeaders['Content-Type']).to.equal('text/xml; charset=utf-8');
        });

        it('should return the correct cdmData', function () {
            cdmData = keySystem.getCDMData(protData.cdmData);
            expect(keySystem).to.not.be.undefined;
            expect(cdmData).to.be.not.null;
            expect(cdmData).to.be.instanceOf(ArrayBuffer);
            var cdmDataString = String.fromCharCode.apply(null, new Uint16Array(cdmData));
            expect(cdmDataString).to.equal(expectedCDMData);
        });

        describe('getLicenseServerURLFromInitData', () => {
            const LA_URL = 'https://la.example.com/rightsmanager.asmx';
            const LUI_URL = 'https://lui.example.com/';

            function header(data) {
                return '<WRMHEADER xmlns="http://schemas.microsoft.com/DRM/2007/03/PlayReadyHeader" version="4.0.0.0">' +
                    `<DATA>${data}</DATA></WRMHEADER>`;
            }

            function utf16(text) {
                const bytes = new Uint8Array(text.length * 2);
                const view = new DataView(bytes.buffer);
                Array.from(text).forEach((char, i) => view.setUint16(2 * i, char.charCodeAt(0), true));
                return bytes;
            }

            // A PlayReady Object: length, record count, then records of type, length and value, all little endian
            function playReadyObject(records, recordCount = records.length) {
                const values = records.map(({ value }) => (typeof value === 'string' ? utf16(value) : value));
                const length = 6 + values.reduce((sum, value) => sum + 4 + value.length, 0);
                const bytes = new Uint8Array(length);
                const view = new DataView(bytes.buffer);
                view.setUint32(0, length, true);
                view.setUint16(4, recordCount, true);
                let offset = 6;
                records.forEach(({ type }, i) => {
                    view.setUint16(offset, type, true);
                    view.setUint16(offset + 2, values[i].length, true);
                    bytes.set(values[i], offset + 4);
                    offset += 4 + values[i].length;
                });
                return bytes.buffer;
            }

            [
                { description: 'the LA_URL of the header record', data: header(`<LA_URL>${LA_URL}</LA_URL><LUI_URL>${LUI_URL}</LUI_URL>`), url: LA_URL },
                { description: 'the LUI_URL of a header record without LA_URL', data: header(`<LUI_URL>${LUI_URL}</LUI_URL>`), url: LUI_URL },
                { description: 'the LUI_URL of a header record with an empty LA_URL', data: header(`<LA_URL/><LUI_URL>${LUI_URL}</LUI_URL>`), url: LUI_URL }
            ].forEach(({ description, data, url }) => {
                it(`returns ${description}`, () => {
                    const initData = playReadyObject([{ type: 1, value: data }]);

                    expect(keySystem.getLicenseServerURLFromInitData(initData)).to.equal(url);
                });
            });

            it('skips a record of another type and returns the LA_URL of the header record after it', () => {
                const initData = playReadyObject([
                    { type: 3, value: new Uint8Array(5) },
                    { type: 1, value: header(`<LA_URL>${LA_URL}</LA_URL>`) }
                ]);

                expect(keySystem.getLicenseServerURLFromInitData(initData)).to.equal(LA_URL);
            });

            it('returns the LA_URL of a header record after a header record without a URL', () => {
                const initData = playReadyObject([
                    { type: 1, value: header('') },
                    { type: 1, value: header(`<LA_URL>${LA_URL}</LA_URL>`) }
                ]);

                expect(keySystem.getLicenseServerURLFromInitData(initData)).to.equal(LA_URL);
            });

            function cut(buffer, length) {
                return buffer.slice(0, length);
            }

            const validObject = playReadyObject([{ type: 1, value: header(`<LA_URL>${LA_URL}</LA_URL>`) }]);
            [
                { description: 'null', initData: null },
                { description: 'a Uint8Array', initData: new Uint8Array(validObject) },
                { description: 'data shorter than the record count', initData: cut(validObject, 5) },
                { description: 'a record count larger than the records in the data', initData: playReadyObject([], 3) },
                { description: 'a record header that ends after the data', initData: cut(validObject, 8) },
                { description: 'a header record that ends after the data', initData: cut(validObject, validObject.byteLength - 2) },
                { description: 'a header record with an odd length', initData: playReadyObject([{ type: 1, value: new Uint8Array(7) }]) },
                { description: 'a header record without a URL', initData: playReadyObject([{ type: 1, value: header('') }]) }
            ].forEach(({ description, initData }) => {
                it(`returns null for ${description}`, () => {
                    expect(keySystem.getLicenseServerURLFromInitData(initData)).to.be.null;
                });
            });
        });
    });
});
