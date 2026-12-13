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
 * Dodge override for BolaRule.
 *
 * BOLA keeps a state per stream from the segments it sees loaded: the representation it is on, and a placeholder
 * buffer it grows and decays at each one. DodgeHandler fires dash.js's MEDIA_FRAGMENT_LOADED where a buffer directive
 * releases a segment, with the representation the segment's bytes came from, so a member that fetches a cycle group
 * from another representation would set BOLA on that one, and a shorter member in its trailing padding, which
 * releases nothing, would stop decaying its placeholder where other videos go on. For a stream DodgeHandler reports,
 * BOLA sees its buffer directives instead: one at each data buffer directive, at a position every member of a set
 * shares, with the representation the stream plays.
 *
 * BOLA's own MEDIA_FRAGMENT_LOADED listener stays, as what it sees of any stream no buffer directive is reported for
 * (a plain MPD with the module loaded, a track a source leaves unshaped). A defended stream's releases at data buffer
 * directives do not get through it: DodgeHandler reports each data buffer directive before it fires what the directive
 * releases (_onFragmentLoadingCompleted), so the stream is among those reported by the time its first release comes.
 *
 * Registered via mediaPlayer.extend('BolaRule', DodgeBolaRuleOverride, true).
 */
function DodgeBolaRuleOverride() {
    const context = this.context;
    const parent = this.parent;
    const _parentOnMediaFragmentLoaded = parent._onMediaFragmentLoaded;
    const _parentGetLevelAtNewSegment = parent._getLevelAtNewSegment;
    const _parentReset = parent.reset;
    const dodgeHandler = context._dodgeHandler;
    // Stream and media type, for each stream BOLA sees from its buffer directives, and the media types alone.
    const reported = new Set();
    const reportedTypes = new Set();

    dodgeHandler.addBufferDirectiveListener(_onBufferDirective);

    function _onBufferDirective(e) {
        reported.add(e.streamId + ':' + e.mediaType);
        reportedTypes.add(e.mediaType);
        _parentOnMediaFragmentLoaded.call(parent, {
            streamId: e.streamId,
            chunk: { start: e.start, duration: e.duration, representation: e.representation }
        });
    }

    function _onMediaFragmentLoaded(e) {
        const representation = e && e.chunk && e.chunk.representation;
        if (representation && representation.mediaInfo &&
                reported.has(e.streamId + ':' + representation.mediaInfo.type)) {
            return;
        }
        _parentOnMediaFragmentLoaded.call(parent, e);
    }

    // BOLA caps its placeholder buffer at a segment's arrival with the level dash.js last recorded, which a stream
    // records at moments of its own (its appends, the element's timeupdate): members of a set whose levels are equal
    // at every moment would cap it differently. For a media type BOLA hears from buffer directives, the level is
    // recorded again first, at the response or buffer directive every member reaches at the same moment.
    function _getLevelAtNewSegment(mediaType) {
        if (reportedTypes.has(mediaType)) {
            dodgeHandler.refreshBufferLevel(mediaType);
        }
        return _parentGetLevelAtNewSegment.call(parent, mediaType);
    }

    function reset() {
        reported.clear();
        reportedTypes.clear();
        dodgeHandler.removeBufferDirectiveListener(_onBufferDirective);
        _parentReset.call(parent);
    }

    return {
        _getLevelAtNewSegment,
        _onMediaFragmentLoaded,
        reset
    };
}

export default DodgeBolaRuleOverride;
