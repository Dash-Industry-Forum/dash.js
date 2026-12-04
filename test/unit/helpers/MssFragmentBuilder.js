import ISOBoxer from 'codem-isoboxer';

// Builds Smooth Streaming media fragments (moof + mdat) with codem-isoboxer.
// The uuid, saio, saiz and senc box processors of MssFragmentProcessor must be registered before a fragment with
// these boxes is written or parsed: create an MssFragmentProcessor first.

export const TFXD_USER_TYPE = [
    0x6D, 0x1D, 0x9B, 0x05, 0x42, 0xD5, 0x44, 0xE6, 0x80, 0xE2, 0x14, 0x1D, 0xAF, 0xF7, 0x57, 0xB2
];
export const TFRF_USER_TYPE = [
    0xD4, 0x80, 0x7E, 0xF2, 0xCA, 0x39, 0x46, 0x95, 0x8E, 0x54, 0x26, 0xCB, 0x9E, 0x46, 0xA7, 0x9F
];
export const SEPIFF_USER_TYPE = [
    0xA2, 0x39, 0x4F, 0x52, 0x5A, 0x9B, 0x4F, 0x14, 0xA2, 0x44, 0x6C, 0x42, 0x7C, 0x64, 0x8D, 0xF4
];

export function createUuidBox(userType, parent) {
    const box = ISOBoxer.createBox('uuid', parent);
    box.usertype = userType;
    return box;
}

export function addTfxdBox(traf, { version = 1, fragmentAbsoluteTime, fragmentDuration }) {
    const tfxd = createUuidBox(TFXD_USER_TYPE, traf);
    tfxd.version = version;
    tfxd.flags = 0;
    tfxd.fragment_absolute_time = fragmentAbsoluteTime;
    tfxd.fragment_duration = fragmentDuration;
    return tfxd;
}

export function addTfrfBox(traf, { version = 1, entries }) {
    const tfrf = createUuidBox(TFRF_USER_TYPE, traf);
    tfrf.version = version;
    tfrf.flags = 0;
    tfrf.fragment_count = entries.length;
    tfrf.entry = entries.map(([time, duration]) => ({ fragment_absolute_time: time, fragment_duration: duration }));
    return tfrf;
}

// entries: [{ iv: [8 bytes], subsamples: [[clear, encrypted], ...] }]
function fillSampleEncryptionBox(box, { flags = 0, ivSize, entries }) {
    box.version = 0;
    box.flags = flags;
    box.sample_count = entries.length;
    if (flags & 1) {
        box.IV_size = ivSize;
    }
    box.entry = entries.map(({ iv, subsamples = [] }) => ({
        InitializationVector: new Uint8Array(iv),
        NumberOfEntries: subsamples.length,
        clearAndCryptedData: subsamples.map(([clear, encrypted]) => ({
            BytesOfClearData: clear,
            BytesOfEncryptedData: encrypted
        }))
    }));
    return box;
}

export function addSepiffBox(traf, options) {
    return fillSampleEncryptionBox(createUuidBox(SEPIFF_USER_TYPE, traf), options);
}

export function addSencBox(traf, options) {
    return fillSampleEncryptionBox(ISOBoxer.createBox('senc', traf), options);
}

export function addSaioBox(traf, { version = 0, flags = 0, offsets, auxInfoType = 0, auxInfoTypeParameter = 0 }) {
    const saio = ISOBoxer.createFullBox('saio', traf);
    saio.version = version;
    saio.flags = flags;
    saio.aux_info_type = auxInfoType;
    saio.aux_info_type_parameter = auxInfoTypeParameter;
    saio.entry_count = offsets.length;
    saio.offset = offsets;
    return saio;
}

export function addSaizBox(traf, { flags = 0, defaultSize, sizes = [], sampleCount, auxInfoType = 0 }) {
    const saiz = ISOBoxer.createFullBox('saiz', traf);
    saiz.flags = flags;
    saiz.aux_info_type = auxInfoType;
    saiz.aux_info_type_parameter = 0;
    saiz.default_sample_info_size = defaultSize;
    saiz.sample_count = sampleCount !== undefined ? sampleCount : sizes.length;
    saiz.sample_info_size = sizes;
    return saiz;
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
    const isoFile = ISOBoxer.createFile();
    const moof = ISOBoxer.createBox('moof', isoFile);
    const mfhd = ISOBoxer.createFullBox('mfhd', moof);
    mfhd.sequence_number = 1;
    const traf = ISOBoxer.createBox('traf', moof);
    const tfhd = ISOBoxer.createFullBox('tfhd', traf);
    tfhd.flags = 0x000001;
    tfhd.track_ID = 99;
    tfhd.base_data_offset = 0;
    if (baseMediaDecodeTime !== undefined) {
        const tfdt = ISOBoxer.createFullBox('tfdt', traf);
        tfdt.version = 1;
        tfdt.baseMediaDecodeTime = baseMediaDecodeTime;
    }
    const trun = ISOBoxer.createFullBox('trun', traf);
    trun.flags = 0x000200;
    trun.sample_count = 2;
    trun.samples = [{ sample_size: mdat.length / 2 }, { sample_size: mdat.length / 2 }];
    if (addBoxes) {
        addBoxes(traf);
    }
    const mdatBox = ISOBoxer.createBox('mdat', isoFile);
    mdatBox.data = new Uint8Array(mdat);
    return isoFile.write();
}
