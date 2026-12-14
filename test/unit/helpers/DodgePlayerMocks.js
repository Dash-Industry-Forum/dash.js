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

import Debug from '../../../src/core/Debug.js';

/**
 * What MediaPlayer gives DodgeHandler, for tests that do not play anything: a stream controller with no active stream,
 * and a player with no element content and text enabled. Each method answers as the handler's checks did when a test
 * passed no stream controller, or a player without the method. A test passes what it plays through `overrides`.
 */

/**
 * A stream controller with no active stream. Unless a test gives one, `getStreamById` names a stream whose stream
 * processors are the active ones, as the handler read them where a stream controller had no `getStreamById`.
 * @param {Object} [overrides]
 * @returns {Object}
 */
export function streamControllerMock(overrides = {}) {
    const mock = Object.assign({
        getActiveStreamProcessors: () => [],
        getActiveStream: () => null,
        getIsStreamSwitchInProgress: () => false
    }, overrides);
    if (!overrides.getStreamById) {
        mock.getStreamById = () => ({ getStreamProcessors: () => mock.getActiveStreamProcessors() });
    }
    return mock;
}

/**
 * A player: its Debug the context's (where the handler read the context's own without `getDebug`), text enabled, and
 * an element with nothing buffered.
 * @param {Object} context
 * @param {Object} [overrides]
 * @returns {Object}
 */
export function mediaPlayerMock(context, overrides = {}) {
    return Object.assign({
        extend: () => {},
        getDebug: () => Debug(context).getInstance(),
        isTextEnabled: () => true,
        getVideoElement: () => ({
            buffered: { length: 0, start: () => NaN, end: () => NaN },
            currentTime: 0
        })
    }, overrides);
}
