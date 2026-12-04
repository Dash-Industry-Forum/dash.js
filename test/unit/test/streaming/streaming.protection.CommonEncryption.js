import { describe, it, beforeEach, expect } from 'vite-plus/test';
import CommonEncryption from '../../../../src/streaming/protection/CommonEncryption.js';
import ProtectionConstants from '../../../../src/streaming/constants/ProtectionConstants.js';
import Base64 from '../../../../externals/base64.js';
import { seededRandom, randomInt, randomBytes } from '../../helpers/SeededRandom.js';
import { arrayBufferFromOtherWindow } from '../../helpers/OtherWindow.js';

const WIDEVINE_UUID = ProtectionConstants.WIDEVINE_UUID;
const PLAYREADY_UUID = ProtectionConstants.PLAYREADY_UUID;
// Every byte below 0x10, so each of the five UUID groups needs its leading zero
const LOW_BYTES_UUID = '00010203-0405-0607-0809-0a0b0c0d0e0f';
const KID_1 = '01234567-89ab-cdef-fedc-ba9876543210';
const KID_2 = 'ffeeddcc-bbaa-9988-7766-554433221100';

function uuidToBytes(uuid) {
    return uuid.replace(/-/g, '').match(/.{2}/g).map((hex) => parseInt(hex, 16));
}

// ISO BMFF box: size (4), type (4), payload
function createBox(type, payload) {
    const box = new Uint8Array(8 + payload.length);
    new DataView(box.buffer).setUint32(0, box.length);
    box.set(Array.from(type).map((c) => c.charCodeAt(0)), 4);
    box.set(payload, 8);
    return box;
}

// pssh box payload: version (1), flags (3), SystemID (16), [version 1: KID count (4), KIDs (16 each)],
// data size (4), data
function createPsshBox(systemId, data, { version = 0, kids = [] } = {}) {
    const kidPart = version === 1 ? [0, 0, 0, kids.length, ...kids.flatMap(uuidToBytes)] : [];
    const payload = [version, 0, 0, 0, ...uuidToBytes(systemId), ...kidPart, 0, 0, 0, data.length, ...data];
    return createBox('pssh', payload);
}

function concat(...boxes) {
    return new Uint8Array(boxes.flatMap((box) => Array.from(box)));
}

// Box header with any size: size (4), type (4)
function boxHeader(size, type) {
    const header = new Uint8Array(8);
    new DataView(header.buffer).setUint32(0, size);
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

// A copy of the box with another value in its size field
function withSize(box, size) {
    const copy = box.slice();
    new DataView(copy.buffer).setUint32(0, size);
    return copy;
}

describe('CommonEncryption', () => {
    const PSSH = 'AAAANHBzc2gAAAAA7e+LqXnWSs6jyCfc1R0h7QAAABQIARABGgZlbHV2aW8iBmVsdXZpbw==';

    describe('findMp4ProtectionElement', () => {
        const MP4_PROTECTION_SCHEME = 'urn:mpeg:dash:mp4protection:2011';

        it('returns null when there are no ContentProtection elements', () => {
            expect(CommonEncryption.findMp4ProtectionElement([])).toBeNull();
        });

        [
            { title: 'cenc', cp: { schemeIdUri: MP4_PROTECTION_SCHEME, value: 'cenc' } },
            { title: 'cbcs', cp: { schemeIdUri: MP4_PROTECTION_SCHEME, value: 'cbcs' } },
            { title: 'upper case values', cp: { schemeIdUri: MP4_PROTECTION_SCHEME.toUpperCase(), value: 'CENC' } }
        ].forEach(({ title, cp }) => {
            it(`returns the mp4protection element for ${title}`, () => {
                const widevine = { schemeIdUri: `urn:uuid:${WIDEVINE_UUID}`, value: 'cenc' };

                const result = CommonEncryption.findMp4ProtectionElement([widevine, cp]);

                expect(result).toBe(cp);
            });
        });

        [
            { title: 'the scheme is not cenc or cbcs', cp: { schemeIdUri: MP4_PROTECTION_SCHEME, value: 'cens' } },
            { title: 'the value is missing', cp: { schemeIdUri: MP4_PROTECTION_SCHEME } },
            { title: 'the schemeIdUri is missing', cp: { value: 'cenc' } },
            { title: 'the schemeIdUri is another one', cp: { schemeIdUri: `urn:uuid:${WIDEVINE_UUID}`, value: 'cenc' } }
        ].forEach(({ title, cp }) => {
            it(`returns null when ${title}`, () => {
                expect(CommonEncryption.findMp4ProtectionElement([cp])).toBeNull();
            });
        });

        it('returns the last element when several elements match', () => {
            const cenc = { schemeIdUri: MP4_PROTECTION_SCHEME, value: 'cenc' };
            const cbcs = { schemeIdUri: MP4_PROTECTION_SCHEME, value: 'cbcs' };

            expect(CommonEncryption.findMp4ProtectionElement([cenc, cbcs])).toBe(cbcs);
        });
    });

    describe('getPSSHData', () => {
        it('returns the data of a version 0 pssh box', () => {
            const box = createPsshBox(WIDEVINE_UUID, [0x0a, 0x0b, 0x0c]);

            const data = CommonEncryption.getPSSHData(box.buffer);

            expect(new Uint8Array(data)).toEqual(new Uint8Array([0x0a, 0x0b, 0x0c]));
        });

        it('skips the KIDs of a version 1 pssh box', () => {
            const box = createPsshBox(WIDEVINE_UUID, [0x0a, 0x0b], { version: 1, kids: [KID_1, KID_2] });

            const data = CommonEncryption.getPSSHData(box.buffer);

            expect(new Uint8Array(data)).toEqual(new Uint8Array([0x0a, 0x0b]));
        });

        it('returns the data of a pssh box in an ArrayBuffer of another window', () => {
            const initData = arrayBufferFromOtherWindow(createPsshBox(WIDEVINE_UUID, [0x0a, 0x0b, 0x0c]).buffer);

            const data = CommonEncryption.getPSSHData(initData);

            expect(initData instanceof ArrayBuffer).toBe(false);
            expect(new Uint8Array(data)).toEqual(new Uint8Array([0x0a, 0x0b, 0x0c]));
        });

        it('returns the data of a pssh box that parsePSSHList found in an ArrayBuffer of another window', () => {
            const initData = arrayBufferFromOtherWindow(createPsshBox(WIDEVINE_UUID, [0x0a, 0x0b]).buffer);

            const pssh = CommonEncryption.parsePSSHList(initData)[WIDEVINE_UUID];

            expect(new Uint8Array(CommonEncryption.getPSSHData(pssh))).toEqual(new Uint8Array([0x0a, 0x0b]));
        });

        it('returns the data of a pssh box with size 0', () => {
            const box = withSize(createPsshBox(WIDEVINE_UUID, [0x0a, 0x0b, 0x0c]), 0);

            const data = CommonEncryption.getPSSHData(box.buffer);

            expect(new Uint8Array(data)).toEqual(new Uint8Array([0x0a, 0x0b, 0x0c]));
        });

        it('returns empty data for a pssh box without data', () => {
            const box = createPsshBox(WIDEVINE_UUID, []);

            const data = CommonEncryption.getPSSHData(box.buffer);

            expect(data).toBeInstanceOf(ArrayBuffer);
            expect(data.byteLength).toBe(0);
        });

        function withKidCount(box, kidCount) {
            const copy = box.slice();
            new DataView(copy.buffer).setUint32(28, kidCount);
            return copy;
        }

        [
            { title: 'null', initData: null },
            { title: 'a Uint8Array', initData: createPsshBox(WIDEVINE_UUID, [0x01]) },
            { title: 'data shorter than the pssh header', initData: createPsshBox(WIDEVINE_UUID, [0x01]).buffer.slice(0, 31) },
            { title: 'a box that is not a pssh box', initData: createBox('free', new Array(28).fill(0)).buffer },
            { title: 'a pssh box with a 64-bit size', initData: withSize(createPsshBox(WIDEVINE_UUID, [0x01]), 1).buffer },
            {
                title: 'a version 1 pssh box without room for the KID count',
                initData: createPsshBox(WIDEVINE_UUID, [], { version: 1 }).buffer.slice(0, 30)
            },
            {
                title: 'a version 1 pssh box whose KIDs end after the data',
                initData: createPsshBox(WIDEVINE_UUID, [0x01], { version: 1, kids: [KID_1] }).buffer.slice(0, 40)
            },
            {
                title: 'a version 1 pssh box with a KID count that ends after the data',
                initData: withKidCount(createPsshBox(WIDEVINE_UUID, [0x01], { version: 1 }), 0xffffffff).buffer
            }
        ].forEach(({ title, initData }) => {
            it(`returns null for ${title}`, () => {
                expect(CommonEncryption.getPSSHData(initData)).toBeNull();
            });
        });
    });

    describe('parsePSSHList', () => {
        [null, undefined].forEach((data) => {
            it(`returns an empty object for ${data}`, () => {
                expect(CommonEncryption.parsePSSHList(data)).toEqual({});
            });
        });

        it('maps the lower case system ID of each pssh box to the complete box', () => {
            const widevine = createPsshBox(WIDEVINE_UUID, [0x01]);
            const playReady = createPsshBox(PLAYREADY_UUID, [0x02, 0x03], { version: 1, kids: [KID_1] });

            const psshList = CommonEncryption.parsePSSHList(concat(widevine, playReady).buffer);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID, PLAYREADY_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(widevine);
            expect(new Uint8Array(psshList[PLAYREADY_UUID])).toEqual(playReady);
        });

        it('keeps the leading zeros of every system ID byte', () => {
            const box = createPsshBox(LOW_BYTES_UUID, [0x01]);

            const psshList = CommonEncryption.parsePSSHList(box.buffer);

            expect(Object.keys(psshList)).toEqual([LOW_BYTES_UUID]);
        });

        it('skips boxes that are not pssh boxes', () => {
            const free = createBox('free', [0x00, 0x00, 0x00, 0x00]);
            const widevine = createPsshBox(WIDEVINE_UUID, [0x01]);

            const psshList = CommonEncryption.parsePSSHList(concat(free, widevine).buffer);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(widevine);
        });

        it('skips pssh boxes with a version other than 0 or 1', () => {
            const version2 = createPsshBox(PLAYREADY_UUID, [0x01], { version: 2 });
            const widevine = createPsshBox(WIDEVINE_UUID, [0x01]);

            const psshList = CommonEncryption.parsePSSHList(concat(version2, widevine).buffer);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID]);
        });

        it('reads the buffer of a Uint8Array', () => {
            const box = createPsshBox(WIDEVINE_UUID, [0x01]);

            const psshList = CommonEncryption.parsePSSHList(box);

            expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(box);
        });

        it('parses only the bytes of a Uint8Array that is a view on a part of its buffer', () => {
            const playReady = createPsshBox(PLAYREADY_UUID, [0x01]);
            const widevine = createPsshBox(WIDEVINE_UUID, [0x02]);
            const data = concat(playReady, widevine, playReady);
            const view = data.subarray(playReady.length, playReady.length + widevine.length);

            const psshList = CommonEncryption.parsePSSHList(view);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(widevine);
        });
        [
            { description: 'a box with a size below the header size', trailer: concat(boxHeader(4, 'free'), new Uint8Array(8)) },
            { description: 'a box with a 64-bit size below the header size', trailer: concat(boxHeader(1, 'free'), largeSize(8)) },
            { description: 'a box with a 64-bit size and no room for it', trailer: concat(boxHeader(1, 'free'), new Uint8Array(4)) },
            { description: 'trailing bytes too short for a box header', trailer: new Uint8Array(3) }
        ].forEach(({ description, trailer }) => {
            it(`stops at ${description} and returns the boxes before it`, () => {
                const widevineBox = createPsshBox(WIDEVINE_UUID, [1, 2, 3, 4]);

                const psshList = CommonEncryption.parsePSSHList(concat(widevineBox, trailer).buffer);

                expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID]);
                expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(widevineBox);
            });
        });

        it('parses a last pssh box with size 0 up to the end of the data', () => {
            const playReadyBox = createPsshBox(PLAYREADY_UUID, [1, 2, 3, 4]);
            const widevineBox = createPsshBox(WIDEVINE_UUID, [1, 2, 3, 4]);

            const psshList = CommonEncryption.parsePSSHList(concat(playReadyBox, withSize(widevineBox, 0)).buffer);

            expect(Object.keys(psshList)).toEqual([PLAYREADY_UUID, WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(withSize(widevineBox, 0));
        });

        it('skips a box with size 0 that is not a pssh box', () => {
            const widevineBox = createPsshBox(WIDEVINE_UUID, [1, 2, 3, 4]);

            const psshList = CommonEncryption.parsePSSHList(concat(widevineBox, boxHeader(0, 'free'), new Uint8Array(8)).buffer);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID]);
        });

        it('skips a pssh box that is shorter than the pssh header', () => {
            const widevineBox = createPsshBox(WIDEVINE_UUID, [1, 2, 3, 4]);
            const playReadyBox = createPsshBox(PLAYREADY_UUID, [1, 2, 3, 4]);

            const psshList = CommonEncryption.parsePSSHList(concat(boxHeader(16, 'pssh'), new Uint8Array(8), widevineBox, boxHeader(16, 'pssh'), new Uint8Array(8), playReadyBox).buffer);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID, PLAYREADY_UUID]);
        });

        it('returns a last pssh box that ends after the data up to the end of the data', () => {
            const playReadyBox = createPsshBox(PLAYREADY_UUID, [1, 2, 3, 4]);
            const widevineBox = withSize(createPsshBox(WIDEVINE_UUID, [1, 2, 3, 4]), 60);

            const psshList = CommonEncryption.parsePSSHList(concat(playReadyBox, widevineBox).buffer);

            expect(Object.keys(psshList)).toEqual([PLAYREADY_UUID, WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(widevineBox);
        });

        it('skips a pssh box that ends after the data but is shorter than the pssh header in the data', () => {
            const widevineBox = createPsshBox(WIDEVINE_UUID, [1, 2, 3, 4]);
            const cutPlayReadyBox = withSize(createPsshBox(PLAYREADY_UUID, [1, 2, 3, 4]), 60).subarray(0, 20);

            const psshList = CommonEncryption.parsePSSHList(concat(widevineBox, cutPlayReadyBox).buffer);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID]);
        });

        it('skips a box with a 64-bit size and parses the boxes after it', () => {
            const playReadyBox = createPsshBox(PLAYREADY_UUID, [1, 2, 3, 4]);
            const widevineBox = createPsshBox(WIDEVINE_UUID, [1, 2, 3, 4]);
            const largeSizeBox = concat(boxHeader(1, 'free'), largeSize(24), new Uint8Array(8));

            const psshList = CommonEncryption.parsePSSHList(concat(playReadyBox, largeSizeBox, widevineBox).buffer);

            expect(Object.keys(psshList)).toEqual([PLAYREADY_UUID, WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(widevineBox);
        });

        it('skips a pssh box with a 64-bit size', () => {
            const widevineBox = createPsshBox(WIDEVINE_UUID, [1, 2, 3, 4]);
            const playReadyBox = createPsshBox(PLAYREADY_UUID, [1, 2, 3, 4]);
            const largeSizePlayReadyBox = concat(boxHeader(1, 'pssh'), largeSize(16 + playReadyBox.length - 8), playReadyBox.subarray(8));

            const psshList = CommonEncryption.parsePSSHList(concat(largeSizePlayReadyBox, widevineBox).buffer);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID]);
        });

        it('does not return bytes outside a Uint8Array view for a box that ends after the view', () => {
            const playReadyBox = createPsshBox(PLAYREADY_UUID, [1, 2, 3, 4]);
            const widevineBox = withSize(createPsshBox(WIDEVINE_UUID, [1, 2, 3, 4]), 60);
            const data = concat(playReadyBox, widevineBox, playReadyBox);
            const view = data.subarray(playReadyBox.length, playReadyBox.length + widevineBox.length);

            const psshList = CommonEncryption.parsePSSHList(view);

            expect(Object.keys(psshList)).toEqual([WIDEVINE_UUID]);
            expect(new Uint8Array(psshList[WIDEVINE_UUID])).toEqual(widevineBox);
        });
        describe('with random init data', () => {
            const SYSTEM_IDS = [WIDEVINE_UUID, PLAYREADY_UUID, '1077efec-c0b2-4d02-ace3-3c1e52e2fb4b'];
            const PADDING = 0xee;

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
                    expect(failures).toEqual([]);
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
                    expect(failures).toEqual([]);
                });
            });
        });
    });

    describe('getPSSHForKeySystem', () => {
        const initData = concat(createPsshBox(PLAYREADY_UUID, [0x01]), createPsshBox(WIDEVINE_UUID, [0x02]));

        it('returns the pssh box of the key system, also for an upper case UUID', () => {
            const keySystem = { uuid: WIDEVINE_UUID.toUpperCase() };

            const pssh = CommonEncryption.getPSSHForKeySystem(keySystem, initData.buffer);

            expect(new Uint8Array(pssh)).toEqual(createPsshBox(WIDEVINE_UUID, [0x02]));
        });

        [
            { title: 'the init data has no box for the key system', keySystem: { uuid: LOW_BYTES_UUID }, data: initData },
            { title: 'no key system is given', keySystem: null, data: initData },
            { title: 'no init data is given', keySystem: { uuid: WIDEVINE_UUID }, data: null }
        ].forEach(({ title, keySystem, data }) => {
            it(`returns null when ${title}`, () => {
                expect(CommonEncryption.getPSSHForKeySystem(keySystem, data ? data.buffer : data)).toBeNull();
            });
        });
    });

    describe('parseInitDataFromContentProtection', () => {
        function createContentProtection(psshText) {
            return {
                pssh: { __text: psshText },
                value: 'Widevine',
                schemeIdUri: 'urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed',
                KID: null
            };
        }

        it('returns null when the ContentProtection element has no pssh', () => {
            const result = CommonEncryption.parseInitDataFromContentProtection({}, Base64);

            expect(result).toBeNull();
        });

        it('returns null when the pssh of the ContentProtection element is null', () => {
            const result = CommonEncryption.parseInitDataFromContentProtection({ pssh: null }, Base64);

            expect(result).toBeNull();
        });

        [
            { title: 'the plain base64 pssh', psshText: PSSH },
            { title: 'the pssh without newlines', psshText: `\n${PSSH}\n` },
            {
                title: 'the pssh without whitespace',
                psshText: 'AAAANHBzc2gAAAAA7e+LqXnWSs6jy          Cfc1R0h7QAAABQIARABGgZlbHV2aW8iBmVsdXZpbw=='
            },
            {
                title: 'the pssh without whitespace and newlines',
                psshText: '\n\n\nAAAANHBzc2gAAAAA7e+LqXnWSs6jy          Cfc1R0h7QAAABQIARABGgZlbHV2aW8iBmVsdXZpbw==\n\n'
            }
        ].forEach(({ title, psshText }) => {
            it(`returns the decoded bytes of ${title}`, () => {
                const cpData = createContentProtection(psshText);

                const result = CommonEncryption.parseInitDataFromContentProtection(cpData, Base64);

                expect(new Uint8Array(result)).toEqual(Base64.decodeArray(PSSH));
            });
        });
    });

    describe('getLicenseServerUrlFromMediaInfo', () => {
        const SCHEME_ID_URI = 'abcd-efgh';
        let mediaInfo;

        function createContentProtection(url, prefix = 'dashif') {
            return { schemeIdUri: SCHEME_ID_URI, laUrl: { __prefix: prefix, __text: url } };
        }

        beforeEach(() => {
            mediaInfo = [{
                contentProtection: [{
                    schemeIdUri: SCHEME_ID_URI,
                    laUrl: {
                        __prefix: 'dashif',
                        __text: 'license-server-url'
                    }
                }]
            }];
        });

        [null, []].forEach((mediaInfoArr) => {
            it(`returns null for ${JSON.stringify(mediaInfoArr)}`, () => {
                expect(CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfoArr, SCHEME_ID_URI)).toBeNull();
            });
        });

        it('returns null when no ContentProtection element matches the schemeIdUri', () => {
            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, 'nomatch');

            expect(result).toBeNull();
        });

        it('returns null when the license server URL is empty', () => {
            mediaInfo[0].contentProtection[0].laUrl.__text = '';

            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, SCHEME_ID_URI);

            expect(result).toBeNull();
        });

        it('returns null when the laUrl element has an unknown prefix', () => {
            mediaInfo[0].contentProtection[0].laUrl.__prefix = 'wrongprefix';

            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, SCHEME_ID_URI);

            expect(result).toBeNull();
        });

        it('returns null when the laUrl element has no prefix', () => {
            delete mediaInfo[0].contentProtection[0].laUrl.__prefix;

            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, SCHEME_ID_URI);

            expect(result).toBeNull();
        });

        it('returns null when the ContentProtection element has no laUrl element', () => {
            delete mediaInfo[0].contentProtection[0].laUrl;

            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, SCHEME_ID_URI);

            expect(result).toBeNull();
        });

        ['dashif', 'clearkey', 'ck'].forEach((prefix) => {
            it(`returns the license server URL of a ${prefix}:laurl element`, () => {
                mediaInfo[0].contentProtection[0].laUrl.__prefix = prefix;

                const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfo, SCHEME_ID_URI);

                expect(result).toBe('license-server-url');
            });
        });

        it('returns the first license server URL found in the media infos', () => {
            const mediaInfoArr = [
                null,
                { contentProtection: [] },
                { contentProtection: [createContentProtection('first-url', 'unknown')] },
                { contentProtection: [createContentProtection('second-url'), createContentProtection('third-url')] },
                { contentProtection: [createContentProtection('fourth-url')] }
            ];

            const result = CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfoArr, SCHEME_ID_URI);

            expect(result).toBe('second-url');
        });

        it('returns null when reading the media infos throws', () => {
            // A string has a length but no filter function
            const mediaInfoArr = [{ contentProtection: 'not-an-array' }];

            expect(CommonEncryption.getLicenseServerUrlFromMediaInfo(mediaInfoArr, SCHEME_ID_URI)).toBeNull();
        });
    });

    describe('hexKidToBufferSource', () => {
        [
            { title: 'a KID with dashes', kid: KID_1 },
            { title: 'a KID without dashes', kid: KID_1.replace(/-/g, '') },
            { title: 'an upper case KID', kid: KID_1.toUpperCase() }
        ].forEach(({ title, kid }) => {
            it(`returns the 16 bytes of ${title}`, () => {
                const buffer = CommonEncryption.hexKidToBufferSource(kid);

                expect(buffer).toBeInstanceOf(ArrayBuffer);
                expect(new Uint8Array(buffer)).toEqual(new Uint8Array(uuidToBytes(KID_1)));
            });
        });
    });
});
