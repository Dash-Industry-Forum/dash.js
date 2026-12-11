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

import { getDodgeDebug } from '../utils/DodgeDebug.js';
import { getDodgeSettings } from '../utils/DodgeSettings.js';
import { applyRequestPadding } from '../utils/RequestPadding.js';

/**
 * Overrides XHRLoader.load() to apply request-level padding for Dodge
 * requests before delegating to the parent implementation.
 *
 * When `dodge.paddingLengthBase` is set, the requests the DodgeHandler
 * selects (every request of a defended source) are padded so that the
 * approximate HTTP/1.1 wire size (URL + all request headers) falls in
 * `[paddingLengthBase, paddingLengthBase + paddingLengthRandom]`.
 */
function DodgeXHRLoaderOverride() {

    const context = this.context;
    const parent = this.parent;
    const _parentLoad = parent.load;

    const settings = getDodgeSettings(context);
    const logger = getDodgeDebug(context).getLogger(this);

    /**
     * Pad the request if the DodgeHandler selects it, and delegate to
     * the parent XHRLoader.
     * @param {CommonMediaRequest} commonMediaRequest
     * @param {CommonMediaResponse} commonMediaResponse
     */
    function load(commonMediaRequest, commonMediaResponse) {
        const dodgeHandler = context._dodgeHandler;
        const request = commonMediaRequest.customData ? commonMediaRequest.customData.request : undefined;
        if (dodgeHandler && dodgeHandler.shouldPadRequest(request)) {
            const isPadded = applyRequestPadding(commonMediaRequest, settings, logger);
            // A request whose own length would reach the wire is not sent where the handler refuses it.
            if (!isPadded && dodgeHandler.refuseUnpaddedRequest &&
                    dodgeHandler.refuseUnpaddedRequest(request, commonMediaRequest.url)) {
                return false;
            }
        }
        if (dodgeHandler && dodgeHandler.isCycleRequest && dodgeHandler.isCycleRequest(request)) {
            _timeOutWhenIdle(commonMediaRequest);
        }
        return _parentLoad.call(parent, commonMediaRequest, commonMediaResponse);
    }

    /**
     * Turn the timeout of a cycle request from a limit on the whole transfer
     * into a limit on how long the transfer may go without receiving data.
     *
     * dash.js applies fragmentRequestTimeout to the whole transfer. That suits
     * a single segment of the representation ABR chose, which is sized to the
     * measured throughput. A cycle's size is fixed by the plan, so on a slow
     * network, a large cycle can never finish within the timeout.
     *
     * XMLHttpRequest always measures its timeout from the start of the request,
     * but the value may be changed while the request is running. Each progress
     * event therefore sets it to the time elapsed so far plus the original
     * timeout, so the request times out only once that long has passed with
     * no progress. A connection that dies silently still times out, and the
     * request then fails and is retried like any other timed-out request.
     * @param {CommonMediaRequest} commonMediaRequest
     */
    function _timeOutWhenIdle(commonMediaRequest) {
        const idleInMs = commonMediaRequest.timeout;
        const customData = commonMediaRequest.customData;
        if (!(idleInMs > 0) || !customData) {
            return;
        }
        const startInMs = Date.now();
        const onprogress = customData.onprogress;
        customData.onprogress = function (event) {
            if (event && event.target && 'timeout' in event.target) {
                event.target.timeout = Date.now() - startInMs + idleInMs;
            }
            return onprogress ? onprogress.call(this, event) : undefined;
        };
    }

    return { load };
}

export default DodgeXHRLoaderOverride;
