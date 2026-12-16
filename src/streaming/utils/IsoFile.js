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

import IsoBox from '../vo/IsoBox.js';
import FactoryMaker from '../../core/FactoryMaker.js';
import { filterIsoBoxes, findIsoBox } from '@svta/cml-iso-bmff';

function IsoFile() {

    let instance,
        parsedIsoFile;

    /**
     * @param {string} type
     * @returns {IsoBox|null}
     * @memberof IsoFile#
     */
    function getBox(type) {
        if (!type || !hasBoxes()) {
            return null;
        }

        return convertToDashIsoBox(findIsoBox(parsedIsoFile.boxes, (box) => box.type === type));
    }

    /**
     * @param {string} type
     * @returns {Array|null} array of {@link IsoBox}
     * @memberof IsoFile#
     */
    function getBoxes(type) {
        if (!type || !hasBoxes()) {
            return [];
        }

        return filterIsoBoxes(parsedIsoFile.boxes, (box) => box.type === type).map(convertToDashIsoBox);
    }

    /**
     * @param {object} value - The parsed file: an object with the list of the top boxes in its boxes field
     * @memberof IsoFile#
     */
    function setData(value) {
        parsedIsoFile = value;
    }

    /**
     * @returns {IsoBox|null}
     * @memberof IsoFile#
     */
    function getLastBox() {
        if (!hasBoxes()) {
            return null;
        }

        return convertToDashIsoBox(parsedIsoFile.boxes[parsedIsoFile.boxes.length - 1]);
    }

    function hasBoxes() {
        return !!parsedIsoFile && Array.isArray(parsedIsoFile.boxes) && parsedIsoFile.boxes.length > 0;
    }

    function convertToDashIsoBox(boxData) {
        if (!boxData) {
            return null;
        }

        return new IsoBox(boxData);
    }

    instance = {
        getBox: getBox,
        getBoxes: getBoxes,
        setData: setData,
        getLastBox: getLastBox
    };

    return instance;
}

IsoFile.__dashjs_factory_name = 'IsoFile';
export default FactoryMaker.getClassFactory(IsoFile);
