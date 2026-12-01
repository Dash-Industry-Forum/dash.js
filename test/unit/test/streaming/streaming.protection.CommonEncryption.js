import CommonEncryption from '../../../../src/streaming/protection/CommonEncryption.js';
import Base64 from '../../../../externals/base64.js';

import {expect} from 'chai';

let cpData;

describe('CommonEncryption', () => {

    beforeEach(() => {
        cpData = {
            'pssh': {
                '__text': 'AAAANHBzc2gAAAAA7e+LqXnWSs6jyCfc1R0h7QAAABQIARABGgZlbHV2aW8iBmVsdXZpbw=='
            },
            'value': 'Widevine',
            'schemeIdUri': 'urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed',
            'KID': null
        };
    });

    describe('parseInitDataFromContentProtection', () => {

        it('should return null if no init data is available in the ContentProtection element', () => {
            cpData = {};
            const result = CommonEncryption.parseInitDataFromContentProtection(cpData, Base64);

            expect(result).to.be.null; // jshint ignore:line
        });

        it('should return base64 decoded string if init data is available in the ContentProtection element', () => {
            const result = CommonEncryption.parseInitDataFromContentProtection(cpData, Base64);
            const expectedByteLength = Base64.decodeArray(cpData.pssh.__text).buffer.byteLength;

            expect(result.byteLength).to.equal(expectedByteLength);
        });

        it('should remove newlines and return base64 decoded string if init data is available in the ContentProtection element', () => {
            const expectedByteLength = Base64.decodeArray(cpData.pssh.__text).buffer.byteLength;
            cpData.pssh.__text = '\nAAAANHBzc2gAAAAA7e+LqXnWSs6jyCfc1R0h7QAAABQIARABGgZlbHV2aW8iBmVsdXZpbw==\n';
            const originalByteLength = Base64.decodeArray(cpData.pssh.__text).buffer.byteLength;
            const result = CommonEncryption.parseInitDataFromContentProtection(cpData, Base64);

            expect(originalByteLength).to.not.equal(result.byteLength);
            expect(result.byteLength).to.equal(expectedByteLength);
        });

        it('should remove whitespaces and return base64 decoded string if init data is available in the ContentProtection element', () => {
            const expectedByteLength = Base64.decodeArray(cpData.pssh.__text).buffer.byteLength;
            cpData.pssh.__text = 'AAAANHBzc2gAAAAA7e+LqXnWSs6jy          Cfc1R0h7QAAABQIARABGgZlbHV2aW8iBmVsdXZpbw==';
            const originalByteLength = Base64.decodeArray(cpData.pssh.__text).buffer.byteLength;
            const result = CommonEncryption.parseInitDataFromContentProtection(cpData, Base64);

            expect(originalByteLength).to.not.equal(result.byteLength);
            expect(result.byteLength).to.equal(expectedByteLength);
        });

        it('should remove whitespaces and newlines and return base64 decoded string if init data is available in the ContentProtection element', () => {
            const expectedByteLength = Base64.decodeArray(cpData.pssh.__text).buffer.byteLength;
            cpData.pssh.__text = '\n\n\nAAAANHBzc2gAAAAA7e+LqXnWSs6jy          Cfc1R0h7QAAABQIARABGgZlbHV2aW8iBmVsdXZpbw==\n\n';
            const originalByteLength = Base64.decodeArray(cpData.pssh.__text).buffer.byteLength;
            const result = CommonEncryption.parseInitDataFromContentProtection(cpData, Base64);

            expect(originalByteLength).to.not.equal(result.byteLength);
            expect(result.byteLength).to.equal(expectedByteLength);
        });

    });

    describe('getLicenseServerUrlFromMediaInfo', () => {
        let mediaInfo;
        let schemeIdUri = 'abcd-efgh';

        beforeEach(() => {
            mediaInfo = [{
                contentProtection: [
                    {
                        schemeIdUri: schemeIdUri,
                        laUrl: {
                            __prefix: 'dashif',
                            __text: 'license-server-url'
                        }
                    }
                ]
            }]
        });

        afterEach(() => {
            mediaInfo = null;
        })

        it('should return null in case the schemeIdUri does not match', () => {
            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, 'nomatch');

            expect(result).to.be.null;
        });

        it('should return null if license server url is empty', () => {
            mediaInfo[0].contentProtection[0].laUrl.__text = '';
            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, schemeIdUri);

            expect(result).to.be.null;
        })

        it('should return null if wrong prefix', () => {
            mediaInfo[0].contentProtection[0].laUrl.__prefix = 'wrongprefix';
            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, schemeIdUri);

            expect(result).to.be.null;
        })

        it('should return null if wrong attribute', () => {
            delete mediaInfo[0].contentProtection[0].laUrl;
            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, schemeIdUri);

            expect(result).to.be.null;
        })

        it('should return valid license server for dashif:laurl', () => {
            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, schemeIdUri);

            expect(result).to.be.equal('license-server-url');
        })

        it('should return valid license server for clearkey:laurl', () => {
            mediaInfo[0].contentProtection[0].__prefix = 'clearkey'
            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, schemeIdUri);

            expect(result).to.be.equal('license-server-url');
        })

        it('should return valid license server for ck:laurl', () => {
            mediaInfo[0].contentProtection[0].__prefix = 'ck'
            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, schemeIdUri);

            expect(result).to.be.equal('license-server-url');
        })

    });

    describe('parsePSSHList', () => {
        const WIDEVINE_UUID = 'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed';
        const PLAYREADY_UUID = '9a04f079-9840-4286-ab92-e65be0885f95';

        // Version 0 pssh box with four bytes of data: size, 'pssh', version and flags, system id, data size, data
        function createPsshBox(systemId) {
            const box = new Uint8Array(36);
            const view = new DataView(box.buffer);
            view.setUint32(0, box.length);
            view.setUint32(4, 0x70737368);
            box.set(systemId.replace(/-/g, '').match(/../g).map((byte) => parseInt(byte, 16)), 12);
            view.setUint32(28, 4);
            box.set([1, 2, 3, 4], 32);
            return box;
        }

        function concat(...parts) {
            const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
            let offset = 0;
            parts.forEach((part) => {
                result.set(part, offset);
                offset += part.length;
            });
            return result;
        }

        function boxHeader(size, type) {
            const header = new Uint8Array(8);
            const view = new DataView(header.buffer);
            view.setUint32(0, size);
            header.set(Array.from(type, (char) => char.charCodeAt(0)), 4);
            return header;
        }

        function withSize(box, size) {
            const copy = box.slice();
            new DataView(copy.buffer).setUint32(0, size);
            return copy;
        }

        [
            { description: 'a box with a size below the header size', trailer: concat(boxHeader(4, 'free'), new Uint8Array(8)) },
            { description: 'a box with a 64-bit size', trailer: concat(boxHeader(1, 'pssh'), new Uint8Array(8)) },
            { description: 'trailing bytes too short for a box header', trailer: new Uint8Array(3) },
            { description: 'a box that ends after the data', trailer: withSize(createPsshBox(PLAYREADY_UUID), 60) }
        ].forEach(({ description, trailer }) => {
            it(`stops at ${description} and returns the boxes before it`, () => {
                const widevineBox = createPsshBox(WIDEVINE_UUID);

                const psshList = CommonEncryption.parsePSSHList(concat(widevineBox, trailer).buffer);

                expect(Object.keys(psshList)).to.deep.equal([WIDEVINE_UUID]);
                expect(new Uint8Array(psshList[WIDEVINE_UUID])).to.deep.equal(widevineBox);
            });
        });

        it('parses a last pssh box with size 0 up to the end of the data', () => {
            const playReadyBox = createPsshBox(PLAYREADY_UUID);
            const widevineBox = createPsshBox(WIDEVINE_UUID);

            const psshList = CommonEncryption.parsePSSHList(concat(playReadyBox, withSize(widevineBox, 0)).buffer);

            expect(Object.keys(psshList)).to.deep.equal([PLAYREADY_UUID, WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).to.deep.equal(withSize(widevineBox, 0));
        });

        it('skips a box with size 0 that is not a pssh box', () => {
            const widevineBox = createPsshBox(WIDEVINE_UUID);

            const psshList = CommonEncryption.parsePSSHList(concat(widevineBox, boxHeader(0, 'free'), new Uint8Array(8)).buffer);

            expect(Object.keys(psshList)).to.deep.equal([WIDEVINE_UUID]);
        });

        it('skips a pssh box that is shorter than the pssh header', () => {
            const widevineBox = createPsshBox(WIDEVINE_UUID);
            const playReadyBox = createPsshBox(PLAYREADY_UUID);

            const psshList = CommonEncryption.parsePSSHList(concat(boxHeader(16, 'pssh'), new Uint8Array(8), widevineBox, boxHeader(16, 'pssh'), new Uint8Array(8), playReadyBox).buffer);

            expect(Object.keys(psshList)).to.deep.equal([WIDEVINE_UUID, PLAYREADY_UUID]);
        });

        it('does not return bytes outside a Uint8Array view for a box that ends after the view', () => {
            const playReadyBox = createPsshBox(PLAYREADY_UUID);
            const data = concat(playReadyBox, withSize(createPsshBox(WIDEVINE_UUID), 60), playReadyBox);
            const view = data.subarray(playReadyBox.length, 2 * playReadyBox.length);

            const psshList = CommonEncryption.parsePSSHList(view);

            expect(psshList).to.deep.equal({});
        });

        it('parses only the bytes of a Uint8Array that is a view on a part of its buffer', () => {
            const playReadyBox = createPsshBox(PLAYREADY_UUID);
            const widevineBox = createPsshBox(WIDEVINE_UUID);
            const data = concat(playReadyBox, widevineBox, playReadyBox);
            const view = data.subarray(playReadyBox.length, playReadyBox.length + widevineBox.length);

            const psshList = CommonEncryption.parsePSSHList(view);

            expect(Object.keys(psshList)).to.deep.equal([WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).to.deep.equal(widevineBox);
        });

        it('parses all pssh boxes of an ArrayBuffer', () => {
            const playReadyBox = createPsshBox(PLAYREADY_UUID);
            const widevineBox = createPsshBox(WIDEVINE_UUID);

            const psshList = CommonEncryption.parsePSSHList(concat(playReadyBox, widevineBox).buffer);

            expect(Object.keys(psshList)).to.deep.equal([PLAYREADY_UUID, WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[PLAYREADY_UUID])).to.deep.equal(playReadyBox);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).to.deep.equal(widevineBox);
        });
    });
})
