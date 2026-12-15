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

import ErrorsBase from '../../core/errors/ErrorsBase.js';

/**
 * @class
 */
class DodgeErrors extends ErrorsBase {
    constructor() {
        super();
        /**
         * Error code returned when Dodge strict mode is enabled but no extended manifest or defended stream info is
         * available
         */
        this.DODGE_STRICT_MODE_ERROR_CODE = 300;
        this.DODGE_STRICT_MODE_ERROR_MESSAGE = 'DODGE_STRICT_MODE_ERROR: Strict mode is enabled but defense info is unavailable.';

        /**
         * Error code returned when an extended manifest embeds a dynamic (live) MPD. Live content keeps adding segments
         * that have no cycle in the fixed cycle array, so there is no defense to run and no partial defense to degrade
         * to. Unlike the strict mode error, this one does not depend on dodge.strictMode.
         */
        this.DODGE_DYNAMIC_MANIFEST_ERROR_CODE = 301;
        this.DODGE_DYNAMIC_MANIFEST_ERROR_MESSAGE = 'DODGE_DYNAMIC_MANIFEST_ERROR: Extended manifests embed a dynamic (live) MPD, which has no cycles for the segments it will add.';
    }
}

let dodgeErrors = new DodgeErrors();
export default dodgeErrors;
