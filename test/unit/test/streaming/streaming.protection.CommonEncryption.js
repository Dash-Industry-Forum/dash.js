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

    describe('getPSSHData', () => {
        const SYSTEM_ID = [0xed, 0xef, 0x8b, 0xa9, 0x79, 0xd6, 0x4a, 0xce,
            0xa3, 0xc8, 0x27, 0xdc, 0xd5, 0x1d, 0x21, 0xed];
        const DATA = [1, 2, 3, 4];

        // A pssh box: size, 'pssh', version and flags, system ID, for version 1 the key ID count and key IDs,
        // data size, data
        function createPsshBox({ version = 0, keyIdCount = 0, data = DATA, size } = {}) {
            const keyIdBytes = version === 1 ? 4 + 16 * keyIdCount : 0;
            const box = new Uint8Array(32 + keyIdBytes + data.length);
            const view = new DataView(box.buffer);
            view.setUint32(0, size === undefined ? box.length : size);
            view.setUint32(4, 0x70737368);
            view.setUint8(8, version);
            box.set(SYSTEM_ID, 12);
            if (version === 1) {
                view.setUint32(28, keyIdCount);
            }
            view.setUint32(28 + keyIdBytes, data.length);
            box.set(data, 32 + keyIdBytes);
            return box;
        }

        [
            { description: 'a version 0 pssh box', box: createPsshBox() },
            { description: 'a version 1 pssh box', box: createPsshBox({ version: 1, keyIdCount: 2 }) },
            { description: 'a pssh box with size 0', box: createPsshBox({ size: 0 }) }
        ].forEach(({ description, box }) => {
            it(`returns the data of ${description}`, () => {
                const psshData = CommonEncryption.getPSSHData(box.buffer);

                expect(psshData).to.be.instanceOf(ArrayBuffer);
                expect(Array.from(new Uint8Array(psshData))).to.deep.equal(DATA);
            });
        });

        it('returns empty data for a pssh box without data', () => {
            const psshData = CommonEncryption.getPSSHData(createPsshBox({ data: [] }).buffer);

            expect(psshData.byteLength).to.equal(0);
        });

        [
            { description: 'null', initData: null },
            { description: 'a Uint8Array', initData: createPsshBox() },
            { description: 'data shorter than the pssh header', initData: createPsshBox().buffer.slice(0, 31) },
            { description: 'a box that is not a pssh box', initData: (() => {
                const box = createPsshBox();
                new DataView(box.buffer).setUint32(4, 0x66726565);
                return box.buffer;
            })() },
            { description: 'a pssh box with a 64-bit size', initData: createPsshBox({ size: 1 }).buffer },
            { description: 'a version 1 pssh box without room for the key ID count',
                initData: createPsshBox({ version: 1 }).buffer.slice(0, 30) },
            { description: 'a version 1 pssh box whose key IDs end after the data',
                initData: createPsshBox({ version: 1, keyIdCount: 1 }).buffer.slice(0, 40) },
            { description: 'a version 1 pssh box with a key ID count that ends after the data',
                initData: (() => {
                    const box = createPsshBox({ version: 1 });
                    new DataView(box.buffer).setUint32(28, 0xffffffff);
                    return box.buffer;
                })() }
        ].forEach(({ description, initData }) => {
            it(`returns null for ${description}`, () => {
                expect(CommonEncryption.getPSSHData(initData)).to.be.null;
            });
        });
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

        // The 64-bit size that follows the box type of a box with size 1
        function largeSize(size) {
            const bytes = new Uint8Array(8);
            const view = new DataView(bytes.buffer);
            view.setUint32(0, Math.floor(size / 0x100000000));
            view.setUint32(4, size % 0x100000000);
            return bytes;
        }

        function withSize(box, size) {
            const copy = box.slice();
            new DataView(copy.buffer).setUint32(0, size);
            return copy;
        }

        [
            { description: 'a box with a size below the header size', trailer: concat(boxHeader(4, 'free'), new Uint8Array(8)) },
            { description: 'a box with a 64-bit size below the header size', trailer: concat(boxHeader(1, 'free'), largeSize(8)) },
            { description: 'a box with a 64-bit size and no room for it', trailer: concat(boxHeader(1, 'free'), new Uint8Array(4)) },
            { description: 'trailing bytes too short for a box header', trailer: new Uint8Array(3) }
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

        [null, undefined].forEach((data) => {
            it(`returns an empty object for ${data}`, () => {
                expect(CommonEncryption.parsePSSHList(data)).to.deep.equal({});
            });
        });

        it('returns a last pssh box that ends after the data up to the end of the data', () => {
            const playReadyBox = createPsshBox(PLAYREADY_UUID);
            const widevineBox = withSize(createPsshBox(WIDEVINE_UUID), 60);

            const psshList = CommonEncryption.parsePSSHList(concat(playReadyBox, widevineBox).buffer);

            expect(Object.keys(psshList)).to.deep.equal([PLAYREADY_UUID, WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).to.deep.equal(widevineBox);
        });

        it('skips a pssh box that ends after the data but is shorter than the pssh header in the data', () => {
            const widevineBox = createPsshBox(WIDEVINE_UUID);
            const cutPlayReadyBox = withSize(createPsshBox(PLAYREADY_UUID), 60).subarray(0, 20);

            const psshList = CommonEncryption.parsePSSHList(concat(widevineBox, cutPlayReadyBox).buffer);

            expect(Object.keys(psshList)).to.deep.equal([WIDEVINE_UUID]);
        });

        it('skips a box with a 64-bit size and parses the boxes after it', () => {
            const playReadyBox = createPsshBox(PLAYREADY_UUID);
            const widevineBox = createPsshBox(WIDEVINE_UUID);
            const largeSizeBox = concat(boxHeader(1, 'free'), largeSize(24), new Uint8Array(8));

            const psshList = CommonEncryption.parsePSSHList(concat(playReadyBox, largeSizeBox, widevineBox).buffer);

            expect(Object.keys(psshList)).to.deep.equal([PLAYREADY_UUID, WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).to.deep.equal(widevineBox);
        });

        it('skips a pssh box with a 64-bit size', () => {
            const widevineBox = createPsshBox(WIDEVINE_UUID);
            const playReadyBox = createPsshBox(PLAYREADY_UUID);
            const largeSizePlayReadyBox = concat(boxHeader(1, 'pssh'), largeSize(16 + playReadyBox.length - 8), playReadyBox.subarray(8));

            const psshList = CommonEncryption.parsePSSHList(concat(largeSizePlayReadyBox, widevineBox).buffer);

            expect(Object.keys(psshList)).to.deep.equal([WIDEVINE_UUID]);
        });

        it('does not return bytes outside a Uint8Array view for a box that ends after the view', () => {
            const playReadyBox = createPsshBox(PLAYREADY_UUID);
            const widevineBox = withSize(createPsshBox(WIDEVINE_UUID), 60);
            const data = concat(playReadyBox, widevineBox, playReadyBox);
            const view = data.subarray(playReadyBox.length, playReadyBox.length + widevineBox.length);

            const psshList = CommonEncryption.parsePSSHList(view);

            expect(Object.keys(psshList)).to.deep.equal([WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).to.deep.equal(widevineBox);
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

        describe('with random init data', () => {
            const SYSTEM_IDS = [WIDEVINE_UUID, PLAYREADY_UUID, '1077efec-c0b2-4d02-ace3-3c1e52e2fb4b'];
            const PADDING = 0xee;

            // Seeded pseudo random numbers (mulberry32), so a failing case can be reproduced
            function seededRandom(seed) {
                return () => {
                    seed = (seed + 0x6D2B79F5) | 0;
                    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
                    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
                    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
                };
            }

            function randomInt(random, max) {
                return Math.floor(random() * max);
            }

            function randomBytes(random, length) {
                return Uint8Array.from({ length }, () => randomInt(random, 256));
            }

            // A version 0 or 1 pssh box (version 1 has a key ID list) with random data
            function randomPsshBox(random, systemId) {
                const version = randomInt(random, 2);
                const keyIds = version === 1 ? randomBytes(random, 16 * randomInt(random, 3)) : new Uint8Array(0);
                const data = randomBytes(random, randomInt(random, 24));
                const box = new Uint8Array(32 + (version === 1 ? 4 + keyIds.length : 0) + data.length);
                const view = new DataView(box.buffer);
                view.setUint32(0, box.length);
                view.setUint32(4, 0x70737368);
                view.setUint8(8, version);
                box.set(systemId.replace(/-/g, '').match(/../g).map((byte) => parseInt(byte, 16)), 12);
                let offset = 28;
                if (version === 1) {
                    view.setUint32(offset, keyIds.length / 16);
                    box.set(keyIds, offset + 4);
                    offset += 4 + keyIds.length;
                }
                view.setUint32(offset, data.length);
                box.set(data, offset + 4);
                return box;
            }

            // A valid list of pssh and other boxes, and the pssh boxes it holds per system ID (the last one wins)
            function randomBoxList(random) {
                const boxes = [];
                const expected = {};
                const count = randomInt(random, 5);
                for (let i = 0; i < count; i++) {
                    if (random() < 0.7) {
                        const systemId = SYSTEM_IDS[randomInt(random, SYSTEM_IDS.length)];
                        const box = randomPsshBox(random, systemId);
                        boxes.push(box);
                        expected[systemId] = box;
                    } else {
                        const length = 8 + randomInt(random, 24);
                        boxes.push(concat(boxHeader(length, 'free'), randomBytes(random, length - 8)));
                    }
                }
                // The last box may use size 0, "extends to the end of the data"
                if (boxes.length > 0 && random() < 0.2) {
                    new DataView(boxes[boxes.length - 1].buffer).setUint32(0, 0);
                }
                return { data: concat(...boxes), expected };
            }

            // Truncates the data, overwrites random bytes, or writes a random box size
            function corrupt(random, data) {
                const kind = randomInt(random, 3);
                if (kind === 0) {
                    return data.slice(0, randomInt(random, data.length + 1));
                }
                const result = data.slice();
                const view = new DataView(result.buffer);
                const changes = 1 + randomInt(random, 4);
                for (let i = 0; i < changes && result.length > 0; i++) {
                    if (kind === 1) {
                        result[randomInt(random, result.length)] = randomInt(random, 256);
                    } else if (result.length >= 4) {
                        const sizes = [0, 1, 7, 8, 31, 32, result.length, result.length + 1, 0xffffffff,
                            randomInt(random, 128)];
                        view.setUint32(randomInt(random, result.length - 3), sizes[randomInt(random, sizes.length)]);
                    }
                }
                return result;
            }

            // Passes the data as an ArrayBuffer, or as a view between padding bytes of its buffer
            function asInput(random, data) {
                if (random() < 0.5) {
                    return { input: data.slice().buffer, bytes: data };
                }
                const before = randomInt(random, 40);
                const buffer = new Uint8Array(before + data.length + randomInt(random, 40)).fill(PADDING);
                buffer.set(data, before);
                return { input: buffer.subarray(before, before + data.length), bytes: data };
            }

            function hex(bytes) {
                return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
            }

            // Each returned box must be a copy of a range of the input bytes, be a pssh box that is at least as long
            // as its header, and carry the system ID it is listed under
            function checkReturnedBoxes(psshList, bytes) {
                const problems = [];
                Object.entries(psshList).forEach(([systemId, box]) => {
                    const boxBytes = new Uint8Array(box);
                    const boxHex = hex(boxBytes);
                    const inside = Array.from({ length: bytes.length - boxBytes.length + 1 }, (_, offset) => offset)
                        .some((offset) => hex(bytes.subarray(offset, offset + boxBytes.length)) === boxHex);
                    const isPssh = boxBytes.length >= 32 && new DataView(box).getUint32(4) === 0x70737368;
                    const idMatches = isPssh && hex(boxBytes.subarray(12, 28)) === systemId.replace(/-/g, '');
                    if (!(box instanceof ArrayBuffer) || !inside || !isPssh || !idMatches) {
                        problems.push({ systemId, box: boxHex, inside, isPssh, idMatches });
                    }
                });
                return problems;
            }

            [1, 2, 3].forEach((seed) => {
                it(`returns exactly the pssh boxes of valid lists (seed ${seed})`, () => {
                    const random = seededRandom(seed);
                    const failures = [];
                    for (let i = 0; i < 300; i++) {
                        const { data, expected } = randomBoxList(random);
                        const { input } = asInput(random, data);
                        const psshList = CommonEncryption.parsePSSHList(input);
                        const actual = Object.entries(psshList).map(([id, box]) => [id, hex(new Uint8Array(box))]);
                        const wanted = Object.entries(expected).map(([id, box]) => [id, hex(box)]);
                        if (JSON.stringify(actual.sort()) !== JSON.stringify(wanted.sort())) {
                            failures.push({ case: i, data: hex(data), actual, wanted });
                        }
                    }
                    expect(failures).to.deep.equal([]);
                });

                it(`never throws and returns only pssh boxes from inside the input for corrupted lists (seed ${seed})`, () => {
                    const random = seededRandom(seed);
                    const failures = [];
                    for (let i = 0; i < 500; i++) {
                        const { input, bytes } = asInput(random, corrupt(random, randomBoxList(random).data));
                        try {
                            const problems = checkReturnedBoxes(CommonEncryption.parsePSSHList(input), bytes);
                            if (problems.length > 0) {
                                failures.push({ case: i, data: hex(bytes), problems });
                            }
                        } catch (e) {
                            failures.push({ case: i, data: hex(bytes), error: String(e) });
                        }
                    }
                    expect(failures).to.deep.equal([]);
                });
            });
        });
    });
})
