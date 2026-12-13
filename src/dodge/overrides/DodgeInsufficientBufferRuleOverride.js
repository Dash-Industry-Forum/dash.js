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
 * end. A defended stream's segments go in at moments of the member's own, so for a stream DodgeHandler reports, the
 * warm-up counts its buffer directives instead, as BOLA sees them (DodgeBolaRuleOverride): one at each data buffer
 * directive, at the same moment in every member of a set. Counting the segments released there would leave a shorter
 * member's warm-up standing through its trailing padding, which releases nothing where a longer member releases its
 * segments, so after a seek of the viewer's there the longer member's rule would vote and the shorter member's not.
 * A stream no directive is reported for counts its releases (MEDIA_FRAGMENT_LOADED) while a defense is active, and
 * its appends otherwise, as dash.js does.
 *
 * Registered via mediaPlayer.extend('InsufficientBufferRule', DodgeInsufficientBufferRuleOverride, true).
 */
function DodgeInsufficientBufferRuleOverride() {
    const context = this.context;
    const parent = this.parent;
    const _parentOnBytesAppended = parent._onBytesAppended;
    const _parentReset = parent.reset;
    const dodgeHandler = context._dodgeHandler;
    // Stream and media type, for each stream whose buffer directives are reported.
    const reported = new Set();

    dodgeHandler.addBufferDirectiveListener(_onBufferDirective);

    function _isDodgeActive() {
        return !!(dodgeHandler && dodgeHandler.isDodgeActive && dodgeHandler.isDodgeActive());
    }

    function _onBufferDirective(e) {
        reported.add(e.streamId + ':' + e.mediaType);
        _parentOnBytesAppended.call(parent, { mediaType: e.mediaType, startTime: e.start });
    }

    function _onBytesAppended(e) {
        if (!_isDodgeActive()) {
            _parentOnBytesAppended.call(parent, e);
        }
    }

    function _onMediaFragmentLoaded(e) {
        if (_isDodgeActive() && e.chunk && !reported.has(e.streamId + ':' + e.mediaType)) {
            _parentOnBytesAppended.call(parent, { mediaType: e.mediaType, startTime: e.chunk.start });
        }
    }

    function reset() {
        reported.clear();
        dodgeHandler.removeBufferDirectiveListener(_onBufferDirective);
        _parentReset.call(parent);
    }

    return {
        _onBytesAppended,
        _onMediaFragmentLoaded,
        reset,
    };
}

export default DodgeInsufficientBufferRuleOverride;
