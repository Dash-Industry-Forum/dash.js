import { describe, it, expect } from 'vite-plus/test';
import CommonEncryption from '../../../../src/streaming/protection/CommonEncryption.js';
import BASE64 from '../../../../externals/base64.js';
import Settings from '../../../../src/core/Settings.js';
import DebugMock from '../../mocks/DebugMock.js';
import { seededRandom, randomInt, randomBytes } from '../../helpers/SeededRandom.js';

// Every key system in src/streaming/protection/drm, so that a key system added later is checked too
const keySystemModules = import.meta.glob('../../../../src/streaming/protection/drm/*.js', { eager: true });

// Init data comes from the manifest and the media segments, so every parser of it must handle any bytes: it may
// return "nothing found", but it must not throw
describe('Init data parsers', () => {
    const PLAYREADY_SYSTEM_ID = '9a04f07998404286ab92e65be0885f95';
    const LA_URL = 'https://la.example.com/rightsmanager.asmx';

    function isArrayBufferOrNull(result) {
        return result === null || result instanceof ArrayBuffer;
    }

    function isStringOrNull(result) {
        return result === null || typeof result === 'string';
    }

    function isObject(result) {
        return result !== null && typeof result === 'object';
    }

    function createParsers() {
        const context = {};
        const config = { BASE64, settings: Settings(context).getInstance(), debug: new DebugMock() };
        const keySystemParsers = Object.entries(keySystemModules)
            .filter(([, module]) => module.default)
            .map(([path, module]) => {
                const keySystem = module.default(context).getInstance(config);
                return {
                    name: `${path.split('/').pop()} getLicenseServerURLFromInitData`,
                    parse: (initData) => keySystem.getLicenseServerURLFromInitData(initData),
                    isValidResult: isStringOrNull
                };
            });
        return [
            { name: 'CommonEncryption.parsePSSHList', parse: CommonEncryption.parsePSSHList, isValidResult: isObject },
            { name: 'CommonEncryption.getPSSHData', parse: CommonEncryption.getPSSHData, isValidResult: isArrayBufferOrNull },
            ...keySystemParsers
        ];
    }

    function utf16(text) {
        const bytes = new Uint8Array(text.length * 2);
        const view = new DataView(bytes.buffer);
        Array.from(text).forEach((char, i) => view.setUint16(2 * i, char.charCodeAt(0), true));
        return bytes;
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

    // A PlayReady Object with a record of another type and a PlayReady Header record
    function playReadyObject() {
        const headerXml = '<WRMHEADER xmlns="http://schemas.microsoft.com/DRM/2007/03/PlayReadyHeader" version="4.0.0.0">' +
            `<DATA><LA_URL>${LA_URL}</LA_URL></DATA></WRMHEADER>`;
        const records = [{ type: 3, value: new Uint8Array(6) }, { type: 1, value: utf16(headerXml) }];
        const length = 6 + records.reduce((sum, { value }) => sum + 4 + value.length, 0);
        const bytes = new Uint8Array(length);
        const view = new DataView(bytes.buffer);
        view.setUint32(0, length, true);
        view.setUint16(4, records.length, true);
        let offset = 6;
        records.forEach(({ type, value }) => {
            view.setUint16(offset, type, true);
            view.setUint16(offset + 2, value.length, true);
            bytes.set(value, offset + 4);
            offset += 4 + value.length;
        });
        return bytes;
    }

    // A pssh box; version 1 has a key ID list
    function psshBox(version, data) {
        const keyIdBytes = version === 1 ? 4 + 32 : 0;
        const box = new Uint8Array(32 + keyIdBytes + data.length);
        const view = new DataView(box.buffer);
        view.setUint32(0, box.length);
        view.setUint32(4, 0x70737368);
        view.setUint8(8, version);
        box.set(PLAYREADY_SYSTEM_ID.match(/../g).map((byte) => parseInt(byte, 16)), 12);
        if (version === 1) {
            view.setUint32(28, 2);
        }
        view.setUint32(28 + keyIdBytes, data.length);
        box.set(data, 32 + keyIdBytes);
        return box;
    }

    // Valid init data of each kind a parser reads, as the starting point of the corrupted cases
    const VALID_INIT_DATA = [
        psshBox(0, playReadyObject()),
        psshBox(1, playReadyObject()),
        concat(psshBox(0, new Uint8Array(4)), psshBox(1, playReadyObject())),
        playReadyObject()
    ];

    // Truncates the data, overwrites random bytes, or writes random 16-bit or 32-bit values, in both byte orders,
    // where the formats keep sizes, counts and lengths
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
                const values = [0, 1, 2, 7, 8, 31, 32, result.length, result.length + 1, 0xffff, 0xffffffff,
                    randomInt(random, 256)];
                const value = values[randomInt(random, values.length)];
                const offset = randomInt(random, result.length - 3);
                const littleEndian = random() < 0.5;
                if (random() < 0.5) {
                    view.setUint16(offset, value & 0xffff, littleEndian);
                } else {
                    view.setUint32(offset, value >>> 0, littleEndian);
                }
            }
        }
        return result;
    }

    // Passes the bytes as an ArrayBuffer, as a view on a part of a larger buffer, or as no data at all
    function asInput(random, bytes) {
        const kind = randomInt(random, 10);
        if (kind === 0) {
            return random() < 0.5 ? null : undefined;
        }
        if (kind === 1) {
            const buffer = new Uint8Array(bytes.length + 8).fill(0xee);
            buffer.set(bytes, 4);
            return buffer.subarray(4, 4 + bytes.length);
        }
        return bytes.slice().buffer;
    }

    function randomInitData(random) {
        if (random() < 0.2) {
            return randomBytes(random, randomInt(random, 64));
        }
        return corrupt(random, VALID_INIT_DATA[randomInt(random, VALID_INIT_DATA.length)]);
    }

    function hex(input) {
        if (!input) {
            return String(input);
        }
        const bytes = ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
            : new Uint8Array(input);
        return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    }

    it('finds the license server URL in the valid init data, so the corrupted cases reach deep into each format', () => {
        const parsers = createParsers();
        const playReady = parsers.find(({ name }) => name.startsWith('KeySystemPlayReady.js'));

        const urls = VALID_INIT_DATA.slice(0, 3).map((initData) => {
            const psshList = CommonEncryption.parsePSSHList(initData.slice().buffer);
            const psshData = CommonEncryption.getPSSHData(psshList['9a04f079-9840-4286-ab92-e65be0885f95']);
            return playReady.parse(psshData);
        });

        expect(urls).toEqual([LA_URL, LA_URL, LA_URL]);
    });

    it('checks every key system in src/streaming/protection/drm', () => {
        const names = createParsers().map(({ name }) => name.split(' ')[0]);

        expect(names).toEqual(expect.arrayContaining(['KeySystemClearKey.js', 'KeySystemFairPlay.js',
            'KeySystemPlayReady.js', 'KeySystemW3CClearKey.js', 'KeySystemWidevine.js']));
    });

    [1, 2, 3].forEach((seed) => {
        it(`never throw and return a result of their type for corrupted and random init data (seed ${seed})`, () => {
            const random = seededRandom(seed);
            const parsers = createParsers();
            const failures = [];

            for (let i = 0; i < 500; i++) {
                const input = asInput(random, randomInitData(random));
                parsers.forEach(({ name, parse, isValidResult }) => {
                    try {
                        const result = parse(input);
                        if (!isValidResult(result)) {
                            failures.push({ parser: name, case: i, initData: hex(input), result: String(result) });
                        }
                    } catch (e) {
                        failures.push({ parser: name, case: i, initData: hex(input), error: String(e) });
                    }
                });
            }

            expect(failures).toEqual([]);
        });
    });
});
