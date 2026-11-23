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
import { closeHoleBefore, readTrackTiming, shiftToBufferEnd } from '../utils/HoleCloser.js';
import { HTTPRequest } from '../../streaming/vo/metrics/HTTPRequest.js';

// How far short of a segment's start the playhead must be, once playback is
// under way, for a better copy of it to go in. Some browsers (e.g., Chrome)
// decode ahead of the playhead, and replacing frames they have already read
// pause the picture until a keyframe it can use arrives.
const UPGRADE_LEAD_IN_SECONDS = 0.5;

// How far ahead of the playhead an overlap a quality overwrite brings is moved
// away. Some browsers' (e.g., Chrome's) video streams read ahead of the playhead,
// and while playback stalls it reads its whole buffer; further ahead, MSE takes
// out the overlapped frames before the stream has read them, and nothing is
// lost but those frames.
const OVERLAP_LEAD_IN_SECONDS = 2;

// The widest overlap moved away. Representations whose segments start at different
// frames overlap by a few frames on a quality override; a wider overlap is not one,
// and moving a segment that far would put its picture behind the sound.
const OVERLAP_SHIFT_MAX_IN_SECONDS = 0.25;

// A defended stream's playhead stalls with this much real media left.
const PLAYHEAD_STALL_THRESHOLD_IN_SECONDS = 1;

/**
 * Dodge override, adds mock buffer support to BufferController.
 *
 * `currentMockBuffer` accumulates over time and is synced to the vanilla
 * BufferController via _parentSetMockBuffer.call(parent,). The parent's updateBufferLevel()
 * adds mockBuffer to the reported buffer level.
 *
 * Two separate mechanisms update it:
 *  - onBufferCycleLoaded: increments by (segmentDuration - actualDuration) after
 *    each non-trailing buffer cycle, absorbing variance in segment durations.
 *    This value can be negative if a segment is longer than the MPD duration.
 *  - onPaddingLoaded: increments by segmentDuration once for each trailing
 *    index a trailing buffer cycle releases, covering the virtual buffer time
 *    after all playable content.
 *
 * Beside it, a segment a buffer directive releases is credited its nominal duration
 * from its release until its append ends: the level counts it from the response, as
 * the scheduler's tick after the response does (PACE-13), not from the end of an
 * append, which takes each member of a set its own time. As the append adds to the
 * buffered end the credit gives way by as much, since a browser may report the
 * segment buffered before the append has ended, and once it ends the variance
 * above takes the rest of its place.
 *
 * During the trailing phase, updateBufferLevel drains mockBuffer by the time
 * this playhead stood still while a longer member's would have played on (the
 * playhead clock's standstill time: not while the viewer pauses, at the playback
 * rate, and not for a seek of the viewer's or the wait at its target), so the
 * reported buffer level falls as a longer member's does once real content is
 * exhausted and the padding cycles go out one fake segment per segment duration.
 * It does not wait for the player to reach the declared stream end: actual
 * media routinely falls a fraction short of the nominal duration, and no
 * end comes.
 *
 * The playhead a defended stream's level is measured against, the trailing
 * drain's included, is the one a player without holes would have (utils/PlayheadClock.js),
 * not the real one: a seek across a hole holds the real playhead while the decoder
 * restarts, which can leak information when videos are defended. updateBufferLevel
 * tells that clock where the buffer ends, and _getPlayheadLag
 * hands the parent how far ahead of the real playhead it runs.
 *
 * A defended video segment that would start a few frames after the buffer's end,
 * where a quality override or the encode leaves a hole, has its first frame moved
 * back to that end before it is appended (utils/HoleCloser.js), so the
 * decoder plays across and no seek, with its pause, is needed.
 * 
 * Alternate-representation init segments are also cached locally here (not the
 * same as dash.js's native caching), which allows for quality overrides in the
 * extended manifest - intentionally downloading segments from a sibling
 * representation (of the same media type/period). This can, for example,
 * be used to conceal large segments by fetching a smaller version.
 */
function DodgeBufferControllerOverride(config) {

    config = config || {};
    const context = this.context;
    const parent = this.parent;
    const _parentReset = parent.reset;
    const _parentSetMockBuffer = parent.setMockBuffer;
    const _parentUpdateBufferLevel = parent.updateBufferLevel;
    const _parentOnInitFragmentLoaded = parent._onInitFragmentLoaded;
    const _parentGetIsBufferingCompleted = parent.getIsBufferingCompleted;
    const _parentSetIsBufferingCompleted = parent.setIsBufferingCompleted;
    const _parentPrepareForPlaybackSeek = parent.prepareForPlaybackSeek;
    const _parentHasBufferAtTime = parent.hasBufferAtTime;
    const _parentGetRealBufferLength = parent._getRealBufferLengthInSeconds;

    const dashHandler = config.dashHandler;
    const capabilities = config.capabilities;
    const playbackController = config.playbackController;
    const type = config.type;

    const debug = getDodgeDebug(context);
    const settings = config.settings;

    let logger,
        currentMockBuffer,
        trailClock,
        altInitCache,
        // representation id -> {timescale, defaultSampleDurationInTicks, presentationOffsetInTicks} from its init.
        trackTimings,
        // segment index -> bandwidth of the copy currently in the SourceBuffer: where the representation changes
        // between neighboring segments (ABR or a quality override), and whether a refetched copy is better.
        appendedBandwidths,
        // indices whose bytes were rewritten (hole closed or shifted); an upgrade must not overwrite their start.
        movedBack,
        // segment index -> a better copy of the segment waiting until the next segment is upgraded too.
        heldUpgrades,
        // the better copy whose append is under way: the segment it replaces, and where the buffer at the playhead
        // ended when the append began; null when none is.
        upgradeInFlight,
        // a promise chain that serializes every append (releases, inits, upgrades) in order.
        appendChain,
        // set while the handler is trailing; keeps the parent's completion hidden after the last trailing request goes
        // out, until its response arrives, and through a seek out of the phase.
        completionDeferred,
        // the deferred completion has been handed back; keeps the trailing phase open (isTrailingPhaseOpen) while the
        // media source ends the stream, until content cycles load again (a seek back).
        completionReleased,
        // the parent reported completion while the handler still had cycles to request; hidden until a response
        // arrives after the last request, or until the trailing deferral releases it.
        completionHeld,
        // trailing indices whose buffer directive has been credited in this trailing phase: a switch can request
        // one again.
        creditedTrailingIndices,
        // released segments whose append has not ended, by the request that fetched each: its nominal duration
        // and, once its append has begun, the buffered end it began from.
        releaseCredits,
        // a seek to where nothing was buffered cleared the media the variance was banked for; the next release
        // sets it from where its own media ends.
        isVarianceStale;

    function setup() {
        logger = debug.getLogger({ __dashjs_factory_name: 'DodgeBufferControllerOverride' });
        currentMockBuffer = 0;
        trailClock = null;
        altInitCache = new Map();
        trackTimings = new Map();
        appendedBandwidths = new Map();
        movedBack = new Set();
        heldUpgrades = new Map();
        upgradeInFlight = null;
        appendChain = Promise.resolve();
        completionDeferred = false;
        completionReleased = false;
        completionHeld = false;
        creditedTrailingIndices = new Set();
        releaseCredits = new Map();
        isVarianceStale = false;
    }

    function reset(errored, keepBuffers) {
        currentMockBuffer = 0;
        trailClock = null;
        altInitCache.clear();
        trackTimings.clear();
        appendedBandwidths.clear();
        movedBack.clear();
        heldUpgrades.clear();
        upgradeInFlight = null;
        appendChain = Promise.resolve();
        completionDeferred = false;
        completionReleased = false;
        completionHeld = false;
        creditedTrailingIndices.clear();
        releaseCredits.clear();
        isVarianceStale = false;
        _parentReset.call(parent, errored, keepBuffers);
    }

    /**
     * A seek to where nothing is buffered: StreamProcessor calls this only
     * then, and dash.js clears the buffer around the target. The variance
     * banked so far (PACE-6) is where the media cleared ended against where
     * its segments end nominally, summed segment by segment, and the media
     * appended from the target on starts wherever its first segment does,
     * so the next release sets the variance afresh. dash.js also aborts what
     * has not been appended, so a release still being appended adds nothing
     * at the target.
     *
     * Such a seek resumes the plan in the content, so it also leaves the
     * trailing phase: the credit for padding past the content's end goes now,
     * not when the first content cycle loads. With the playhead at the end of
     * the content, that credit is the whole level, within a segment of the
     * target, where the scheduler does not request: the first content
     * cycle would never be requested (END-9).
     * @returns {Promise}
     */
    function prepareForPlaybackSeek() {
        isVarianceStale = true;
        releaseCredits.clear();
        if (trailClock || completionReleased) {
            currentMockBuffer = 0;
            trailClock = null;
            creditedTrailingIndices.clear();
            completionReleased = false;
        }
        _syncMockBuffer();
        return _parentPrepareForPlaybackSeek.call(parent);
    }

    /**
     * Whether the period has finished buffering, as everything outside
     * BufferController sees it.
     *
     * The parent decides this from its own private flag, and it sets that flag
     * as soon as the buffered range reaches the period end, which happens the
     * moment the last content segment is appended. The trailing padding cycles
     * still have to go out at that point, and `ScheduleController.startScheduleTimer`
     * refuses to arm a timer on a completed buffer, so the phase would end before
     * it began: answer false. `Stream` asks through here too, so answering false
     * also holds back `mediaSource.endOfStream()` until the padding is done.
     *
     * `getIsTrailing()` goes false when the *last* trailing cycle is requested
     * rather than when its response arrives, so the answer stays deferred until
     * `onPaddingLoaded` sees that response. A seek out of the phase leaves the
     * deferral in place, because the cycles are still unfinished.
     *
     * The deferral is per phase, not per session. Seeking backward out of a
     * finished stream replays the cycles and reaches the trailing padding again,
     * and that second phase needs the same treatment as the first.
     *
     * Completion is also held while the handler has cycles left to request,
     * before the trailing phase.
     *
     * @returns {boolean} True when nothing further is expected.
     */
    function getIsBufferingCompleted() {
        if (dashHandler && dashHandler.getIsTrailing && dashHandler.getIsTrailing()) {
            return false;
        }
        if (completionDeferred || completionHeld) {
            return false;
        }
        const completed = _parentGetIsBufferingCompleted.call(parent);
        if (completed && dashHandler && dashHandler.hasUnrequestedCycles && dashHandler.hasUnrequestedCycles()) {
            logger.debug('Buffering completed with cycles still unrequested, holding the completion');
            completionHeld = true;
            return false;
        }
        return completed;
    }

    /**
     * Stalls are decided from real media. Outside the trailing phase, the mock
     * buffer holds the duration variance alone, which no media backs: counted, it
     * holds a stall off while the playhead runs on past the video with the sound, the
     * picture standing still. In the trailing phase, it stands for the padding past
     * the end of the content, where the playhead waits at the end.
     * @param {number} mockBufferInSeconds
     * @return {number}
     */
    function _getMockBufferForStalls(mockBufferInSeconds) {
        return isTrailingPhaseOpen() ? mockBufferInSeconds : 0;
    }

    /**
     * A defended stream's playhead stalls before the picture runs out: at an open-GOP
     * segment's end, Chrome's decoder could stop for good after an underflow (PLAY-3).
     * @param {number} stallThreshold
     * @return {number}
     */
    function _getPlayheadStallThreshold(stallThreshold) {
        const isDefended = dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended();
        return isDefended ? Math.max(stallThreshold, PLAYHEAD_STALL_THRESHOLD_IN_SECONDS) : stallThreshold;
    }

    /**
     * ABR's buffer state, and BUFFER_EMPTY and BUFFER_LOADED, follow the level the scheduler
     * reads, measured against the playhead clock (PACE-11), so they change at the same point of
     * the plan in every member of a set. Decided from real media, as the playhead's stall is,
     * they followed each member's own segment lengths, and so did ABR's decisions (PLAY-3).
     * @param {number} stallLevelInSeconds
     * @param {number} bufferLevelInSeconds
     * @return {number}
     */
    function _getLevelForBufferState(stallLevelInSeconds, bufferLevelInSeconds) {
        return dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended()
            ? bufferLevelInSeconds
            : stallLevelInSeconds;
    }

    /**
     * Whether the trailing phase is under way as far as this stream's end is
     * concerned: the handler is trailing, or the completion the getter above
     * hides is still deferred because the final padding response has not
     * arrived, or that completion has been released and the stream is on
     * its way to ending through the media source.
     *
     * @returns {boolean}
     */
    function isTrailingPhaseOpen() {
        if (dashHandler && dashHandler.getIsTrailing && dashHandler.getIsTrailing()) {
            return true;
        }
        return !!(completionDeferred || completionReleased);
    }

    // The stream has left the trailing phase through a seek back into content: the handler is not trailing and
    // has cycles to request. After the last trailing cycle is requested it is not trailing either, with
    // nothing left.
    function _hasLeftTrailingPhase() {
        return !!dashHandler && !(dashHandler.getIsTrailing && dashHandler.getIsTrailing()) &&
            !!(dashHandler.hasUnrequestedCycles && dashHandler.hasUnrequestedCycles());
    }

    /**
     * Hand the verdict back to the parent, once.
     *
     * `BufferController._checkIfBufferingCompleted` only fires BUFFERING_COMPLETED
     * on the transition of its private flag, and that transition already happened
     * while this override was hiding it. Nothing would fire it a second time, so
     * `Stream` would never re-evaluate and the stream would never end. Re-assert
     * the value the parent already holds to fire the event again.
     */
    function _releaseBufferingCompleted() {
        completionDeferred = false;
        completionHeld = false;
        completionReleased = true;
        if (_parentGetIsBufferingCompleted.call(parent)) {
            logger.debug('Trailing cycles finished, releasing the deferred buffering completion');
            _parentSetIsBufferingCompleted.call(parent, true);
        }
    }

    /**
     * Release a completion held back while cycles were unrequested, once a
     * cycle arrives after the last request. Not while trailing: the trailing
     * deferral owns the completion from there and releases it itself.
     */
    function _releaseHeldCompletion() {
        if (!completionHeld || !dashHandler || dashHandler.hasUnrequestedCycles() ||
                (dashHandler.getIsTrailing && dashHandler.getIsTrailing())) {
            return;
        }
        completionHeld = false;
        if (_parentGetIsBufferingCompleted.call(parent)) {
            logger.debug('Last cycle arrived, releasing the held buffering completion');
            _parentSetIsBufferingCompleted.call(parent, true);
        }
    }

    /**
     * Called after a non-trailing buffer cycle completes. Increments the mock
     * buffer by the difference between the nominal and actual segment duration,
     * absorbing variance. The value can be negative when a segment is slightly
     * longer than segmentDuration.
     * 
     * The segment's release credit ends here, as its real duration and the
     * variance take its place, so the level does not move.
     * @param {Object} e
     * @param {Object} e.representation
     * @param {number} e.actualDuration - Actual segment duration from the timeline.
     * @param {Object} [e.request] - The request that fetched the segment.
     */
    function onBufferCycleLoaded(e) {
        if (e.request) {
            releaseCredits.delete(e.request);
        }
        // The trailing phase begins when the last content cycle is requested (END-1), so the last segment's
        // append can end in it: that adds the segment's variance to what the phase carries. Only a content
        // cycle requested after a seek out of the phase leaves it.
        if (_hasLeftTrailingPhase()) {
            completionReleased = false;
            if (trailClock) {
                logger.debug('Trailing reset on buffer cycle loaded, ' + trailClock.drainedInSeconds +
                    ' s had drained');
                currentMockBuffer = 0;
                trailClock = null;
                creditedTrailingIndices.clear();
                _syncMockBuffer();
            }
        }
        
        const rebasedInSeconds = isVarianceStale ? _getVarianceFromEnd(e.request) : NaN;
        isVarianceStale = false;
        if (isNaN(rebasedInSeconds)) {
            currentMockBuffer += e.representation.segmentDuration - e.actualDuration;
        } else {
            currentMockBuffer = rebasedInSeconds;
        }
        _syncMockBuffer();
        // Report the corrected level.
        updateBufferLevel();
        _releaseHeldCompletion();
    }

    /**
     * Whether media is buffered at `time`, which StreamProcessor asks where
     * a seek of the viewer's lands: it keeps the buffer if so, and otherwise
     * clears it and fetches from there. For a defended stream, a hole the gap
     * controller jumps counts as buffered, as in the level (PACE-7): a title's
     * holes are its own, and one member would fetch again where another, with
     * no hole there, plays on.
     * @param {number} time
     * @returns {boolean}
     */
    function hasBufferAtTime(time) {
        if (_parentHasBufferAtTime.call(parent, time)) {
            return true;
        }
        const gaps = settings.get().streaming.gaps;
        if (!dashHandler || !dashHandler.getIsDefended || !dashHandler.getIsDefended() || !gaps.jumpGaps ||
                !parent.getRangeAt) {
            return false;
        }
        return !!parent.getRangeAt(time, gaps.smallGapLimit);
    }

    /**
     * The variance of a released segment's media that ends its buffered range,
     * holes the gap controller jumps counted as buffered: its nominal end less
     * the range's end. NaN when the segment does not end the range, behind
     * media kept through a seek, whose variance the mock buffer still holds.
     */
    function _getVarianceFromEnd(request) {
        if (!request || !parent.getRangeAt || isNaN(request.startTime) || !(request.duration > 0)) {
            return NaN;
        }
        const nominalEndInSeconds = request.startTime + request.duration;
        const gaps = settings.get().streaming.gaps;
        const range = parent.getRangeAt(request.startTime + request.duration / 2,
            gaps.jumpGaps ? gaps.smallGapLimit : NaN);
        if (!range || Math.abs(range.end - nominalEndInSeconds) >= request.duration / 2) {
            return NaN;
        }
        return nominalEndInSeconds - range.end;
    }

    /**
     * Called when a padding cycle is finished. Increment the mock buffer for
     * trailing cycles; reset it if trailing ended due to a seek.
     *
     * A trailing buffer directive credits a nominal segment once for the trailing index
     * it releases. A switch in the trailing padding resumes bursts back and requests
     * buffer directives again, as a longer video's refetch requests segments it has
     * buffered, and the content cycles such a refetch reaches release nothing new:
     * neither adds to the mock buffer, and neither ends the phase.
     */
    function onPaddingLoaded(e) {
        if (!e.trail) {
            completionReleased = false;
            if (trailClock) {
                logger.debug('Trailing reset on padding loaded, ' + trailClock.drainedInSeconds + ' s had drained');
                currentMockBuffer = 0;
                trailClock = null;
                creditedTrailingIndices.clear();
                _syncMockBuffer();
            }
            _releaseHeldCompletion();
            return;
        }

        if (e.buffer && e.trailingIndex >= 0 && !creditedTrailingIndices.has(e.trailingIndex)) {
            creditedTrailingIndices.add(e.trailingIndex);
            currentMockBuffer += e.representation.segmentDuration;
            _syncMockBuffer();
            // Report it at once, as an appended segment's level is reported: the
            // audio scheduler's target reads the video level last reported.
            updateBufferLevel();
        }

        // A trailing padding response arriving after the handler has left the
        // trailing phase is the last one: the phase ends at the request of the
        // final cycle, and this is that cycle's response. Nothing is left to
        // fetch, so release the completion the getter above has been hiding.
        if (completionDeferred &&
                dashHandler && dashHandler.getIsTrailing && !dashHandler.getIsTrailing()) {
            _releaseBufferingCompleted();
        }
    }

    /**
     * Override init fragment loading for alternate representation init cycles.
     * The defense can provide init cycles that fetch another representation's
     * init segment so it can later be used in quality overrides. Those inits
     * must be cached under the alternate representation's ID but not
     * appended to the home SourceBuffer.
     *
     * We detect the alternate case by chunk.homeRepresentationId: the override
     * in DodgeDashHandlerOverride sets it when cycle.quality resolves to a
     * different representation than the home representation. For alternate
     * inits we save to Dodge's cache; for normal inits we save + delegate.
     */
    function _onInitFragmentLoaded(e) {
        const chunk = e.chunk;
        if (chunk && chunk.homeRepresentationId) {
            altInitCache.set(chunk.representation.id, chunk);
            return;
        }
        if (chunk && chunk.representation) {
            altInitCache.set(chunk.representation.id, chunk);
        }

        appendChain = appendChain
            .then(() => _parentOnInitFragmentLoaded.call(parent, e))
            .catch((err) => {
                // One failed release must not poison the chain for the rest.
                logger.warn('Init fragment append failed, defense may not progress: ' + (err && err.message ? err.message : err));
            });
        return appendChain;
    }

    /**
     * Releases are serialized. The event bus does not await its handlers, so
     * a flush that releases several segments starts every handler back to back.
     * Without a chain, the quality override sandwich below (changeType, alternate
     * init, media, changeType, home init) interleaves with the next release:
     * media lands under the alternate codec, before its own init segment, and
     * out of segment order. Serializing keeps each release whole and preserves
     * the order the events were fired in, which DodgeHandler has already sorted
     * by segment index.
     */
    function _onMediaFragmentLoaded(e) {
        _creditRelease(e);
        appendChain = appendChain
            .then(() => _appendMediaFragment(e))
            .catch((err) => {
                // One failed release must not poison the chain for the rest.
                logger.warn('Media fragment append failed, defense may not progress: ' + (err && err.message ? err.message : err));
            })
            // A release whose append ended without onBufferCycleLoaded (it failed,
            // stalled or measured nothing) gives its credit back.
            .then(() => _endReleaseCredit(e.request));
        return appendChain;
    }

    /**
     * Count a segment a buffer directive released in the level now, at its response:
     * the scheduler's next tick is due a wait after the response, and the append
     * may not have ended by then, on a member's own schedule.
     * 
     * Only the releases whose append corrects the mock buffer by their real
     * duration (BufferController._onAppended): onBufferCycleLoaded ends the credit
     * where that correction begins.
     */
    function _creditRelease(e) {
        const chunk = e.chunk;
        const request = e.request;
        if (!dashHandler || !dashHandler.getIsDefended || !dashHandler.getIsDefended() || !request ||
                !request.buffer || request.trail || !chunk || chunk.segmentType !== HTTPRequest.MEDIA_SEGMENT_TYPE ||
                !chunk.representation || !(chunk.representation.segmentDuration > 0)) {
            return;
        }
        releaseCredits.set(request, { nominalInSeconds: chunk.representation.segmentDuration, startEndInSeconds: NaN });
        _syncMockBuffer();
        updateBufferLevel();
    }

    // The release's append is about to begin: from here what it adds to the buffered
    // end takes the credit's place.
    function _beginReleaseAppend(request) {
        const credit = request ? releaseCredits.get(request) : undefined;
        if (credit) {
            credit.startEndInSeconds = _getBufferedEndInSeconds();
        }
    }

    function _getBufferedEndInSeconds() {
        const sink = parent.getBuffer ? parent.getBuffer() : null;
        const ranges = sink && sink.getAllBufferRanges ? sink.getAllBufferRanges() : null;
        return ranges && ranges.length > 0 ? ranges.end(ranges.length - 1) : 0;
    }

    function _endReleaseCredit(request) {
        if (request && releaseCredits.delete(request)) {
            _syncMockBuffer();
            updateBufferLevel();
        }
    }

    function _getReleaseCreditInSeconds() {
        let creditInSeconds = 0;
        let bufferedEndInSeconds = NaN;
        releaseCredits.forEach((credit) => {
            creditInSeconds += credit.nominalInSeconds;
            if (!isNaN(credit.startEndInSeconds)) {
                if (isNaN(bufferedEndInSeconds)) {
                    bufferedEndInSeconds = _getBufferedEndInSeconds();
                }
                creditInSeconds -= Math.max(0, bufferedEndInSeconds - credit.startEndInSeconds);
            }
        });
        return creditInSeconds;
    }

    /**
     * Override media fragment loading to handle quality override cycles.
     * When a chunk carries a homeRepresentationId, the media bytes come from
     * an alternate representation and require the matching init segment.
     * 
     * Sandwich the media append between changeType() + init segment switches:
     *   changeType(alt) -> append(altInit) -> append(media)
     *   -> changeType(home) -> append(homeInit)
     * 
     * The changeType() calls reset the SourceBuffer's parser state to
     * WAITING_FOR_SEGMENT so each init is parsed as an initialization segment
     * rather than as a (malformed) media segment.
     * 
     * Stalls if either init is missing. When changeType is available
     * (capability supported AND setting enabled), wraps the sandwich with
     * changeType calls; otherwise appends init/media/init without them.
     */
    async function _appendMediaFragment(e) {
        const chunk = e.chunk;
        if (chunk && chunk.representation && chunk.segmentType === HTTPRequest.MEDIA_SEGMENT_TYPE) {
            // A fresh append of this index replaces whatever copy was there:
            // record its bandwidth, forget any earlier rewrite; _closeHole/_shiftOverlap
            // below re-add it to movedBack if they rewrite this copy.
            appendedBandwidths.set(chunk.index, chunk.representation.bandwidth);
            movedBack.delete(chunk.index);
        }

        if (chunk.homeRepresentationId) {
            const alternateRepId = chunk.representation.id;
            const homeRepId = chunk.homeRepresentationId;

            const alternateInit = altInitCache.get(alternateRepId)
                || parent.getInitChunkFromCache(alternateRepId);
            const homeInit = altInitCache.get(homeRepId)
                || parent.getInitChunkFromCache(homeRepId);

            if (!alternateInit || !homeInit) {
                logger.warn('Init segment not cached for quality override (alternate=' + alternateRepId + ', home=' + homeRepId + '), stalling to preserve defense');
                return;
            }

            const useChangeType = capabilities && capabilities.supportsChangeType()
                && settings.get().streaming.buffer.useChangeType;

            const alternateRep = alternateInit.representation;
            const homeRep = homeInit.representation;
            if (useChangeType && (!alternateRep || !homeRep)) {
                logger.warn('Init segment missing representation reference for quality override and useChangeType is enabled, stalling to preserve defense');
                return;
            }

            try {
                if (useChangeType) {
                    await parent.changeType(alternateRep);
                }
                await parent.appendToBuffer(alternateInit);

                // That append made StreamProcessor record the alternate
                // representation as the one the SourceBuffer is initialized for,
                // and start the schedule timer. Put the home representation back
                // before yielding again: a tick that ran now would see the home
                // representation as needing an init segment, find its init cycles
                // used up, and replay the whole sequence on the wire. This runs in
                // the microtask that follows the append, so it lands ahead of the
                // timer. The home init append below records the same thing again.
                _setLastInitializedRepresentation(homeRepId);

                // Quality-override media (a segment fetched from a sibling rung)
                // gets hole closing too.
                const overrideChunk = _closeHole(chunk);
                _beginReleaseAppend(e.request);
                await parent.appendToBuffer(overrideChunk, e.request);
                if (useChangeType) {
                    await parent.changeType(homeRep);
                }
                await parent.appendToBuffer(homeInit);
            } catch (err) {
                logger.warn('Quality override failed; defense may not progress: ' + (err && err.message ? err.message : err));
            }
            return;
        }
        
        // The normal path: every media segment goes through _closeHole
        // (a no-op unless video, defended, and a hole or overlap).
        const appendedChunk = _closeHole(chunk);
        _beginReleaseAppend(e.request);
        return parent.appendToBuffer(appendedChunk, e.request);
    }

    /**
     * A segment the runtime fetched again after a resume, already in the buffer
     * at another representation (DodgeHandler._collectUpgrade). Appended in
     * place of the buffered copy when it is a better one, a higher bandwidth,
     * and the decoder cannot have read it yet: the bytes were downloaded either
     * way. It goes straight into the SourceBuffer, behind the releases already
     * queued, so no append event fires and the scheduler does not hear of it;
     * what it changes in the buffered time is taken back out of the mock
     * buffer once it is in, so the plan's timing stays as it was.
     *
     * The copy must also end where the next buffered segment begins.
     * Representations that do not share frame boundaries end a higher
     * representation's segment after a lower representation's next one begins,
     * and overwriting that segment's first frame takes it out of the buffer; so
     * does overwriting a first frame the hole closer moved back. While the next
     * segment is buffered that way the copy is held, and it goes in behind that
     * segment's own better copy, from the same representation.
     *
     * Caller: DodgeHandler._collectUpgrade, with a segment re-downloaded after a
     * quality switch (a "demoted" refetch whose bytes would otherwise be discarded
     * as padding). Returns whether it went into the SourceBuffer now.
     *
     * @param {Object} chunk - The whole segment.
     * @returns {Promise<boolean>} Whether it was appended now.
     */
    function appendUpgrade(chunk) {
        // sink: dash.js's SourceBufferSink (wraps the MSE SourceBuffer);
        // bufferedBandwidth: that of the copy now buffered for this index.
        const sink = parent.getBuffer ? parent.getBuffer() : null;
        const bufferedBandwidth = chunk && chunk.representation ? appendedBandwidths.get(chunk.index) : undefined;
        // Drop held copies the playhead has come too close to: they can no
        // longer go in safely.
        heldUpgrades.forEach((held, index) => {
            if (!_isAheadOfDecoder(held)) {
                heldUpgrades.delete(index);
            }
        });
        // Refuse: no sink, a quality-override chunk, never appended before,
        // or not better.
        if (!sink || !sink.append || chunk.homeRepresentationId || bufferedBandwidth === undefined ||
                !(chunk.representation.bandwidth > bufferedBandwidth)) {
            return Promise.resolve(false);
        }
        // Refuse when the decoder may already have read this segment
        // (see _isAheadOfDecoder).
        if (!_isAheadOfDecoder(chunk)) {
            logger.debug('Kept the buffered copy of ' + type + ' segment ' + chunk.index + ': the playhead is at ' +
                playbackController.getTime().toFixed(3));
            return Promise.resolve(false);
        }
        // Hold when the next segment is from another representation or was
        // rewritten: this copy could end past that segment's start and overwrite
        // its first frame. It goes in later, right after that segment's own
        // upgrade (end of this function).
        const nextIndex = chunk.index + 1;
        if (appendedBandwidths.has(nextIndex) &&
                (appendedBandwidths.get(nextIndex) !== chunk.representation.bandwidth || movedBack.has(nextIndex))) {
            const priorHeld = heldUpgrades.get(chunk.index);
            if (!priorHeld || chunk.representation.bandwidth > priorHeld.representation.bandwidth) {
                heldUpgrades.set(chunk.index, chunk);
            }
            logger.debug('Holding the better copy of ' + type + ' segment ' + chunk.index + ' until segment ' + nextIndex +
                ' is from ' + chunk.representation.id);
            return Promise.resolve(false);
        }
        // Accepted: this copy becomes the buffered one for its index.
        heldUpgrades.delete(chunk.index);
        movedBack.delete(chunk.index);
        appendedBandwidths.set(chunk.index, chunk.representation.bandwidth);
        const appended = appendChain
            // Appended straight into the sink (not via appendToBuffer),
            // so no BYTES_APPENDED event: the scheduler does not see it.
            .then(() => {
                upgradeInFlight = {
                    startInSeconds: chunk.start,
                    endInSeconds: chunk.end,
                    bufferedEndInSeconds: _getBufferedEndAtPlayhead()
                };
                return sink.append(chunk);
            })
            .then((result) => {
                upgradeInFlight = null;
                const trace = result && result.trace;
                const addedInSeconds = trace && trace.length >= 2
                    ? trace[trace.length - 1] - trace[trace.length - 2]
                    : 0;
                // Compensate: subtract what the copy added to the real buffered time,
                // so the level (and request timing) is unchanged.
                if (addedInSeconds) {
                    currentMockBuffer -= addedInSeconds;
                    _syncMockBuffer();
                    updateBufferLevel();
                }
                // At warn, as dash.js logs a gap it jumps, so the default log level
                // keeps it; the playhead says how much of the segment the better copy
                // showed.
                logger.warn('Upgraded ' + type + ' segment ' + chunk.index + ' to ' + chunk.representation.id +
                    ' at playhead ' + (playbackController ? playbackController.getTime().toFixed(3) : 'NaN'));
                return true;
            })
            .catch((err) => {
                upgradeInFlight = null;
                logger.warn('Upgrade of ' + type + ' segment ' + chunk.index + ' failed: ' + (err && err.message ? err.message : err));
                return false;
            });
        appendChain = appended;
        // Now that this segment is upgraded, release the previous segment's held copy
        // if it is from the same rung (recursion: a refetch of several segments is
        // applied from the last one back).
        const heldBefore = heldUpgrades.get(chunk.index - 1);
        if (heldBefore && heldBefore.representation.bandwidth === chunk.representation.bandwidth) {
            heldUpgrades.delete(chunk.index - 1);
            appendUpgrade(heldBefore);
        }
        return appended;
    }

    /**
     * Where the buffer that runs on from the playhead ends now, bridging holes up to smallGapLimit as the gap
     * controller would; -Infinity where nothing is buffered there.
     */
    function _getBufferedEndAtPlayhead() {
        if (!parent.getRangeAt || !playbackController) {
            return -Infinity;
        }
        const gaps = settings.get().streaming.gaps;
        const range = parent.getRangeAt(playbackController.getTime(), gaps.jumpGaps ? gaps.smallGapLimit : NaN);
        return range ? range.end : -Infinity;
    }

    /**
     * Where the buffer read as ending at `endInSeconds` ends once the hole a better copy's append leaves is bridged.
     * As the copy's first frame goes in, MSE takes the buffered copy's frames out up to the next keyframe, and the
     * copy's own frames come in one by one, so read while the append is under way, the buffer ends inside the segment
     * it replaces. A defended stream's level, which the scheduler, dash.js's dynamic ABR strategy, and the playhead
     * clock read, would fall by up to a segment for as long as the append takes, which each member's own bytes set.
     * The bridge goes to the end of what is buffered from the segment's end on, or to where the buffer ended when
     * the append began; a buffer that ends short of the segment is left as it is.
     *
     * @param {number} endInSeconds - Where the buffer at the playhead ends, holes up to `tolerance` bridged.
     * @param {number} tolerance - The largest hole bridged (NaN: none).
     * @returns {number}
     */
    function _bridgeUpgrade(endInSeconds, tolerance) {
        const slackInSeconds = isNaN(tolerance) ? 0 : tolerance;
        if (!upgradeInFlight || endInSeconds < upgradeInFlight.startInSeconds - slackInSeconds ||
                endInSeconds >= upgradeInFlight.endInSeconds) {
            return endInSeconds;
        }
        const after = parent.getRangeAt ? parent.getRangeAt(upgradeInFlight.endInSeconds, tolerance) : null;
        return Math.max(endInSeconds, upgradeInFlight.bufferedEndInSeconds, after ? after.end : -Infinity);
    }

    /**
     * Real buffered seconds ahead of `time` for the parent's level and stall level, the hole a better copy's append
     * leaves bridged while it is under way (_bridgeUpgrade).
     *
     * @param {number} time
     * @param {number} tolerance
     * @returns {number}
     */
    function _getRealBufferLengthInSeconds(time, tolerance) {
        const lengthInSeconds = _parentGetRealBufferLength.call(parent, time, tolerance);
        if (!upgradeInFlight) {
            return lengthInSeconds;
        }
        return Math.max(lengthInSeconds, _bridgeUpgrade(time + lengthInSeconds, tolerance) - time);
    }

    /**
     * Whether a better copy of `chunk` can go in without replacing frames the
     * decoder may have read: anywhere short of the segment's end before playback
     * begins, or resumes after a seek of the viewer's, and during playback only
     * while the playhead is UPGRADE_LEAD_IN_SECONDS or more short of the start.
     */
    function _isAheadOfDecoder(chunk) {
        if (!playbackController) {
            return true;
        }
        const playheadInSeconds = playbackController.getTime();
        if (!(playheadInSeconds < chunk.end)) {
            return false;
        }
        const playheadClock = _getPlayheadClock();
        const isUnderWay = !playheadClock || playheadClock.isUnderWay();
        return !isUnderWay || playheadInSeconds <= chunk.start - UPGRADE_LEAD_IN_SECONDS;
    }

    /**
     * The media timescale of a representation's track, from its init segment,
     * once that has been seen.
     * 
     * Cached per representation: parse its init segment once (from Dodge's
     * alt-init cache or dash.js's init cache).
     */
    function _getTrackTiming(representationId) {
        if (!trackTimings.has(representationId)) {
            const init = altInitCache.get(representationId) ||
                (parent.getInitChunkFromCache ? parent.getInitChunkFromCache(representationId) : null);
            const timing = init && init.bytes ? readTrackTiming(init.bytes) : null;
            if (!timing) {
                return null;
            }
            trackTimings.set(representationId, timing);
        }
        return trackTimings.get(representationId);
    }

    /**
     * The chunk to append for a media segment: for a defended video stream
     * whose segment would start after the buffer's end by no more than the gap
     * controller's `smallGapLimit`, a copy with its first frame moved back to
     * that end; otherwise the chunk itself. The buffer level does not change
     * with it: such a hole counts as buffered already.
     * 
     * Returns the chunk to append (rewritten copy or the original). Only for
     * defended video media segments with bytes.
     */
    function _closeHole(chunk) {
        if (type !== 'video' || !dashHandler || !dashHandler.getIsDefended || !dashHandler.getIsDefended() ||
                !chunk || chunk.segmentType !== HTTPRequest.MEDIA_SEGMENT_TYPE || !chunk.bytes ||
                !chunk.representation) {
            return chunk;
        }
        // sourceBuffer: the MSE SourceBuffer itself (needed for timestampOffset);
        // timing: the representation's init data.
        const sink = parent.getBuffer ? parent.getBuffer() : null;
        const sourceBuffer = sink && sink.getBuffer ? sink.getBuffer() : null;
        const timing = _getTrackTiming(chunk.representation.id);
        if (!sourceBuffer || !timing) {
            return chunk;
        }
        // Copy the SourceBuffer's buffered TimeRanges into plain [start, end]
        // pairs for HoleCloser.
        const buffered = sink.getAllBufferRanges();
        const ranges = [];
        for (let i = 0; buffered && i < buffered.length; i++) {
            ranges.push([buffered.start(i), buffered.end(i)]);
        }
        // Try to close a hole first (the segment starts after the buffer's end 
        // by <= smallGapLimit, default 1.5 s in dash.js).
        const closed = closeHoleBefore(chunk.bytes, {
            timescale: timing.timescale,
            defaultSampleDurationInTicks: timing.defaultSampleDurationInTicks,
            presentationOffsetInTicks: timing.presentationOffsetInTicks,
            timestampOffset: sourceBuffer.timestampOffset || 0,
            ranges,
            maxGapInSeconds: settings.get().streaming.gaps.smallGapLimit
        });
        // No hole closed: maybe the opposite case, an overlap.
        if (!closed) {
            return _shiftOverlap(chunk, timing, sourceBuffer.timestampOffset || 0, ranges);
        }
        // At warn, as dash.js logs a gap it jumps.
        logger.warn('Closed a hole of ' + closed.gapInSeconds.toFixed(6) + ' s before ' + type + ' segment ' + chunk.index +
            ' of ' + chunk.representation.id);
        // Mark the index as rewritten; append a shallow copy of the chunk with
        // the rewritten bytes (the original stays intact).
        movedBack.add(chunk.index);
        const copy = Object.assign(Object.create(Object.getPrototypeOf(chunk)), chunk);
        copy.bytes = closed.bytes.buffer;
        return copy;
    }

    /**
     * A defended video segment from another representation than the
     * segment before it, which would begin inside the buffered range, up to
     * OVERLAP_SHIFT_MAX_IN_SECONDS before its end, with the playhead at most
     * OVERLAP_LEAD_IN_SECONDS short of it and playback under way: appended
     * moved later by the overlap, to begin at the buffer's end.
     *
     * @param {Object} chunk - The media segment about to be appended.
     * @param {Object} timing - Its track's timing (`readTrackTiming`).
     * @param {number} timestampOffset - The SourceBuffer's timestampOffset.
     * @param {Array<Array<number>>} ranges - The buffered ranges.
     * @returns {Object} The chunk to append.
     */
    function _shiftOverlap(chunk, timing, timestampOffset, ranges) {
        const previousBandwidth = appendedBandwidths.get(chunk.index - 1);
        const playheadClock = _getPlayheadClock();
        if (previousBandwidth === undefined || previousBandwidth === chunk.representation.bandwidth ||
                !playbackController || !playheadClock || !playheadClock.isUnderWay()) {
            return chunk;
        }
        const shifted = shiftToBufferEnd(chunk.bytes, {
            timescale: timing.timescale,
            defaultSampleDurationInTicks: timing.defaultSampleDurationInTicks,
            presentationOffsetInTicks: timing.presentationOffsetInTicks,
            timestampOffset,
            ranges,
            maxShiftInSeconds: OVERLAP_SHIFT_MAX_IN_SECONDS
        });
        if (!shifted || playbackController.getTime() < shifted.startInSeconds - OVERLAP_LEAD_IN_SECONDS) {
            return chunk;
        }
        logger.warn('Moved ' + type + ' segment ' + chunk.index + ' of ' + chunk.representation.id + ' later by ' +
            shifted.shiftInSeconds.toFixed(6) + ' s, to begin at the buffer\'s end');
        movedBack.add(chunk.index);
        const copy = Object.assign(Object.create(Object.getPrototypeOf(chunk)), chunk);
        copy.bytes = shifted.bytes.buffer;
        return copy;
    }

    /**
     * Record which representation the SourceBuffer is initialized for.
     *
     * @param {string} representationId - Representation to record.
     */
    function _setLastInitializedRepresentation(representationId) {
        const dodgeHandler = context._dodgeHandler;
        if (dodgeHandler && dodgeHandler.setLastInitializedRepresentation) {
            dodgeHandler.setLastInitializedRepresentation(type, representationId);
        }
    }

    function _syncMockBuffer() {
        _parentSetMockBuffer.call(parent, currentMockBuffer + _getReleaseCreditInSeconds());
    }

    // The shared playhead clock (utils/PlayheadClock.js), for defended
    // streams only; null otherwise.
    function _getPlayheadClock() {
        const dodgeHandler = context._dodgeHandler;
        if (!dashHandler || !dashHandler.getIsDefended || !dashHandler.getIsDefended()) {
            return null;
        }
        return dodgeHandler && dodgeHandler.getPlayheadClock ? dodgeHandler.getPlayheadClock() : null;
    }

    /**
     * The playhead a player without holes would have, or the real one,
     * `playheadInSeconds`, before playback has started and for a stream
     * that is not defended.
     */
    function _getSimulatedTime(playheadInSeconds) {
        const playheadClock = _getPlayheadClock();
        const simulatedInSeconds = playheadClock ? playheadClock.getTime(Date.now() / 1000) : NaN;
        return isNaN(simulatedInSeconds) ? playheadInSeconds : simulatedInSeconds;
    }

    /**
     * Tell the playhead clock where a player without holes would stop for want
     * of this stream's media. Outside the trailing phase that is the nominal end:
     * the buffered end, a hole the gap controller jumps counted as buffered as
     * the parent counts it, plus the duration variance, which is what makes
     * a title with a short segment before a hole stop where the others do.
     * In the trailing phase it is the end of the real media, where the
     * real playhead stands while the credit drains.
     * 
     * Called from updateBufferLevel: tells the clock where this media type's
     * buffered (real + mock) media ends, so the clock stops there instead of
     * running past media that is not buffered.
     */
    function _reportBufferedEnd(playheadInSeconds) {
        const playheadClock = _getPlayheadClock();
        if (!playheadClock || !parent.getRangeAt) {
            return;
        }
        const gaps = settings.get().streaming.gaps;
        // The buffered range containing the playhead, bridging holes up to
        // smallGapLimit (as the gap controller would).
        const toleranceInSeconds = gaps.jumpGaps ? gaps.smallGapLimit : NaN;
        const range = parent.getRangeAt(playheadInSeconds, toleranceInSeconds);
        const realEndInSeconds = _bridgeUpgrade(playheadInSeconds +
            Math.max(range ? range.end - playheadInSeconds : 0, 0), toleranceInSeconds) + _getReleaseCreditInSeconds();
        // Until the first release after a seek to where nothing was buffered, the variance banked describes media
        // the seek cleared, and a player without holes stands at the target.
        const varianceInSeconds = isVarianceStale ? 0 : currentMockBuffer;
        playheadClock.setEnd(type,
            dashHandler.getIsTrailing() ? realEndInSeconds : realEndInSeconds + varianceInSeconds);
    }

    /**
     * How far ahead of the real playhead the playhead this stream's level is
     * measured against runs. The parent subtracts it from the level.
     * 
     * Read by BufferController.updateBufferLevel: level = real buffered ahead
     * + mock buffer - lag (lag = clock - real).
     * @returns {number}
     */
    function _getPlayheadLag() {
        if (!playbackController) {
            return 0;
        }
        const playheadInSeconds = playbackController.getTime();
        return _getSimulatedTime(playheadInSeconds) - playheadInSeconds;
    }

    /**
     * Update the buffer level. During the trailing phase, drain mockBuffer by
     * the time the playhead stood still since the phase began (the playhead
     * clock's standstill time, or the wall clock less what the playhead advanced
     * without one), so the reported level falls naturally to zero. For a defended
     * stream, that is the playhead a player without holes would have, which stands
     * still at the end of the real media as the real one does but
     * not while the decoder restarts after a gap seek.
     *
     * Outside the trailing phase, mockBuffer is not drained here; it only
     * changes via onBufferCycleLoaded and onPaddingLoaded.
     */
    function updateBufferLevel() {
        if (playbackController && dashHandler) {
            const playheadInSeconds = playbackController.getTime();
            // The clock runs up to now against the ends it already knows, then
            // learns this stream's. The trailing drain below measures standstill
            // (time played that the clock did not advance) instead of
            // getTimeSinceStreamEnd(), for the reasons in the comment above.
            const clockTimeInSeconds = _getSimulatedTime(playheadInSeconds);
            _reportBufferedEnd(playheadInSeconds);
            const isTrailing = dashHandler.getIsTrailing();
            if (isTrailing) {
                completionDeferred = true;
            }
            // getIsTrailing() goes false when the last trailing cycle is requested, and the credit drains on to
            // the plan's end: the audio scheduler's target is the video level last reported, and audio's own last
            // trailing cycles can come after video's. Only a seek out of the phase, with cycles left to request,
            // ends it.
            if (isTrailing || (trailClock && !_hasLeftTrailingPhase())) {
                const nowInSeconds = Date.now() / 1000;
                const playheadClock = _getPlayheadClock();
                if (!trailClock) {
                    trailClock = {
                        startStandstillInSeconds: playheadClock ? playheadClock.getStandstillTime(nowInSeconds) : NaN,
                        startWallClockInSeconds: nowInSeconds,
                        startClockTimeInSeconds: clockTimeInSeconds,
                        drainedInSeconds: 0,
                        standstillCountedInSeconds: 0,
                        seekCount: playheadClock ? playheadClock.getSeekCount() : 0
                    };
                }
                // A seek of the viewer's gives back what has drained. Standing at the end of its content, this
                // member drained the credit as far as a longer member's playhead played on past that point; the
                // seek takes both playheads to its target, which gives the longer member that much more media
                // ahead, so this member's level gets it back too. Kept drained, the level stayed lower by the
                // time this member had stood at the end, and its trailing requests went out that much sooner.
                if (playheadClock && playheadClock.getSeekCount() !== trailClock.seekCount) {
                    trailClock.seekCount = playheadClock.getSeekCount();
                    currentMockBuffer += trailClock.drainedInSeconds;
                    trailClock.drainedInSeconds = 0;
                    trailClock.standstillCountedInSeconds =
                        playheadClock.getStandstillTimeAtLastSeek() - trailClock.startStandstillInSeconds;
                }
                // How far a longer member's playhead has moved on meanwhile: the time the clock stood still,
                // which stands while the viewer pauses, follows the playback rate, and leaves out a seek of the
                // viewer's and the wait at its target. Without a clock, the wall clock less what the playhead
                // advanced, a backward jump counting as no advance: the phase is only left through a reset.
                const standstillInSeconds = playheadClock ?
                    playheadClock.getStandstillTime(nowInSeconds) - trailClock.startStandstillInSeconds :
                    Math.max(0, (nowInSeconds - trailClock.startWallClockInSeconds) -
                        Math.max(0, clockTimeInSeconds - trailClock.startClockTimeInSeconds));
                // The drain runs while the playhead stands at the end of the real media, and takes the mock buffer
                // to zero and no further: there, a longer member's playhead would stand at the end of its buffer
                // too, and the next credit counts whole. Before the playhead gets there, the mock buffer may be
                // negative, from media that runs longer than the MPD says (PACE-6), which the level counts as a
                // longer member's real media does.
                const standstillSinceInSeconds =
                    Math.max(0, standstillInSeconds - trailClock.standstillCountedInSeconds);
                const diffInTime = Math.min(standstillSinceInSeconds, Math.max(0, currentMockBuffer));

                currentMockBuffer -= diffInTime;
                trailClock.drainedInSeconds += diffInTime;
                trailClock.standstillCountedInSeconds += standstillSinceInSeconds;

                // Sync the decremented mockBuffer to parent before it
                // computes buffer level.
                _syncMockBuffer();
            } else {
                if (trailClock) {
                    logger.debug('Trailing reset on buffer level update, ' + trailClock.drainedInSeconds +
                        ' s had drained');
                    currentMockBuffer = 0;
                    trailClock = null;
                    creditedTrailingIndices.clear();
                    _syncMockBuffer();
                }
                // A release credit gives way as its append adds to the buffered end, so it is synced on every
                // report while one is outstanding, not only when the mock buffer changes.
                if (releaseCredits.size > 0) {
                    _syncMockBuffer();
                }
            }
        }

        // Delegate to parent: it will compute buffer level.
        _parentUpdateBufferLevel.call(parent);
    }

    setup();

    return {
        _getLevelForBufferState,
        _getMockBufferForStalls,
        _getPlayheadStallThreshold,
        _getPlayheadLag,
        _getRealBufferLengthInSeconds,
        _onInitFragmentLoaded,
        appendUpgrade,
        _onMediaFragmentLoaded,
        getIsBufferingCompleted,
        hasBufferAtTime,
        isTrailingPhaseOpen,
        reset,
        onBufferCycleLoaded,
        onPaddingLoaded,
        prepareForPlaybackSeek,
        updateBufferLevel,
    };
}

export default DodgeBufferControllerOverride;
