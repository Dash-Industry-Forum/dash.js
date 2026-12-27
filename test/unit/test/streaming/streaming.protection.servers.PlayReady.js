import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import PlayReady from '../../../../src/streaming/protection/servers/PlayReady.js';
import FileLoader from '../../helpers/FileLoader.js';

const SOAP_NS = 'http://schemas.xmlsoap.org/soap/envelope/';

// SOAP response of the PlayReady test server, UTF-8 encoded
function createSoapResponse(body) {
    return new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?>' +
        `<soap:Envelope xmlns:soap="${SOAP_NS}"><soap:Body>${body}</soap:Body></soap:Envelope>`).buffer;
}

function createFault(faultstring, detail = '') {
    return `<soap:Fault><faultcode>soap:Server</faultcode><faultstring>${faultstring}</faultstring>${detail}` +
        '</soap:Fault>';
}

describe('PlayReady', () => {
    let context;
    let licenseServerData;

    function createUnderTest() {
        return PlayReady(context).getInstance();
    }

    beforeEach(() => {
        context = {};
        licenseServerData = createUnderTest();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('returns the same instance for the same context', () => {
        expect(PlayReady(context).getInstance()).toBe(licenseServerData);
    });

    it('returns the URL unchanged from getServerURLFromMessage', () => {
        const url = 'https://test.playready.microsoft.com/service/rightsmanager.asmx';

        expect(licenseServerData.getServerURLFromMessage(url, new ArrayBuffer(4), 'license-request')).toBe(url);
    });

    it('returns POST as HTTP method', () => {
        expect(licenseServerData.getHTTPMethod('license-request')).toBe('POST');
    });

    it('returns arraybuffer as response type', () => {
        expect(licenseServerData.getResponseType('com.microsoft.playready')).toBe('arraybuffer');
    });

    describe('getLicenseMessage', () => {
        [
            { title: 'a SOAP license response', file: 'playreadySoapOKLicence.txt' },
            { title: 'an invalid SOAP license response', file: 'playreadyInvalidLicence.txt' }
        ].forEach(({ title, file }) => {
            it(`returns ${title} unchanged`, async () => {
                const response = await FileLoader.loadArrayBufferFile(`/data/licence/${file}`);

                const licenseMessage = licenseServerData.getLicenseMessage(response);

                expect(licenseMessage).toBe(response);
            });
        });

        it('returns null for a SOAP fault', async () => {
            const response = await FileLoader.loadArrayBufferFile('/data/licence/playreadySoapErrorLicence.txt');

            expect(licenseServerData.getLicenseMessage(response)).toBeNull();
        });

        it('returns a SOAP fault unchanged when the browser has no DOMParser', () => {
            vi.stubGlobal('DOMParser', undefined);
            const response = createSoapResponse(createFault('PFS_LICENSE_CREATION_FAILURE'));

            expect(licenseServerData.getLicenseMessage(response)).toBe(response);
        });
    });

    describe('getErrorResponse', () => {
        it('returns code, name and message of a SOAP fault', async () => {
            const response = await FileLoader.loadArrayBufferFile('/data/licence/playreadySoapErrorLicence.txt');

            const errorResponse = licenseServerData.getErrorResponse(response);

            expect(errorResponse).toBe('code: 0x8004C600, name: PFS_LICENSE_CREATION_FAILURE, message: Problème lors ' +
                'de l\'acquisition de la licence. Merci de réessayer ultérieurement.');
        });

        it('returns the response text when it is not a SOAP fault', async () => {
            const response = await FileLoader.loadArrayBufferFile('/data/licence/playreadyInvalidLicence.txt');

            expect(licenseServerData.getErrorResponse(response)).toBe('0123456789');
        });

        it('returns an empty code when the SOAP fault has no detail', () => {
            const response = createSoapResponse(createFault('PFS_LICENSE_CREATION_FAILURE'));

            expect(licenseServerData.getErrorResponse(response)).toBe('code: , name: PFS_LICENSE_CREATION_FAILURE');
        });

        it('returns null as name when the faultstring is empty', () => {
            const response = createSoapResponse(createFault(''));

            expect(licenseServerData.getErrorResponse(response)).toBe('code: , name: null');
        });

        it('returns null as code when the exception has no status code and no message', () => {
            const detail = '<detail><Exception></Exception></detail>';
            const response = createSoapResponse(createFault('PFS_LICENSE_CREATION_FAILURE', detail));

            expect(licenseServerData.getErrorResponse(response)).toBe('code: null, name: PFS_LICENSE_CREATION_FAILURE');
        });

        it('leaves out a message without brackets', () => {
            const detail = '<detail><Exception><StatusCode>0x8004C600</StatusCode><Message>Server busy</Message>' +
                '</Exception></detail>';
            const response = createSoapResponse(createFault('PFS_LICENSE_CREATION_FAILURE', detail));

            const errorResponse = licenseServerData.getErrorResponse(response);

            // Current behaviour, not the intended one (#5258): without "[...]" the substring between the brackets is
            // empty, so a plain exception message is dropped
            expect(errorResponse).toBe('code: 0x8004C600, name: PFS_LICENSE_CREATION_FAILURE');
        });

        it('returns empty code and name when the browser has no DOMParser', () => {
            vi.stubGlobal('DOMParser', undefined);
            const response = createSoapResponse(createFault('PFS_LICENSE_CREATION_FAILURE'));

            expect(licenseServerData.getErrorResponse(response)).toBe('code: , name: ');
        });

        [
            { title: 'a SOAP body without fault', body: '<AcquireLicenseResponse/>' },
            { title: 'a SOAP fault detail without exception', body: createFault('FAILURE', '<detail></detail>') }
        ].forEach(({ title, body }) => {
            it(`throws a TypeError for ${title}`, () => {
                const response = createSoapResponse(body);

                // Current behaviour, not the intended one (#5258): getElementsByTagName(...)[0] is undefined, not
                // null, so the "=== null" and "!== null" checks let the parser read properties of undefined
                expect(() => licenseServerData.getErrorResponse(response)).toThrow(TypeError);
            });
        });
    });
});
