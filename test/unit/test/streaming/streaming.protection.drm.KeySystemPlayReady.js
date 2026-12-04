import { describe, it, beforeEach, expect } from 'vite-plus/test';
import KeySystemPlayReady from '../../../../src/streaming/protection/drm/KeySystemPlayReady.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import BASE64 from '../../../../externals/base64.js';
import Settings from '../../../../src/core/Settings.js';
import { arrayBufferFromOtherWindow } from '../../helpers/OtherWindow.js';

const PLAYREADY_SYSTEM_ID = [0x9a, 0x04, 0xf0, 0x79, 0x98, 0x40, 0x42, 0x86,
    0xab, 0x92, 0xe6, 0x5b, 0xe0, 0x88, 0x5f, 0x95];
const SOAP_ACTION = '"http://schemas.microsoft.com/DRM/2007/03/protocols/AcquireLicense"';
const CHALLENGE = 'license-challenge';

// One UTF-16 code unit per character, as the PlayReady CDM sends its messages
function toUtf16(text) {
    return Uint16Array.from(text, (c) => c.charCodeAt(0)).buffer;
}

// UTF-8 bytes with an odd length, which the format detection takes for an unwrapped CDM message
function toOddUtf8(text) {
    const bytes = new TextEncoder().encode(text);
    return (bytes.length % 2 === 1 ? bytes : new TextEncoder().encode(`${text} `)).buffer;
}

function createKeyMessage(headers, challenge = btoa(CHALLENGE)) {
    const httpHeaders = headers
        .map(([name, value]) => `<HttpHeader><name>${name}</name><value>${value}</value></HttpHeader>`)
        .join('');
    return '<PlayReadyKeyMessage type="LicenseAcquisition"><LicenseAcquisition Version="1">' +
        `<Challenge encoding="base64encoded">${challenge}</Challenge>` +
        `<HttpHeaders>${httpHeaders}</HttpHeaders></LicenseAcquisition></PlayReadyKeyMessage>`;
}

function createWrmHeader(data) {
    return '<WRMHEADER xmlns="http://schemas.microsoft.com/DRM/2007/03/PlayReadyHeader" version="4.0.0.0">' +
        `<DATA>${data}</DATA></WRMHEADER>`;
}

// PlayReady Object: length (4), record count (2), then per record type (2), length (2) and value, all little
// endian. Record type 1 holds the PlayReady Header as UTF-16LE XML, type 3 an embedded license store.
function createPlayReadyObject(records) {
    const values = records.map(({ value }) => new Uint8Array(typeof value === 'string' ? toUtf16(value) : value));
    const length = 6 + values.reduce((sum, value) => sum + 4 + value.length, 0);
    const pro = new Uint8Array(length);
    const view = new DataView(pro.buffer);
    view.setUint32(0, length, true);
    view.setUint16(4, records.length, true);
    let offset = 6;
    records.forEach(({ type }, i) => {
        view.setUint16(offset, type, true);
        view.setUint16(offset + 2, values[i].length, true);
        pro.set(values[i], offset + 4);
        offset += 4 + values[i].length;
    });
    return pro.buffer;
}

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

    describe('with an incomplete BASE64', () => {
        const METHODS = [
            ['getInitData', (keySystem) => keySystem.getInitData({})],
            ['getLicenseRequestFromMessage', (keySystem) => keySystem.getLicenseRequestFromMessage(new ArrayBuffer(0))],
            ['getCDMData', (keySystem) => keySystem.getCDMData(CDM_DATA)]
        ];

        ['decode', 'decodeArray', 'encode'].forEach((missing) => {
            METHODS.forEach(([method, call]) => {
                it(`throws from ${method} when BASE64 has no ${missing}`, () => {
                    const incomplete = { ...BASE64 };
                    delete incomplete[missing];
                    const keySystem = KeySystemPlayReady(context).getInstance({ BASE64: incomplete });

                    expect(() => call(keySystem)).toThrow('Missing config parameter(s)');
                });
            });
        });
    });

    describe('with config', () => {
        let settings;
        let keySystem;

        function createUnderTest() {
            settings = Settings(context).getInstance();
            return KeySystemPlayReady(context).getInstance({ BASE64, settings });
        }

        function disableMessageFormatDetection() {
            settings.update({ streaming: { protection: { detectPlayreadyMessageFormat: false } } });
        }

        beforeEach(() => {
            keySystem = createUnderTest();
        });

        it('exposes the PlayReady UUID, schemeIdURI and system string', () => {
            expect(keySystem.uuid).toBe(ProtectionConstants.PLAYREADY_UUID);
            expect(keySystem.schemeIdURI).toBe(`urn:uuid:${ProtectionConstants.PLAYREADY_UUID}`);
            expect(keySystem.systemString).toBe(ProtectionConstants.PLAYREADY_KEYSTEM_STRING);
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

        describe('getInitData', () => {
            const PRO = [0x01, 0x02, 0x03, 0x04, 0x05];
            // pssh box: size (4), 'pssh' (4), version and flags (4), PlayReady SystemID (16), data size (4), PRO
            const EXPECTED_PSSH = new Uint8Array([0, 0, 0, 37, 0x70, 0x73, 0x73, 0x68, 0, 0, 0, 0,
                ...PLAYREADY_SYSTEM_ID, 0, 0, 0, PRO.length, ...PRO]);

            it('returns the decoded cenc:pssh element', () => {
                const pssh = btoa(String.fromCharCode(...EXPECTED_PSSH));

                const initData = keySystem.getInitData({ pssh: { __text: pssh }, pro: { __text: 'ignored' } });

                expect(new Uint8Array(initData)).toEqual(EXPECTED_PSSH);
            });

            ['pro', 'prheader'].forEach((element) => {
                it(`wraps the decoded ${element} element in a PlayReady pssh box`, () => {
                    const cpData = { [element]: { __text: btoa(String.fromCharCode(...PRO)) } };

                    const initData = keySystem.getInitData(cpData);

                    expect(initData).toBeInstanceOf(ArrayBuffer);
                    expect(new Uint8Array(initData)).toEqual(EXPECTED_PSSH);
                });
            });

            it('returns null when the ContentProtection element has no pssh, pro or prheader element', () => {
                expect(keySystem.getInitData({ pssh: null, pro: null, prheader: null })).toBeNull();
            });
        });

        describe('getRequestHeadersFromMessage', () => {
            it('returns the HTTP headers of a UTF-16 PlayReadyKeyMessage', () => {
                const message = toUtf16(createKeyMessage([['Content-Type', 'application/custom'],
                    ['SOAPAction', SOAP_ACTION]]));

                const headers = keySystem.getRequestHeadersFromMessage(message);

                expect(headers).toEqual({ 'Content-Type': 'application/custom', SOAPAction: SOAP_ACTION });
            });

            it('renames a Content header to Content-Type', () => {
                const message = toUtf16(createKeyMessage([['Content', 'application/custom']]));

                const headers = keySystem.getRequestHeadersFromMessage(message);

                expect(headers).toEqual({ 'Content-Type': 'application/custom' });
            });

            it('adds the text/xml Content-Type when the message has no Content-Type header', () => {
                const message = toUtf16(createKeyMessage([['SOAPAction', SOAP_ACTION]]));

                const headers = keySystem.getRequestHeadersFromMessage(message);

                expect(headers).toEqual({ 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: SOAP_ACTION });
            });

            it('returns only the text/xml Content-Type for a message with an odd number of bytes', () => {
                const message = toOddUtf8(createKeyMessage([['SOAPAction', SOAP_ACTION]]));

                const headers = keySystem.getRequestHeadersFromMessage(message);

                expect(headers).toEqual({ 'Content-Type': 'text/xml; charset=utf-8' });
            });

            it('parses a UTF-8 message with an odd number of bytes when the format detection is disabled', () => {
                disableMessageFormatDetection();
                keySystem.setPlayReadyMessageFormat('utf-8');
                const message = toOddUtf8(createKeyMessage([['SOAPAction', SOAP_ACTION]]));

                const headers = keySystem.getRequestHeadersFromMessage(message);

                expect(headers).toEqual({ 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: SOAP_ACTION });
            });
        });

        describe('getLicenseRequestFromMessage', () => {
            it('returns the decoded challenge of a UTF-16 PlayReadyKeyMessage', () => {
                const message = toUtf16(createKeyMessage([]));

                expect(keySystem.getLicenseRequestFromMessage(message)).toBe(CHALLENGE);
            });

            it('returns a message that is not a PlayReadyKeyMessage unchanged', () => {
                // A raw challenge, as sent by CDMs that do not wrap it (e.g. LG smart TVs)
                const message = toUtf16('<soap:Envelope></soap:Envelope>');

                expect(keySystem.getLicenseRequestFromMessage(message)).toBe(message);
            });

            it('returns a message with an odd number of bytes unchanged', () => {
                const message = toOddUtf8(createKeyMessage([]));

                expect(keySystem.getLicenseRequestFromMessage(message)).toBe(message);
            });

            it('decodes the challenge of a UTF-8 message when the format detection is disabled', () => {
                disableMessageFormatDetection();
                keySystem.setPlayReadyMessageFormat('utf-8');
                const message = toOddUtf8(createKeyMessage([]));

                expect(keySystem.getLicenseRequestFromMessage(message)).toBe(CHALLENGE);
            });

            it('returns null when the challenge is empty', () => {
                // An empty CDATA section is a child node with an empty value
                const message = toUtf16(createKeyMessage([], '<![CDATA[]]>'));

                expect(keySystem.getLicenseRequestFromMessage(message)).toBeNull();
            });
        });

        describe('getLicenseServerURLFromInitData', () => {
            [
                {
                    title: 'the LA_URL',
                    data: '<LA_URL>https://la.example.com/</LA_URL><LUI_URL>https://lui.example.com/</LUI_URL>',
                    url: 'https://la.example.com/'
                },
                {
                    title: 'the LUI_URL when there is no LA_URL',
                    data: '<LUI_URL>https://lui.example.com/</LUI_URL>',
                    url: 'https://lui.example.com/'
                }
            ].forEach(({ title, data, url }) => {
                it(`returns ${title} of the PlayReady Header`, () => {
                    const initData = createPlayReadyObject([{ type: 1, value: createWrmHeader(data) }]);

                    expect(keySystem.getLicenseServerURLFromInitData(initData)).toBe(url);
                });
            });

            it('skips records that are not a PlayReady Header', () => {
                const initData = createPlayReadyObject([
                    { type: 3, value: [0x01, 0x02, 0x03, 0x04] },
                    { type: 1, value: createWrmHeader('<LA_URL>https://la.example.com/</LA_URL>') }
                ]);

                expect(keySystem.getLicenseServerURLFromInitData(initData)).toBe('https://la.example.com/');
            });

            [
                {
                    title: 'the LUI_URL when the LA_URL is empty',
                    data: '<LA_URL><![CDATA[]]></LA_URL><LUI_URL>https://lui.example.com/</LUI_URL>',
                    url: 'https://lui.example.com/'
                },
                {
                    title: 'null when LA_URL and LUI_URL are empty',
                    data: '<LA_URL><![CDATA[]]></LA_URL><LUI_URL><![CDATA[]]></LUI_URL>',
                    url: null
                }
            ].forEach(({ title, data, url }) => {
                // An empty CDATA section is a child node with an empty value
                it(`returns ${title} in a CDATA section`, () => {
                    const initData = createPlayReadyObject([{ type: 1, value: createWrmHeader(data) }]);

                    expect(keySystem.getLicenseServerURLFromInitData(initData)).toBe(url);
                });
            });

            it('returns null when the PlayReady Header has no URL', () => {
                const initData = createPlayReadyObject([{ type: 1, value: createWrmHeader('<KID>a2lk</KID>') }]);

                expect(keySystem.getLicenseServerURLFromInitData(initData)).toBeNull();
            });

            it('returns the LA_URL of a PlayReady Object in an ArrayBuffer of another window', () => {
                const initData = arrayBufferFromOtherWindow(createPlayReadyObject([
                    { type: 1, value: createWrmHeader('<LA_URL>https://la.example.com/</LA_URL>') }
                ]));

                expect(initData instanceof ArrayBuffer).toBe(false);
                expect(keySystem.getLicenseServerURLFromInitData(initData)).toBe('https://la.example.com/');
            });

            it('returns the LUI_URL when the LA_URL element is empty', () => {
                const initData = createPlayReadyObject([{
                    type: 1,
                    value: createWrmHeader('<LA_URL></LA_URL><LUI_URL>https://lui.example.com/</LUI_URL>')
                }]);

                expect(keySystem.getLicenseServerURLFromInitData(initData)).toBe('https://lui.example.com/');
            });

            it('returns the LA_URL of a PlayReady Header after a PlayReady Header without a URL', () => {
                const initData = createPlayReadyObject([
                    { type: 1, value: createWrmHeader('<KID>a2lk</KID>') },
                    { type: 1, value: createWrmHeader('<LA_URL>https://la.example.com/</LA_URL>') }
                ]);

                expect(keySystem.getLicenseServerURLFromInitData(initData)).toBe('https://la.example.com/');
            });

            describe('with init data that does not hold complete records', () => {
                const validObject = createPlayReadyObject([
                    { type: 1, value: createWrmHeader('<LA_URL>https://la.example.com/</LA_URL>') }
                ]);

                function withRecordCount(pro, recordCount) {
                    const copy = pro.slice(0);
                    new DataView(copy).setUint16(4, recordCount, true);
                    return copy;
                }

                [
                    { title: 'null', initData: null },
                    { title: 'a Uint8Array', initData: new Uint8Array(validObject) },
                    { title: 'data shorter than the record count', initData: validObject.slice(0, 5) },
                    { title: 'a record count larger than the records in the data', initData: withRecordCount(createPlayReadyObject([]), 3) },
                    { title: 'a record header that ends after the data', initData: validObject.slice(0, 8) },
                    { title: 'a PlayReady Header that ends after the data', initData: validObject.slice(0, validObject.byteLength - 2) },
                    { title: 'a PlayReady Header with an odd length', initData: createPlayReadyObject([{ type: 1, value: new Uint8Array(7) }]) }
                ].forEach(({ title, initData }) => {
                    it(`returns null for ${title}`, () => {
                        expect(keySystem.getLicenseServerURLFromInitData(initData)).toBeNull();
                    });
                });
            });
        });
    });
});
