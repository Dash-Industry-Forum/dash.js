import { describe, it, beforeEach, expect } from 'vite-plus/test';
import PlayReady from '../../../../src/streaming/protection/servers/PlayReady.js';
import FileLoader from '../../helpers/FileLoader.js';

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

    it('returns the same instance for the same context', () => {
        expect(PlayReady(context).getInstance()).toBe(licenseServerData);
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
    });

    describe('getErrorResponse', () => {
        it('returns code, name and message of a SOAP fault', async () => {
            const response = await FileLoader.loadArrayBufferFile('/data/licence/playreadySoapErrorLicence.txt');

            const errorResponse = licenseServerData.getErrorResponse(response);

            expect(errorResponse).toBe('code: 0x8004C600, name: PFS_LICENSE_CREATION_FAILURE, message: Problème lors ' +
                'de l\'acquisition de la licence. Merci de réessayer ultérieurement.');
        });
    });
});
