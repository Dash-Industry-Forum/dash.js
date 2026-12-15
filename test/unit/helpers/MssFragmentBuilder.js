import {
    beginIsoFullBox,
    createDefaultReaderConfig,
    createDefaultWriterConfig,
    createUuidReader,
    createUuidWriter,
    endIsoBox,
    findIsoBox,
    readBytes,
    readIsoBoxes,
    readUint16,
    readUint24,
    readUint32,
    readUint8,
    readWideUint,
    seekIsoBox,
    writeBytes,
    writeIsoBoxes,
    writeUint16,
    writeUint24,
    writeUint32,
    writeUint8,
    writeWideUint
} from '@svta/cml-iso-bmff';

// Builds and reads Smooth Streaming media fragments (moof + mdat) with @svta/cml-iso-bmff.
// The library has no reader and no writer for the Smooth Streaming uuid boxes (tfxd, tfrf, sepiff) and for the saio,
// saiz and senc boxes, so this helper has its own.

export const TFXD_USER_TYPE = '6d1d9b05-42d5-44e6-80e2-141daff757b2';
export const TFRF_USER_TYPE = 'd4807ef2-ca39-4695-8e54-26cb9e46a79f';
export const SEPIFF_USER_TYPE = 'a2394f52-5a9b-4f14-a244-6c427c648df4';

function writeFullBoxHeader(cursor, box) {
    writeUint8(cursor, box.version);
    writeUint24(cursor, box.flags);
}

function writeTfxd(cursor, box) {
    const size = box.version === 1 ? 8 : 4;

    writeFullBoxHeader(cursor, box);
    writeWideUint(cursor, box.fragmentAbsoluteTime, size);
    writeWideUint(cursor, box.fragmentDuration, size);
}

function writeTfrf(cursor, box) {
    const size = box.version === 1 ? 8 : 4;

    writeFullBoxHeader(cursor, box);
    writeUint8(cursor, box.entries.length);
    box.entries.forEach(([time, duration]) => {
        writeWideUint(cursor, time, size);
        writeWideUint(cursor, duration, size);
    });
}

// The fields of a sepiff box and of a senc box after the version and the flags
function writeSampleEncryption(cursor, box) {
    writeUint32(cursor, box.entries.length);
    if (box.flags & 1) {
        writeUint8(cursor, box.ivSize);
    }
    box.entries.forEach(({ iv, subsamples = [] }) => {
        writeBytes(cursor, iv);
        if (box.flags & 2) {
            writeUint16(cursor, subsamples.length);
            subsamples.forEach(([clear, encrypted]) => {
                writeUint16(cursor, clear);
                writeUint32(cursor, encrypted);
            });
        }
    });
}

function readSampleEncryption(cursor, flags) {
    const sampleCount = readUint32(cursor);
    const ivSize = flags & 1 ? readUint8(cursor) : undefined;
    const entries = [];

    for (let i = 0; i < sampleCount; i++) {
        const entry = { iv: Array.from(readBytes(cursor, 8)) };
        if (flags & 2) {
            const subsampleCount = readUint16(cursor);
            entry.subsamples = [];
            for (let j = 0; j < subsampleCount; j++) {
                entry.subsamples.push([readUint16(cursor), readUint32(cursor)]);
            }
        }
        entries.push(entry);
    }

    return { ivSize, entries };
}

function writeSepiff(cursor, box) {
    writeFullBoxHeader(cursor, box);
    writeSampleEncryption(cursor, box);
}

function writeSenc(cursor, box) {
    const start = beginIsoFullBox(cursor, 'senc', box.version, box.flags);

    writeSampleEncryption(cursor, box);
    endIsoBox(cursor, start);
}

function readSenc(cursor) {
    const version = readUint8(cursor);
    const flags = readUint24(cursor);

    return { type: 'senc', version, flags, ...readSampleEncryption(cursor, flags) };
}

function writeSaio(cursor, box) {
    const start = beginIsoFullBox(cursor, 'saio', box.version, box.flags);

    if (box.flags & 1) {
        writeUint32(cursor, box.auxInfoType);
        writeUint32(cursor, box.auxInfoTypeParameter);
    }
    writeUint32(cursor, box.offsets.length);
    box.offsets.forEach((offset) => writeWideUint(cursor, offset, box.version === 1 ? 8 : 4));
    endIsoBox(cursor, start);
}

function readSaio(cursor) {
    const version = readUint8(cursor);
    const flags = readUint24(cursor);
    const box = { type: 'saio', version, flags, offsets: [] };

    if (flags & 1) {
        box.auxInfoType = readUint32(cursor);
        box.auxInfoTypeParameter = readUint32(cursor);
    }
    const entryCount = readUint32(cursor);
    for (let i = 0; i < entryCount; i++) {
        box.offsets.push(readWideUint(cursor, version === 1 ? 8 : 4));
    }

    return box;
}

function writeSaiz(cursor, box) {
    const start = beginIsoFullBox(cursor, 'saiz', box.version, box.flags);

    writeUint8(cursor, box.defaultSampleInfoSize);
    writeUint32(cursor, box.sampleCount);
    if (box.defaultSampleInfoSize === 0) {
        writeBytes(cursor, box.sampleInfoSizes);
    }
    endIsoBox(cursor, start);
}

function readSaiz(cursor) {
    const version = readUint8(cursor);
    const flags = readUint24(cursor);
    const defaultSampleInfoSize = readUint8(cursor);
    const sampleCount = readUint32(cursor);
    const sampleInfoSizes = defaultSampleInfoSize === 0 ? Array.from(readBytes(cursor, sampleCount)) : [];

    return { type: 'saiz', version, flags, defaultSampleInfoSize, sampleCount, sampleInfoSizes };
}

const WRITE_CONFIG = {
    writers: {
        ...createDefaultWriterConfig().writers,
        saio: writeSaio,
        saiz: writeSaiz,
        senc: writeSenc,
        uuid: createUuidWriter({
            [TFXD_USER_TYPE]: writeTfxd,
            [TFRF_USER_TYPE]: writeTfrf,
            [SEPIFF_USER_TYPE]: writeSepiff
        })
    }
};

// A uuid box of this configuration is only reported with its user type
const READ_CONFIG = {
    readers: {
        ...createDefaultReaderConfig().readers,
        saio: readSaio,
        saiz: readSaiz,
        senc: readSenc,
        uuid: createUuidReader({
            [TFXD_USER_TYPE]: (cursor, userType) => ({ type: 'uuid', userType }),
            [TFRF_USER_TYPE]: (cursor, userType) => ({ type: 'uuid', userType }),
            [SEPIFF_USER_TYPE]: (cursor, userType) => ({ type: 'uuid', userType })
        })
    }
};

export function addTfxdBox(traf, { version = 1, fragmentAbsoluteTime, fragmentDuration }) {
    traf.boxes.push({ type: 'uuid', userType: TFXD_USER_TYPE, version, flags: 0, fragmentAbsoluteTime, fragmentDuration });
}

// entries: [[fragment_absolute_time, fragment_duration], ...]
export function addTfrfBox(traf, { version = 1, entries }) {
    traf.boxes.push({ type: 'uuid', userType: TFRF_USER_TYPE, version, flags: 0, entries });
}

// entries: [{ iv: [8 bytes], subsamples: [[clear, encrypted], ...] }]
export function addSepiffBox(traf, { flags = 0, ivSize, entries }) {
    traf.boxes.push({ type: 'uuid', userType: SEPIFF_USER_TYPE, version: 0, flags, ivSize, entries });
}

export function addSencBox(traf, { flags = 0, ivSize, entries }) {
    traf.boxes.push({ type: 'senc', version: 0, flags, ivSize, entries });
}

export function addSaioBox(traf, { version = 0, flags = 0, offsets, auxInfoType = 0, auxInfoTypeParameter = 0 }) {
    traf.boxes.push({ type: 'saio', version, flags, offsets, auxInfoType, auxInfoTypeParameter });
}

export function addSaizBox(traf, { defaultSize, sizes = [], sampleCount = sizes.length }) {
    traf.boxes.push({
        type: 'saiz',
        version: 0,
        flags: 0,
        defaultSampleInfoSize: defaultSize,
        sampleCount,
        sampleInfoSizes: sizes
    });
}

/**
 * Builds a fragment: moof(mfhd, traf(tfhd, [tfdt], trun, [extra boxes])), mdat.
 * tfhd carries a base_data_offset (flag 0x01), as Smooth Streaming fragments may do.
 * @param {object} options
 * @param {number} [options.baseMediaDecodeTime] adds a tfdt box (version 1) when set
 * @param {function} [options.addBoxes] called with the traf box to append further boxes (tfxd, tfrf, sepiff, ...)
 * @param {number[]} [options.mdat] mdat payload
 * @returns {ArrayBuffer}
 */
export function buildFragment({
    baseMediaDecodeTime,
    addBoxes,
    mdat = [0xA0, 0xA1, 0xA2, 0xA3, 0xB0, 0xB1, 0xB2, 0xB3]
} = {}) {
    const traf = {
        type: 'traf',
        boxes: [{ type: 'tfhd', version: 0, flags: 0x000001, trackId: 99, baseDataOffset: 0 }]
    };

    if (baseMediaDecodeTime !== undefined) {
        traf.boxes.push({ type: 'tfdt', version: 1, flags: 0, baseMediaDecodeTime });
    }
    traf.boxes.push({
        type: 'trun',
        version: 0,
        flags: 0x000200,
        sampleCount: 2,
        samples: [{ sampleSize: mdat.length / 2 }, { sampleSize: mdat.length / 2 }]
    });
    if (addBoxes) {
        addBoxes(traf);
    }

    return writeIsoBoxes([
        { type: 'moof', boxes: [{ type: 'mfhd', version: 0, flags: 0, sequenceNumber: 1 }, traf] },
        { type: 'mdat', data: new Uint8Array(mdat) }
    ], WRITE_CONFIG).buffer;
}

/**
 * Reads the boxes of a fragment or of an initialization segment.
 * @param {ArrayBuffer} data
 * @returns {object} find(type) returns the first box of a type or null, findUuid(userType) the first uuid box of a
 * user type or null, childTypes(type) the types of the child boxes of a box, size(path) the size of the box at a path.
 */
export function readBoxes(data) {
    const boxes = readIsoBoxes(data, READ_CONFIG);
    const find = (type) => findIsoBox(boxes, (box) => box.type === type);

    return {
        boxes,
        find,
        findUuid: (userType) => findIsoBox(boxes, (box) => box.type === 'uuid' && box.userType === userType),
        childTypes: (type) => find(type).boxes.map((box) => box.type),
        size: (path) => {
            const cursor = seekIsoBox(data, path);
            return cursor.end - cursor.start;
        }
    };
}
