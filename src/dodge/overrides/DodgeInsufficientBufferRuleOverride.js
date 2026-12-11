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

/**
 * Dodge override for InsufficientBufferRule.
 *
 * The rule waits out its first segments after a start or a seek (segmentIgnoreCount), counting them as their appends
 * end. A defended stream's segments go in at moments of the member's own, so while a defense is active. the warm-up
 * counts its releases instead (MEDIA_FRAGMENT_LOADED, which DodgeHandler fires at the buffer directive that
 * releases a segment), which come at the same buffer directives in every member of a set.
 *
 * Registered via mediaPlayer.extend('InsufficientBufferRule', DodgeInsufficientBufferRuleOverride, true).
 */
function DodgeInsufficientBufferRuleOverride() {
    const context = this.context;
    const parent = this.parent;
    const _parentOnBytesAppended = parent._onBytesAppended;

    function _isDodgeActive() {
        const dodgeHandler = context._dodgeHandler;
        return !!(dodgeHandler && dodgeHandler.isDodgeActive && dodgeHandler.isDodgeActive());
    }

    function _onBytesAppended(e) {
        if (!_isDodgeActive()) {
            _parentOnBytesAppended.call(parent, e);
        }
    }

    function _onMediaFragmentLoaded(e) {
        if (_isDodgeActive() && e.chunk) {
            _parentOnBytesAppended.call(parent, { mediaType: e.mediaType, startTime: e.chunk.start });
        }
    }

    return {
        _onBytesAppended,
        _onMediaFragmentLoaded,
    };
}

export default DodgeInsufficientBufferRuleOverride;
