/**
 * The copyright in this software is being made available under the BSD License,
 * included below. This software may be subject to other third party and contributor
 * rights, including patent rights, and no such rights are granted under this license.
 *
 * Copyright (c) 2013, Dash Industry Forum.
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *  * Redistributions of source code must retain the above copyright notice, this
 *  list of conditions and the following disclaimer.
 *  * Redistributions in binary form must reproduce the above copyright notice,
 *  this list of conditions and the following disclaimer in the documentation and/or
 *  other materials provided with the distribution.
 *  * Neither the name of Dash Industry Forum nor the names of its
 *  contributors may be used to endorse or promote products derived from this software
 *  without specific prior written permission.
 *
 *  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS AS IS AND ANY
 *  EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 *  WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.
 *  IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT,
 *  INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT
 *  NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
 *  PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 *  WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 *  ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
 *  POSSIBILITY OF SUCH DAMAGE.
 */
import DashConstants from '../../dash/constants/DashConstants.js';
import ProtectionConstants from '../constants/ProtectionConstants.js';
import Utils from '../../core/Utils.js';

const LICENSE_SERVER_MANIFEST_CONFIGURATIONS = {
    prefixes: ['clearkey', 'dashif', 'ck']
};

/**
 * @class
 * @ignore
 */
class CommonEncryption {
    /**
     * Find and return the ContentProtection element in the given array
     * that indicates support for MP4 Common Encryption
     *
     * @param {Array} cpArray array of content protection elements
     * @returns {Object|null} the Common Encryption content protection element or
     * null if one was not found
     */
    static findMp4ProtectionElement(cpArray) {
        let retVal = null;
        for (let i = 0; i < cpArray.length; ++i) {
            let cp = cpArray[i];
            if (cp.schemeIdUri && cp.schemeIdUri.toLowerCase() === DashConstants.MP4_PROTECTION_SCHEME && cp.value &&
                (cp.value.toLowerCase() === ProtectionConstants.ENCRYPTION_SCHEME_CENC ||
                    cp.value.toLowerCase() === ProtectionConstants.ENCRYPTION_SCHEME_CBCS)) {
                retVal = cp;
            }
        }
        return retVal;
    }

    /**
     * Returns just the data portion of a single PSSH
     *
     * @param {ArrayBuffer} pssh - the PSSH
     * @return {ArrayBuffer|null} data portion of the PSSH, or null if pssh is not an ArrayBuffer that holds
     * a pssh box with a 32-bit size and a complete header
     */
    static getPSSHData(pssh) {
        // Box size (4), type (4), version (1), flags (3), system ID (16), data size (4)
        if (!Utils.isArrayBuffer(pssh) || pssh.byteLength < 32) {
            return null;
        }
        let view = new DataView(pssh);
        if (view.getUint32(0) === 1 || view.getUint32(4) !== 0x70737368) {
            return null;
        }

        let offset = 8; // Box size and type fields

        // Read version
        let version = view.getUint8(offset);

        offset += 20; // Version (1), flags (3), system ID (16)

        if (version > 0) {
            if (offset + 4 > pssh.byteLength) {
                return null;
            }
            offset += 4 + (16 * view.getUint32(offset)); // Key ID count (4) and All key IDs (16*count)
        }

        offset += 4; // Data size
        if (offset > pssh.byteLength) {
            return null;
        }
        return pssh.slice(offset);
    }

    /**
     * Returns the PSSH associated with the given key system from the concatenated
     * list of PSSH boxes in the given initData
     *
     * @param {KeySystem} keySystem the desired
     * key system
     * @param {ArrayBuffer} initData 'cenc' initialization data.  Concatenated list of PSSH.
     * @returns {ArrayBuffer|null} The PSSH box data corresponding to the given key system, null if not found
     * or null if a valid association could not be found.
     */
    static getPSSHForKeySystem(keySystem, initData) {
        let psshList = CommonEncryption.parsePSSHList(initData);
        if (keySystem && psshList.hasOwnProperty(keySystem.uuid.toLowerCase())) {
            return psshList[keySystem.uuid.toLowerCase()];
        }
        return null;
    }

    /**
     * Parse a standard common encryption PSSH which contains a simple
     * base64-encoding of the init data
     *
     * @param {Object} cpData the ContentProtection element
     * @param {BASE64} BASE64 reference
     * @returns {ArrayBuffer|null} the init data or null if not found
     */
    static parseInitDataFromContentProtection(cpData, BASE64) {
        if ('pssh' in cpData && cpData.pssh) {

            // Remove whitespaces and newlines from pssh text
            cpData.pssh.__text = cpData.pssh.__text.replace(/\r?\n|\r/g, '').replace(/\s+/g, '');

            return BASE64.decodeArray(cpData.pssh.__text).buffer;
        }
        return null;
    }

    /**
     * Parses list of PSSH boxes into keysystem-specific PSSH data
     *
     * @param {ArrayBuffer|ArrayBufferView} data - the concatenated list of PSSH boxes as provided by
     * CDM as initialization data when CommonEncryption content is detected. For a view, only the bytes
     * of the view are parsed
     * @returns {Object} an object that has a property named according to each of
     * the detected key system UUIDs (e.g. 00000000-0000-0000-0000-0000000000)
     * and a ArrayBuffer (the entire PSSH box) as the property value. Empty if data is null or undefined
     */
    static parsePSSHList(data) {

        if (data === null || data === undefined) {
            return {};
        }

        // A typed array may be a view on a part of its buffer, so parse only the bytes of the view
        let dv = ArrayBuffer.isView(data)
            ? new DataView(data.buffer, data.byteOffset, data.byteLength)
            : new DataView(data);
        let done = false;
        let pssh = {};

        // Every read below stays inside the current box, and every box is checked to end inside the data
        let byteCursor = 0;
        while (!done) {

            let size,
                nextBox,
                version,
                systemID;
            let boxStart = byteCursor;
            const remainingBytes = dv.byteLength - byteCursor;

            // Stop at the end of the data, and at trailing bytes too short for a box header
            if (remainingBytes < 8) {
                break;
            }

            /* Box size */
            size = dv.getUint32(byteCursor);
            const hasLargeSize = size === 1;
            if (hasLargeSize) {
                // Size 1: a 64-bit size follows the box type, and the header is 16 bytes long
                if (remainingBytes < 16) {
                    break;
                }
                size = dv.getUint32(byteCursor + 8) * 0x100000000 + dv.getUint32(byteCursor + 12);
                if (size < 16) {
                    break;
                }
            } else if (size === 0) {
                // Size 0: the box extends to the end of the data
                size = remainingBytes;
            }
            // A box is at least as long as its 8-byte header
            if (size < 8) {
                break;
            }
            // A box that claims to end after the data ends at the end of the data, as some packagers write a wrong size
            size = Math.min(size, remainingBytes);
            nextBox = byteCursor + size;
            byteCursor += 4;

            /* Verify PSSH, at least as long as its header: size, type, version and flags, system ID, data size.
               A pssh box with a 64-bit size is skipped, as getPSSHData reads the header of a box with a 32-bit size */
            if (hasLargeSize || dv.getUint32(byteCursor) !== 0x70737368 || size < 32) {
                byteCursor = nextBox;
                continue;
            }
            byteCursor += 4;

            /* Version must be 0 or 1 */
            version = dv.getUint8(byteCursor);
            if (version !== 0 && version !== 1) {
                byteCursor = nextBox;
                continue;
            }
            byteCursor++;

            byteCursor += 3; /* skip flags */

            // 16-byte UUID/SystemID
            systemID = '';
            let i, val;
            for (i = 0; i < 4; i++) {
                val = dv.getUint8(byteCursor + i).toString(16);
                systemID += (val.length === 1) ? '0' + val : val;
            }
            byteCursor += 4;
            systemID += '-';
            for (i = 0; i < 2; i++) {
                val = dv.getUint8(byteCursor + i).toString(16);
                systemID += (val.length === 1) ? '0' + val : val;
            }
            byteCursor += 2;
            systemID += '-';
            for (i = 0; i < 2; i++) {
                val = dv.getUint8(byteCursor + i).toString(16);
                systemID += (val.length === 1) ? '0' + val : val;
            }
            byteCursor += 2;
            systemID += '-';
            for (i = 0; i < 2; i++) {
                val = dv.getUint8(byteCursor + i).toString(16);
                systemID += (val.length === 1) ? '0' + val : val;
            }
            byteCursor += 2;
            systemID += '-';
            for (i = 0; i < 6; i++) {
                val = dv.getUint8(byteCursor + i).toString(16);
                systemID += (val.length === 1) ? '0' + val : val;
            }
            byteCursor += 6;

            systemID = systemID.toLowerCase();

            /* PSSH Data Size */
            byteCursor += 4;

            /* PSSH Data */
            pssh[systemID] = dv.buffer.slice(dv.byteOffset + boxStart, dv.byteOffset + nextBox);
            byteCursor = nextBox;
        }

        return pssh;
    }

    static getLicenseServerUrlFromMediaInfo(mediaInfoArr, schemeIdUri) {
        try {

            if (!mediaInfoArr || mediaInfoArr.length === 0) {
                return null;
            }

            let i = 0;
            let licenseServer = null;

            while (i < mediaInfoArr.length && !licenseServer) {
                const mediaInfo = mediaInfoArr[i];

                if (mediaInfo && mediaInfo.contentProtection && mediaInfo.contentProtection.length > 0) {
                    const targetProtectionData = mediaInfo.contentProtection.filter((cp) => {
                        return cp.schemeIdUri && cp.schemeIdUri === schemeIdUri;
                    });

                    if (targetProtectionData && targetProtectionData.length > 0) {
                        let j = 0;
                        while (j < targetProtectionData.length && !licenseServer) {
                            const contentProtection = targetProtectionData[j];
                            if (contentProtection.laUrl
                                && contentProtection.laUrl.__prefix
                                && LICENSE_SERVER_MANIFEST_CONFIGURATIONS.prefixes
                                    .includes(contentProtection.laUrl.__prefix)
                                && contentProtection.laUrl.__text) {
                                licenseServer = contentProtection.laUrl.__text;
                            }
                            j += 1;
                        }
                    }
                }
                i += 1;
            }
            return licenseServer;
        } catch (e) {
            return null;
        }
    }

    static hexKidToBufferSource(hexKid) {
        const cleanedHexKid = hexKid.replace(/-/g, '');

        const typedArray = new Uint8Array(cleanedHexKid.match(/[\da-f]{2}/gi).map(function (h) {
            return parseInt(h, 16)
        }))

        return typedArray.buffer
    }
}

export default CommonEncryption;
