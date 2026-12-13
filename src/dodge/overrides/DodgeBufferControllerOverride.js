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
import { getSeekResumeIndex } from '../utils/SeekResume.js';
import { HTTPRequest } from '../../streaming/vo/metrics/HTTPRequest.js';

// How far short of a segment's start the playhead must be, once playback is
// under way, for a better copy of it to go in. Some browsers (e.g., Chrome)
// decode ahead of the playhead, and replacing frames they have already read
// pause the picture until a keyframe it can use arrives.
const UPGRADE_LEAD_IN_SECONDS = 0.5;

// How far ahead of the playhead an overlap a quality overwrite brings is moved
// away, at least. Some browsers' (e.g., Chrome's) video streams read ahead of the
// playhead, and while playback stalls they read the whole buffer, which then holds
// up to the stall threshold, so the lead is at least that (_getOverlapLeadInSeconds);
// further ahead, MSE takes out the overlapped frames before the stream has read
// them, and nothing is lost but those frames.
const OVERLAP_LEAD_IN_SECONDS = 2;

// The widest overlap moved away. Representations whose segments start at different
// frames overlap by a few frames on a quality override; a wider overlap is not one,
// and moving a segment that far would put its picture behind the sound.
const OVERLAP_SHIFT_MAX_IN_SECONDS = 0.25;

// How finely a defended stream's level is reported: a level is the plan's nominal durations ahead of the playhead
// clock, which each member reaches through sums over its own media's positions, whose floating-point error differs.
const LEVELS_PER_SECOND = 1e6;

// A defended stream's playhead stalls with this much real media left.
const PLAYHEAD_STALL_THRESHOLD_IN_SECONDS = 1;

// How often a stream whose end waits for the end of the plan looks at the playhead clock: a pause or a change of the
// playback rate between two looks moves when the clock gets there.
const PLAN_END_CHECK_IN_SECONDS = 0.25;

// How far past the end of its media, or its declared duration where that lies later, a defended source holds the
// media source's duration until the end of the plan. WebKit takes media whose buffered range ends exactly at the
// duration to play on to it (MediaSourcePrivate::hasFutureTime), so any distance would do; a quarter of a second
// keeps clear of frame times' rounding.
const DURATION_PAST_MEDIA_IN_SECONDS = 0.25;

// How far past the largest end of the media the element is put at the end of the plan, past every media
// type's media: Firefox, put at the very end of an audio that ends after the video, plays it out through its audio
// output before it ends, 0.25 s later than a millisecond past it.
const END_SEEK_PAST_MEDIA_IN_SECONDS = 0.001;

// A real playhead this close to the end of the media is there (the element's times carry rounding).
const MEDIA_END_TOLERANCE_IN_SECONDS = 0.001;

// An element this close to the end of the media it plays stands there: it is put at the next period's start.
const PERIOD_HOLE_EDGE_IN_SECONDS = 0.05;
// The DOMException code of a QuotaExceededError, as BufferController reads it off a failed append.
const QUOTA_EXCEEDED_ERROR_CODE = 22;
// How long an append the SourceBuffer still has no room for waits, after the media behind the playhead was cleared
// for it, before it is tried again: the playhead has moved on and more is behind it.
const QUOTA_RETRY_IN_MS = 1000;
// What is kept behind the playhead when the SourceBuffer has no room, at least: the least dash.js keeps after a
// QuotaExceededError (BufferController._handleQuotaExceededError's bufferToKeep). The segment at the playhead is kept
// too (_getQuotaClearEndInSeconds).
const QUOTA_KEEP_BEHIND_IN_SECONDS = 1;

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
 * The playhead a defended stream's level is measured against is the one a
 * player without holes would have (utils/PlayheadClock.js), not the real one: a
 * seek across a hole holds the real playhead while the decoder restarts, which can
 * leak information when videos are defended. updateBufferLevel tells that clock
 * where the buffer ends, the mock buffer included, and _getPlayheadLag hands the
 * parent how far ahead of the real playhead it runs.
 *
 * In the trailing phase, the mock buffer's credit stands for the media a longer
 * member of the set plays past this member's content, and the clock plays through
 * it as that member's playhead plays through its media: it pauses with the viewer,
 * follows the playback rate, and waits where the credit runs out or where another
 * media type's media does. So the reported level falls as a longer member's does
 * once real content is exhausted, and the padding cycles go out one fake segment
 * per segment duration, without waiting for the player to reach the declared stream
 * end (actual media routinely falls a fraction short of the nominal duration, and
 * no end comes). The mock buffer itself only grows in the phase.
 *
 * The stream's end waits for the clock to get to the end of the plan (holdsStreamEnd):
 * a shorter member's last trailing padding goes out a buffer target before then, and
 * a longer member's media can end short of the plan's last segment. Once the media
 * source has ended there, the element is put at the end of its media.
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
    const _parentPrepareForReplacementTrackSwitch = parent.prepareForReplacementTrackSwitch;
    const _parentPrepareForForceReplacementQualitySwitch = parent.prepareForForceReplacementQualitySwitch;
    const _parentSetSeekTarget = parent.setSeekTarget;
    const _parentHasBufferAtTime = parent.hasBufferAtTime;
    const _parentGetAllRangesWithSafetyFactor = parent.getAllRangesWithSafetyFactor;
    const _parentGetRealBufferLength = parent._getRealBufferLengthInSeconds;
    const _parentGetReportedLevelInSeconds = parent._getReportedLevelInSeconds;
    const _parentHandleAppendedError = parent._handleAppendedError;

    const dashHandler = config.dashHandler;
    const capabilities = config.capabilities;
    const playbackController = config.playbackController;
    const representationController = config.representationController;
    const streamInfo = config.streamInfo;
    const type = config.type;

    const debug = getDodgeDebug(context);
    const settings = config.settings;

    let logger,
        currentMockBuffer,
        // the part of the mock buffer the trailing indices credited in this trailing phase brought; the rest is the
        // variance the content's segments banked.
        trailingCreditInSeconds,
        // the trailing phase has begun and its credit is in the mock buffer; it goes when the stream leaves the
        // phase through a seek back into content.
        isInTrailingPhase,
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
        // counts the clears of the buffer (a seek to where nothing is buffered, a switch that replaces it): an append
        // chained before one is not made after it.
        appendGeneration,
        // set while the handler is trailing; keeps the parent's completion hidden after the last trailing request goes
        // out, until its response arrives, and through a seek out of the phase.
        completionDeferred,
        // the representation of the last home init segment appended, whose plan's trailing padding a deferral
        // waits for.
        homeInitRepresentationId,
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
        // the append generation each release was handed to the append chain in, by the request that fetched it.
        releaseGenerations,
        // a seek to where nothing was buffered cleared the media the variance was banked for; the next release
        // sets it from where its own media ends.
        isVarianceStale,
        // the mock buffer when the seek cleared the media, the variance banked for it: until the next release, what
        // the mock buffer holds past it is trailing credit the plan has brought since.
        staleMockBufferInSeconds,
        // the media was cleared for a seek of the viewer's, not a switch that replaces the buffer.
        isClearedForSeek,
        // a switch has replaced the buffer and dash.js has not yet given the seek target for the media it asks for.
        isReplacementTargetPending,
        // a switch has replaced the buffer and the real playhead has not yet reached media appended since: the media
        // the plan sends counts from the nominal start of the segment it resumed for, not from the media the switch
        // clears or left behind the real playhead.
        isAwaitingResumedMedia,
        // the clear of a switch that replaces the buffer is under way: the media at the element is media it removes.
        isReplacementClearPending,
        // where the media the plan sends counts from while the stream holds none before the playhead: the nominal
        // start of the segment or trailing index the plan resumed for (_reportBufferedEnd).
        nominalBaseInSeconds,
        // no release of this stream's has gone in yet. The first sets the variance from where its media ends too:
        // nothing of the stream's own lies before it. A period's streams are created afresh where it starts and at
        // a seek of the viewer's into it, so what is buffered before their first segment, if anything, is another
        // period's media, or none where a member's earlier period is shorter than its set's, and the growth of the
        // buffered time across that segment's append differs between members whose segment ends at the same place.
        isBeforeFirstRelease,
        // where this stream last told the playhead clock its media and the mock buffer end; NaN until it has.
        reportedEndInSeconds,
        // chunks of this stream the SourceBuffer had no room for, until they are appended again.
        quotaRejected,
        // chunks the append chain has handed to the SourceBuffer, each with the number of its appends not yet settled:
        // only these are appended again.
        handedOver,
        // the timer that looks again whether the playhead clock has got to the end of the plan (holdsStreamEnd).
        planEndTimer,
        // the timer that puts the element at the start of this stream's period once the media before it has played
        // (playFromPeriodStart), and where the element stood when it was set.
        periodStartTimer,
        periodStartWaitedAt,
        // the highest the playhead clock has stood at a seek of the viewer's since this stream's buffer was last
        // cleared whole (hasBufferAtTime).
        highestSeekFromInSeconds;

    function setup() {
        logger = debug.getLogger({ __dashjs_factory_name: 'DodgeBufferControllerOverride' });
        currentMockBuffer = 0;
        trailingCreditInSeconds = 0;
        isInTrailingPhase = false;
        altInitCache = new Map();
        trackTimings = new Map();
        appendedBandwidths = new Map();
        movedBack = new Set();
        heldUpgrades = new Map();
        upgradeInFlight = null;
        appendChain = Promise.resolve();
        appendGeneration = 0;
        completionDeferred = false;
        homeInitRepresentationId = null;
        completionReleased = false;
        completionHeld = false;
        creditedTrailingIndices = new Set();
        releaseCredits = new Map();
        releaseGenerations = new WeakMap();
        isVarianceStale = false;
        staleMockBufferInSeconds = 0;
        isClearedForSeek = false;
        isReplacementTargetPending = false;
        isAwaitingResumedMedia = false;
        isReplacementClearPending = false;
        nominalBaseInSeconds = NaN;
        isBeforeFirstRelease = true;
        reportedEndInSeconds = NaN;
        planEndTimer = null;
        periodStartTimer = null;
        periodStartWaitedAt = NaN;
        highestSeekFromInSeconds = NaN;
        quotaRejected = new Set();
        handedOver = new Map();
    }

    function reset(errored, keepBuffers) {
        currentMockBuffer = 0;
        trailingCreditInSeconds = 0;
        isInTrailingPhase = false;
        altInitCache.clear();
        trackTimings.clear();
        appendedBandwidths.clear();
        movedBack.clear();
        heldUpgrades.clear();
        upgradeInFlight = null;
        appendChain = Promise.resolve();
        appendGeneration += 1;
        completionDeferred = false;
        homeInitRepresentationId = null;
        completionReleased = false;
        completionHeld = false;
        creditedTrailingIndices.clear();
        releaseCredits.clear();
        isVarianceStale = false;
        staleMockBufferInSeconds = 0;
        isClearedForSeek = false;
        isReplacementTargetPending = false;
        isAwaitingResumedMedia = false;
        isReplacementClearPending = false;
        nominalBaseInSeconds = NaN;
        isBeforeFirstRelease = true;
        reportedEndInSeconds = NaN;
        quotaRejected.clear();
        handedOver.clear();
        clearTimeout(planEndTimer);
        planEndTimer = null;
        clearTimeout(periodStartTimer);
        periodStartTimer = null;
        periodStartWaitedAt = NaN;
        highestSeekFromInSeconds = NaN;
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
        isReplacementTargetPending = false;
        isAwaitingResumedMedia = false;
        isReplacementClearPending = false;
        _forgetClearedMedia(true);
        return _parentPrepareForPlaybackSeek.call(parent);
    }

    /**
     * A switch that replaces the buffer (a switch of the audio track, or a
     * quality switch the application forces to replace what is buffered)
     * clears it as a seek to where nothing is buffered does, and dash.js
     * asks for media at the playhead (prepareForPlaybackSeek).
     * @param {Object} newRepresentation
     * @param {Object} oldRepresentation
     * @returns {Promise}
     */
    function prepareForReplacementTrackSwitch(newRepresentation, oldRepresentation) {
        isReplacementTargetPending = true;
        _forgetClearedMedia(false);
        return _awaitResumedMedia(_parentPrepareForReplacementTrackSwitch.call(parent, newRepresentation,
            oldRepresentation));
    }

    /**
     * See prepareForReplacementTrackSwitch.
     * @param {Object} newRepresentation
     * @param {Object} oldRepresentation
     * @returns {Promise}
     */
    function prepareForForceReplacementQualitySwitch(newRepresentation, oldRepresentation) {
        isReplacementTargetPending = true;
        _forgetClearedMedia(false);
        return _awaitResumedMedia(_parentPrepareForForceReplacementQualitySwitch.call(parent, newRepresentation,
            oldRepresentation));
    }

    // From a switch that replaces the buffer, a moment every member shares, the media the plan sends counts from the
    // segment it resumed for, until the real playhead is in media appended since. Until the parent's clear is done, a
    // moment each member's own removal sets, the media at the element is media the clear removes.
    function _awaitResumedMedia(cleared) {
        isAwaitingResumedMedia = true;
        isReplacementClearPending = true;
        const generation = appendGeneration;
        return Promise.resolve(cleared).then((result) => {
            if (generation === appendGeneration) {
                isReplacementClearPending = false;
            }
            return result;
        });
    }

    // Whether the real playhead is in media appended since a switch replaced the buffer: the clear takes out all of
    // it, so once the clear is done, any media at the element is.
    function _isInResumedMedia(range) {
        return !!range && !isReplacementClearPending;
    }

    /**
     * After a switch that replaces the buffer, dash.js gives the real playhead as where the media it asks for begins
     * (StreamProcessor._bufferClearedForReplacement), and once that media is appended moves the element to it where
     * it begins within a segment of that target (_adjustSeekTarget). The plan resumes at the playhead clock, which
     * the member's own holes and stalls can have put more than a segment ahead of the real playhead: the element
     * stood where nothing is buffered for good. The target is the clock where the clock is ahead, so the element
     * is moved to the resumed media, as it is within a segment.
     * @param {number} value
     */
    function setSeekTarget(value) {
        if (isReplacementTargetPending && !isNaN(value)) {
            isReplacementTargetPending = false;
            const playheadClock = _getPlayheadClock();
            const clockTimeInSeconds = playheadClock ? playheadClock.getTime(Date.now() / 1000) : NaN;
            if (clockTimeInSeconds > value) {
                logger.debug('The seek target after a switch that replaced the buffer is the playhead clock, ' +
                    clockTimeInSeconds + ', ahead of the playhead, ' + value);
                value = clockTimeInSeconds;
            }
        }
        _parentSetSeekTarget.call(parent, value);
    }

    // The buffer is cleared around the playhead: the variance banked describes the media cleared, a release being
    // appended adds nothing, and the plan resumes in the content. What was chained to be appended belongs to the
    // media cleared: appended after the clear, it would land where the new media does not continue it and set the
    // variance afresh from its own duration. And SourceBufferSink.abort() drops the appends queued behind the one
    // in progress without settling them, so what is appended next does not wait for what was chained before.
    function _forgetClearedMedia(isForSeek) {
        appendGeneration += 1;
        isClearedForSeek = isForSeek;
        nominalBaseInSeconds = NaN;
        appendChain = Promise.resolve();
        quotaRejected.clear();
        isVarianceStale = true;
        releaseCredits.clear();
        if (isInTrailingPhase || completionReleased) {
            _leaveTrailingPhase();
            completionReleased = false;
        }
        staleMockBufferInSeconds = currentMockBuffer;
        _syncMockBuffer();
    }

    // The mock buffer the level's nominal end counts: all of it but, until the first release after a seek to where
    // nothing was buffered, the variance banked for the media the seek cleared. Trailing credit the plan brings in
    // the meantime counts: a seek into the trailing padding of an earlier period shorter than its set's, declared at
    // the set's length, resumes the plan in that padding, and no release of content comes before the period's end.
    function _getCountedMockBufferInSeconds() {
        return isVarianceStale ? currentMockBuffer - staleMockBufferInSeconds : currentMockBuffer;
    }

    // The stream leaves the trailing phase: the credit for padding past the content's end goes, with the trailing
    // indices it was given for, so that the plan's padding credits them anew when it reaches them again. The variance
    // the content's segments banked stays: a switch that resumes in the content leaves the phase with the buffer
    // kept, and with the variance gone the level, and where the plan ends, were off by it against a set-mate that
    // never trailed there. After a seek that clears the buffer the next release sets the variance afresh, and until
    // then the variance of the media the seek took out stays counted for nothing (staleMockBufferInSeconds).
    function _leaveTrailingPhase() {
        currentMockBuffer -= trailingCreditInSeconds;
        trailingCreditInSeconds = 0;
        isInTrailingPhase = false;
        creditedTrailingIndices.clear();
        _syncMockBuffer();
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
     * Whether this stream's end waits for the end of the plan.
     *
     * Stream ends the media source once every stream reports its buffering
     * completed, and the element's `ended` follows once the playhead gets to the
     * end of what is buffered. Left alone, that moment shows where the member's
     * content ends: a shorter member has its last trailing padding in early, and
     * a longer member's media can end short of the plan's last segment. So the
     * end waits until the playhead clock gets to the end of the plan (where this
     * stream's media and mock buffer end), or stops for want of another media
     * type's media: every member's clock is there at the same moment. Only
     * the last period's end waits.
     *
     * Stream decides only at a BUFFERING_COMPLETED, so while the end waits a
     * timer looks at the clock again and fires the completion once it is there.
     * If the clock gets to the end between two looks (a change of the playback
     * rate), the answer stays yes until the timer's look: answered no before,
     * StreamController's own look, every 200 ms, could end playback before
     * the element is put at the end of the plan (playToTheEnd).
     *
     * Asked by DodgeStreamProcessorOverride.isBufferingCompleted and
     * DodgeHandler.holdsPlaybackEnd.
     *
     * @returns {boolean}
     */
    function holdsStreamEnd() {
        const secondsToEnd = _getSecondsToPlanEnd();
        if (!(secondsToEnd > 0)) {
            return secondsToEnd === 0 && planEndTimer !== null;
        }
        _watchPlanEnd(secondsToEnd);
        return true;
    }

    // Wall-clock seconds until the playhead clock gets to the end of the plan, for a defended stream in the last
    // period whose buffering has completed; Infinity while that is not known yet, before playback starts or while an
    // earlier period plays (the stream tells the clock where its media ends only once its period plays); NaN for any
    // other stream. Ended before the end of the plan is known, the media source would end before the element is put
    // at the end of the plan.
    function _getSecondsToPlanEnd() {
        const playheadClock = _getPlayheadClock();
        if (!playheadClock || !getIsBufferingCompleted() || (streamInfo && streamInfo.isLast === false)) {
            return NaN;
        }
        const nowInSeconds = Date.now() / 1000;
        if (isNaN(reportedEndInSeconds) || isNaN(playheadClock.getTime(nowInSeconds))) {
            return Infinity;
        }
        return playheadClock.getSecondsToStop(reportedEndInSeconds, nowInSeconds);
    }

    function _watchPlanEnd(secondsToEnd) {
        if (planEndTimer !== null) {
            return;
        }
        planEndTimer = setTimeout(_onPlanEndTimer, Math.min(secondsToEnd, PLAN_END_CHECK_IN_SECONDS) * 1000);
    }

    // The completion is fired again where the clock has got to the end of the plan, and nothing is fired where it
    // has gone (a seek to where nothing is buffered): the stream's end waits again once buffering completes again.
    function _onPlanEndTimer() {
        planEndTimer = null;
        const secondsToEnd = _getSecondsToPlanEnd();
        if (secondsToEnd > 0) {
            _watchPlanEnd(secondsToEnd);
        } else if (secondsToEnd === 0) {
            logger.debug('The playhead clock got to the end of the plan, ending the stream');
            _parentSetIsBufferingCompleted.call(parent, true);
        }
    }

    /**
     * Put the element at the end of its media once the playhead clock has gotten
     * to the end of the plan.
     *
     * Left alone, the element ends where its real playhead gets to the end of the
     * media, which runs behind the clock by what the member's own seeks across
     * holes and stalls cost it: each member would end after the end of the plan by
     * its own amount. The internal seek, which dash.js does not take for a seek of
     * the viewer's, has the element fire `ended`, and dash.js's PLAYBACK_ENDED
     * follows, at the same moment in every member.
     *
     * DodgeHandler calls this at STREAM_BUFFERING_COMPLETED for each media type's
     * stream, before StreamController ends the media source in the same task; the
     * first call moves the element, and DodgeHandler is told first, so dash.js's
     * own end of playback and the gap controller leave the element alone.
     * - The seek comes before the end of the media source: WebKitGTK takes a seek
     *   after it for a new start, and fired no `ended` or played the media again.
     * - The target is a millisecond past the largest end of what the SourceBuffers
     *   hold, so past every media type's media. The duration is held past the media
     *   until then (_keepDurationPastMedia), and the end of the media source brings
     *   it back.
     * - A media source that has ended already (a seek of the viewer's back within
     *   what is buffered leaves it so) has the element put at its duration.
     */
    function playToTheEnd() {
        const mediaSource = parent.getMediaSource();
        if (!mediaSource || !playbackController || _getSecondsToPlanEnd() !== 0) {
            return;
        }
        let endInSeconds = NaN;
        let isEndedHere = false;
        if (mediaSource.readyState === 'ended') {
            endInSeconds = mediaSource.duration;
        } else if (_isEndOfStreamDue(mediaSource)) {
            endInSeconds = _getLargestBufferedEnd(mediaSource) + END_SEEK_PAST_MEDIA_IN_SECONDS;
        } else if (_holdsNoMediaToEnd(mediaSource)) {
            const mediaEndInSeconds = _getLargestBufferedEnd(mediaSource);
            endInSeconds = isNaN(mediaEndInSeconds) ? mediaSource.duration :
                mediaEndInSeconds + END_SEEK_PAST_MEDIA_IN_SECONDS;
            isEndedHere = true;
        }
        if (isNaN(endInSeconds)) {
            return;
        }
        context._dodgeHandler.markPlaybackAtPlanEnd();
        const timeInSeconds = playbackController.getTime();
        if (isEndedHere && timeInSeconds === endInSeconds) {
            endInSeconds -= END_SEEK_PAST_MEDIA_IN_SECONDS;
        }
        if (timeInSeconds !== endInSeconds) {
            logger.info('The playhead clock got to the end of the plan, the element put at the end of its media from ' +
                timeInSeconds);
            playbackController.seek(endInSeconds, false, true);
        }
        if (isEndedHere) {
            mediaSource.endOfStream();
        }
    }

    // Whether StreamController's end of the media source will end it (MediaSourceController.signalEndOfStream): open,
    // and every SourceBuffer idle and holding media.
    function _isEndOfStreamDue(mediaSource) {
        if (mediaSource.readyState !== 'open') {
            return false;
        }
        const buffers = mediaSource.sourceBuffers || [];
        for (let i = 0; i < buffers.length; i++) {
            if (buffers[i].updating || buffers[i].buffered.length === 0) {
                return false;
            }
        }
        return true;
    }

    // Whether a SourceBuffer of an open media source holds nothing, none updating: after a seek of the viewer's past
    // the end of the member's own content, the plan resumes in its trailing padding, which appends nothing.
    // StreamController ends no such media source, so playToTheEnd ends it itself, at the end of the plan. The element
    // is moved first, by an internal seek: ending the media source moves the element, which dash.js takes for a seek
    // of the viewer's unless an internal seek is under way. The seek goes a millisecond short of its target where
    // the element stands there already, since dash.js seeks nowhere for the element's own position.
    function _holdsNoMediaToEnd(mediaSource) {
        if (mediaSource.readyState !== 'open') {
            return false;
        }
        const buffers = mediaSource.sourceBuffers || [];
        let isEmpty = false;
        for (let i = 0; i < buffers.length; i++) {
            if (buffers[i].updating) {
                return false;
            }
            isEmpty = isEmpty || buffers[i].buffered.length === 0;
        }
        return isEmpty;
    }

    // MediaSource.endOfStream() sets the duration to the largest end of what the SourceBuffers hold; NaN where none
    // holds anything.
    function _getLargestBufferedEnd(mediaSource) {
        let endInSeconds = NaN;
        const buffers = mediaSource.sourceBuffers;
        for (let i = 0; i < buffers.length; i++) {
            const ranges = buffers[i].buffered;
            if (ranges.length === 0) {
                continue;
            }
            const end = ranges.end(ranges.length - 1);
            endInSeconds = isNaN(endInSeconds) ? end : Math.max(endInSeconds, end);
        }
        return endInSeconds;
    }

    /**
     * Stalls are decided from real media. Outside the trailing phase, the mock
     * buffer holds the duration variance alone, which no media backs: counted, it
     * holds a stall off while the playhead runs on past the video with the sound, the
     * picture standing still. In the trailing phase, it stands for the padding past
     * the end of the content, where the real playhead waits at the end while the
     * playhead clock plays through it: what is left ahead of the clock counts.
     * @param {number} mockBufferInSeconds
     * @return {number}
     */
    function _getMockBufferForStalls(mockBufferInSeconds) {
        return isTrailingPhaseOpen() ? Math.max(0, mockBufferInSeconds - _getPlayheadLag()) : 0;
    }

    /**
     * A defended stream's playhead stalls before the picture runs out: at an open-GOP
     * segment's end, Chrome's decoder could stop for good after an underflow (PLAY-3).
     * Not where the media ahead ends at a gap wider than smallGapLimit that more media
     * follows: dash.js's gap controller jumps that only from within gaps.threshold of it,
     * and its seek restarts the decoder anyway.
     * @param {number} stallThreshold
     * @return {number}
     */
    function _getPlayheadStallThreshold(stallThreshold) {
        const isDefended = dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended();
        if (!isDefended || _isBeforeWideGap()) {
            return stallThreshold;
        }
        return Math.max(stallThreshold, PLAYHEAD_STALL_THRESHOLD_IN_SECONDS);
    }

    // Whether the media at the real playhead, its holes up to smallGapLimit bridged as the stall level bridges them,
    // ends at a gap dash.js's gap controller jumps (jumpLargeGaps), with more media after it.
    function _isBeforeWideGap() {
        const gaps = settings.get().streaming.gaps;
        if (!gaps.jumpGaps || !gaps.jumpLargeGaps || !playbackController) {
            return false;
        }
        const timeInSeconds = playbackController.getTime();
        const ranges = _bufferedRanges();
        let i = ranges.findIndex(([start, end]) => timeInSeconds >= start && timeInSeconds < end);
        if (i < 0) {
            return false;
        }
        while (i + 1 < ranges.length && ranges[i + 1][0] - ranges[i][1] <= gaps.smallGapLimit) {
            i++;
        }
        return i + 1 < ranges.length;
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
        return _isLevelOnClock() ? bufferLevelInSeconds : stallLevelInSeconds;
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
            return;
        }
        // The plan has nothing left to fetch, where a longer member has its last segment in. The parent looks whether
        // the period is buffered at an append, which a member that trails no longer makes, and where its scheduler next
        // finds no request to send: left to that, the period's buffering, and in a source of several periods the next
        // period's loading, came later in a member that trails. The parent's look is made here instead, once the
        // appends under way have ended.
        const generation = appendGeneration;
        appendChain.then(() => {
            if (generation === appendGeneration && !completionDeferred && dashHandler &&
                    !_parentGetIsBufferingCompleted.call(parent) && parent.segmentRequestingCompleted) {
                logger.debug('Trailing cycles finished, looking whether the period is buffered');
                parent.segmentRequestingCompleted(dashHandler.getCurrentIndex());
            }
        });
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
     * At the end of each append, before the level is updated (BufferController._onAppendEnded): a released
     * segment's real duration, which onBufferCycleLoaded corrects the mock buffer by. It is the first growth of the
     * buffered time under twice the nominal duration in the SourceBufferSink's record from just before the append was
     * queued to its end; an operation that ended while the append waited records a step of its own. A release whose
     * append outlived a clear counts nothing. Called through the instance, as dash.js calls its own handlers, so
     * the merged instance's onBufferCycleLoaded runs.
     * @param {object} e - What the append resolved with: `chunk`, `trace` and `request`
     */
    function _onAppendEnded(e) {
        const chunk = e.chunk;
        if (!chunk || !chunk.endFragment || !e.trace || !e.request || !e.request.buffer || e.request.trail ||
                chunk.segmentType !== HTTPRequest.MEDIA_SEGMENT_TYPE) {
            return;
        }
        // A release whose append was under way when the buffer was cleared (a seek of the viewer's, a switch that
        // replaces the buffer) is media the clear takes out: it banks nothing, and leaves the first release after the
        // clear to set the variance from where its own media ends.
        if (releaseGenerations.has(e.request) && releaseGenerations.get(e.request) !== appendGeneration) {
            return;
        }
        const desiredDuration = chunk.representation.segmentDuration;
        let actualDuration = 0;
        for (let idx = 1; idx < e.trace.length; idx++) {
            const d = e.trace[idx] - e.trace[idx - 1];
            if (d > 0.0 && (isNaN(desiredDuration) || d < 2.0 * desiredDuration)) {
                actualDuration = d;
                break;
            }
        }
        if (actualDuration > 0) {
            parent.onBufferCycleLoaded({ representation: chunk.representation, actualDuration, request: e.request });
        }
    }

    /**
     * Hold the duration of a defended source's open media source
     * DURATION_PAST_MEDIA_IN_SECONDS past the later of the declared duration and
     * the largest end of its media, until the end of the plan.
     *
     * WebKit's element ends where its playhead gets to the media source's
     * duration, the media source open or not; Chrome's and Firefox's wait for the
     * end of the stream. dash.js sets the duration the MPD gives, where a member's
     * own media ends, which for a shorter member is before its trailing padding
     * has gone out. With the duration held, the element waits at the end of its
     * media in every browser, and MediaSource.endOfStream() brings the duration
     * back to the end of the media.
     *
     * Called on every level update, so from the stream's first one on, and after
     * an operation that MediaSource refuses a duration during (a SourceBuffer
     * updating) has ended. Media that ends past the declared duration moves the
     * duration only where less than END_SEEK_PAST_MEDIA_IN_SECONDS of it would be
     * left past the media: a member's last audio frame often ends a few
     * milliseconds past the declared duration, and following it would fire
     * `durationchange` at the append that brings that member's media to its end.
     */
    function _keepDurationPastMedia() {
        if (!(dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended())) {
            return;
        }
        const mediaSource = parent.getMediaSource();
        if (!mediaSource || mediaSource.readyState !== 'open') {
            return;
        }
        const declaredInSeconds = streamInfo && streamInfo.manifestInfo ? streamInfo.manifestInfo.duration : NaN;
        let mediaEndInSeconds = 0;
        const buffers = mediaSource.sourceBuffers || [];
        for (let i = 0; i < buffers.length; i++) {
            if (buffers[i].updating) {
                return;
            }
            const ranges = buffers[i].buffered;
            if (ranges.length > 0) {
                mediaEndInSeconds = Math.max(mediaEndInSeconds, ranges.end(ranges.length - 1));
            }
        }
        let endInSeconds = isFinite(declaredInSeconds) ? declaredInSeconds : 0;
        if (mediaEndInSeconds + END_SEEK_PAST_MEDIA_IN_SECONDS > endInSeconds + DURATION_PAST_MEDIA_IN_SECONDS) {
            endInSeconds = mediaEndInSeconds;
        }
        const durationInSeconds = endInSeconds + DURATION_PAST_MEDIA_IN_SECONDS;
        if (endInSeconds > 0 && !(mediaSource.duration >= durationInSeconds)) {
            logger.debug('The media source\'s duration put past the end of the media, at ' + durationInSeconds);
            mediaSource.duration = durationInSeconds;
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
            if (isInTrailingPhase) {
                logger.debug('Trailing reset on buffer cycle loaded');
                _leaveTrailingPhase();
            }
        }
        
        const rebasedInSeconds = isVarianceStale || isBeforeFirstRelease ? _getVarianceFromEnd(e.request) : NaN;
        isVarianceStale = false;
        isBeforeFirstRelease = false;
        if (isNaN(rebasedInSeconds)) {
            currentMockBuffer += e.representation.segmentDuration - e.actualDuration;
        } else {
            currentMockBuffer = rebasedInSeconds;
            trailingCreditInSeconds = 0;
        }
        _syncMockBuffer();
        // Report the corrected level.
        updateBufferLevel();
        _releaseHeldCompletion();
    }

    /**
     * Whether media is buffered at `time`. StreamProcessor asks where a seek of
     * the viewer's lands: it keeps the buffer if so, and otherwise clears it and
     * fetches from there. A defended stream answers the same in every member of
     * a set, so it decides from the plan's nominal times, not from where the
     * member's own media starts, ends or has holes:
     * - Holes: a hole the gap controller jumps counts as buffered, as in the
     *   level. A target up to `smallGapLimit` before the next media is buffered,
     *   as dash.js's getRangeAt has it; where the gap controller jumps large
     *   gaps, measured from the nominal start of that media's segment.
     * - End of the media: from the start of the last buffered range on, a target
     *   is buffered when it lies before the nominal end (the end the playhead
     *   clock is told, _reportBufferedEnd). A member's real media ends tens
     *   of milliseconds either side of it.
     * - Past the end of a plan that has gone out: buffered. Nothing is left to
     *   fetch there, and the member keeps its media to end with.
     * - Behind the playhead: not buffered further back than `bufferToKeep` and a
     *   segment more (a removal takes video on to the next random access point)
     *   from the highest the playhead clock has stood since the buffer was last
     *   cleared whole (_isBeyondKeptMedia). dash.js prunes only while buffering
     *   has not completed, so a shorter member keeps media a longer one has
     *   pruned; within that distance every member still has its media.
     * - Start of the media: after a seek that cleared the buffer, a member's
     *   media starts where its own encoding puts it (a hole, the frames MSE drops
     *   from an open-GOP segment, an audio frame that starts a little early). A
     *   target before all of the media is buffered from the nominal start of the
     *   first media's segment on, and not before it. Where a target so kept has
     *   no media at it, the element is put at the next media (playFromKeptTarget).
     * - A period that has sent its plan and is followed by another: not buffered
     *   (_isFollowedByLoadingPeriod).
     * @param {number} time
     * @returns {boolean}
     */
    function hasBufferAtTime(time) {
        const gaps = settings.get().streaming.gaps;
        const isDefended = !!(dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended());
        if (isDefended && _isBeyondKeptMedia(time)) {
            return false;
        }
        if (isDefended && _isFollowedByLoadingPeriod()) {
            return false;
        }
        if (isDefended && _isPastFinishedPlan(time)) {
            return true;
        }
        if (isDefended && gaps.jumpGaps && parent.getRangeAt && !_hasMediaBefore(time) &&
                time < _getNominalStartOfFirstMedia()) {
            return false;
        }
        if (isDefended) {
            const toleranceInSeconds = gaps.jumpGaps ? gaps.smallGapLimit : 0;
            const last = _getLastBufferedRange(toleranceInSeconds);
            if (last && time >= last.start) {
                return time < _bridgeUpgrade(last.end, toleranceInSeconds) + _getReleaseCreditInSeconds() +
                    _getCountedMockBufferInSeconds();
            }
            // A shorter member resumed in the trailing padding of a period shorter than its set's holds no media there,
            // only the credit its padding brings; where that credit reaches, a longer member keeps its media,
            // and before it a longer member has none either (below). So too any member between a release's
            // credit and its append.
            if (!last && reportedEndInSeconds > nominalBaseInSeconds) {
                return time >= nominalBaseInSeconds && time < reportedEndInSeconds;
            }
        }
        if (_parentHasBufferAtTime.call(parent, time)) {
            return true;
        }
        if (!isDefended || !gaps.jumpGaps || !parent.getRangeAt) {
            return false;
        }
        const nextStartInSeconds = _getNominalStartOfNextMedia(time);
        if (!_hasMediaBefore(time)) {
            return time >= nextStartInSeconds;
        }
        if (gaps.jumpLargeGaps && !isNaN(nextStartInSeconds)) {
            return time >= nextStartInSeconds - gaps.smallGapLimit;
        }
        return !!parent.getRangeAt(time, gaps.smallGapLimit);
    }

    /**
     * Put the element at this stream's next media where a seek of the viewer's to `timeInSeconds` keeps the buffer
     * (hasBufferAtTime; DodgeStreamProcessorOverride asks at the seek) and the stream has no media there: a target in
     * a hole, or before the media of the segment a seek that cleared the buffer resumed at.
     *
     * The browser does not complete a seek into such a gap by itself, and dash.js's gap controller looks at a seeking
     * element only right before a period's end (GapController._shouldCheckForGaps), or in defended playback once it
     * has stood in a hole a second or two. So the element goes to the start of the next media at once, by an internal
     * seek as in BufferController._adjustSeekTarget, which does not move the playhead clock: the clock stays at the
     * target, as in a set-mate with media there. Where the next media is not in yet (a target past the end of the
     * media, within what the releases to come cover), the target is kept and dash.js moves the element once it is.
     *
     * A seek target from an earlier seek is dropped first, which departs from dash.js: it keeps a target until
     * playback plays and moves the element to it at a later append, which would put the element ahead of the playhead
     * clock in a member with a hole between the two targets. As dash.js's own move, this is for audio and video only.
     * @param {number} timeInSeconds
     */
    function playFromKeptTarget(timeInSeconds) {
        const isDefended = !!(dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended());
        if (!isDefended || !playbackController || !parent.getRangeAt || !_isAudioOrVideo()) {
            return;
        }
        // dash.js's own setSeekTarget: through `parent`, FactoryMaker's merge reaches this override's, which takes a
        // target for a switch's that replaced the buffer while one is pending.
        _parentSetSeekTarget.call(parent, NaN);
        if (parent.getRangeAt(timeInSeconds, 0)) {
            return;
        }
        const startInSeconds = _getNextMediaStartInSeconds(timeInSeconds);
        if (isNaN(startInSeconds)) {
            _parentSetSeekTarget.call(parent, timeInSeconds);
            return;
        }
        if (playbackController.getTime() < startInSeconds) {
            logger.info('A seek kept the buffer at ' + timeInSeconds + ', where there is no media; the element put at ' +
                'the next media, at ' + startInSeconds);
            playbackController.seek(startInSeconds, false, true);
        }
    }

    // dash.js moves the element to a seek's target for audio and video only (BufferController._adjustSeekTarget).
    function _isAudioOrVideo() {
        return type === 'audio' || type === 'video';
    }

    // Whether `time` lies at the end of a plan that has gone out in full, or past it (DashHandler).
    function _isPastFinishedPlan(time) {
        const representation = representationController && representationController.getCurrentRepresentation ?
            representationController.getCurrentRepresentation() : null;
        return !!(dashHandler && dashHandler.isPastFinishedPlan && dashHandler.isPastFinishedPlan(representation, time));
    }

    // Whether media is buffered that ends at or before `time`.
    function _hasMediaBefore(time) {
        const sink = parent.getBuffer ? parent.getBuffer() : null;
        const ranges = sink && sink.getAllBufferRanges ? sink.getAllBufferRanges() : null;
        return !!ranges && ranges.length > 0 && ranges.end(0) <= time;
    }

    // The nominal start of the segment whose media is the first buffered after `time`: the next range's start, rounded
    // to the representation's segments, a few frames either side of which a member's own encoding puts it. NaN with
    // no such range or no segment duration.
    function _getNominalStartOfNextMedia(time) {
        return _getNominalStartOfMediaAt(_getNextMediaStartInSeconds(time));
    }

    // The nominal start of the segment whose media is the first buffered: NaN with nothing buffered.
    function _getNominalStartOfFirstMedia() {
        const sink = parent.getBuffer ? parent.getBuffer() : null;
        const ranges = sink && sink.getAllBufferRanges ? sink.getAllBufferRanges() : null;
        return _getNominalStartOfMediaAt(ranges && ranges.length > 0 ? ranges.start(0) : NaN);
    }

    // Where the first buffered range after `time` starts: NaN with none.
    function _getNextMediaStartInSeconds(time) {
        const sink = parent.getBuffer ? parent.getBuffer() : null;
        const ranges = sink && sink.getAllBufferRanges ? sink.getAllBufferRanges() : null;
        for (let i = 0; ranges && i < ranges.length; i++) {
            if (ranges.start(i) > time) {
                return ranges.start(i);
            }
        }
        return NaN;
    }

    // The nominal start of the segment whose media starts at `startInSeconds`.
    function _getNominalStartOfMediaAt(startInSeconds) {
        const duration = _getNominalDurationInSeconds();
        const periodStartInSeconds = streamInfo && streamInfo.start > 0 ? streamInfo.start : 0;
        if (isNaN(startInSeconds) || !(duration > 0)) {
            return NaN;
        }
        return periodStartInSeconds + Math.round((startInSeconds - periodStartInSeconds) / duration) * duration;
    }

    /**
     * Whether `time` lies further behind the highest the playhead clock has stood at a seek of the viewer's, since the
     * buffer was last cleared whole, than dash.js keeps behind the playhead, and a segment more.
     * @param {number} time
     * @returns {boolean}
     * @private
     */
    function _isBeyondKeptMedia(time) {
        const dodgeHandler = context._dodgeHandler;
        const seekFromInSeconds = dodgeHandler && dodgeHandler.getViewerSeekFrom ?
            dodgeHandler.getViewerSeekFrom() : NaN;
        // Asked more than once at one seek, so only ever raised: the same answer each time.
        if (isNaN(highestSeekFromInSeconds) || seekFromInSeconds > highestSeekFromInSeconds) {
            highestSeekFromInSeconds = seekFromInSeconds;
        }
        const representation = representationController && representationController.getCurrentRepresentation ?
            representationController.getCurrentRepresentation() : null;
        const segmentInSeconds = representation && representation.segmentDuration > 0 ?
            representation.segmentDuration : 0;
        return time < highestSeekFromInSeconds - settings.get().streaming.buffer.bufferToKeep + segmentInSeconds;
    }

    /**
     * Whether this stream's period is followed by another and has sent its plan in full, so that the next period loads,
     * or will once this one's buffering completes (StreamController._checkIfPrebufferingCanStart), into the same
     * SourceBuffers. hasBufferAtTime takes every seek within such a period for unbuffered.
     *
     * A seek of the viewer's within the period cancels that loading (StreamController._cancelPreloading), and dash.js
     * loads the next period again at once only where the media from the target on runs without a hole to the period's
     * end (StreamProcessor._shouldSetBufferingComplete), which a member's own holes and an earlier period shorter than
     * its set's decide. Unbuffered, the seek clears every member's buffer, the next period's media with it, and every
     * member fetches from where the seek resumes and loads the next period where its plan has it done.
     * @returns {boolean}
     * @private
     */
    function _isFollowedByLoadingPeriod() {
        if (!streamInfo || streamInfo.isLast !== false || !dashHandler || !dashHandler.isDefendedPlanFinished) {
            return false;
        }
        const representation = representationController && representationController.getCurrentRepresentation ?
            representationController.getCurrentRepresentation() : null;
        return dashHandler.isDefendedPlanFinished(representation, NaN);
    }

    /**
     * What a seek to where nothing is buffered clears. dash.js keeps the media from the target on, and bufferToKeep
     * behind it, and fetches from where the media from the target on ends
     * (StreamProcessor.prepareInnerPeriodPlaybackSeeking), all of which depends on what the member still holds. A
     * defended stream clears all of its buffer at such a seek, whatever the target, so every member fetches from
     * where the seek resumes and holds the same media after it.
     * @param {number} seekTime
     * @returns {Array}
     */
    function getAllRangesWithSafetyFactor(seekTime) {
        const isDefended = !!(dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended());
        if (!isDefended) {
            return _parentGetAllRangesWithSafetyFactor.call(parent, seekTime);
        }
        highestSeekFromInSeconds = NaN;
        return _parentGetAllRangesWithSafetyFactor.call(parent, NaN);
    }

    /**
     * The last buffered range, holes up to `toleranceInSeconds` bridged; null when nothing is buffered.
     * @param {number} toleranceInSeconds
     * @returns {{start: number, end: number}|null}
     */
    function _getLastBufferedRange(toleranceInSeconds) {
        const sink = parent.getBuffer ? parent.getBuffer() : null;
        const ranges = sink && sink.getAllBufferRanges ? sink.getAllBufferRanges() : null;
        if (!ranges || ranges.length === 0) {
            return null;
        }
        let startInSeconds = ranges.start(ranges.length - 1);
        for (let i = ranges.length - 2; i >= 0 && startInSeconds - ranges.end(i) <= toleranceInSeconds; i--) {
            startInSeconds = ranges.start(i);
        }
        return { start: startInSeconds, end: ranges.end(ranges.length - 1) };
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
     * Whether a trailing buffer directive's index has been credited in this
     * trailing phase: a switch's refetch in the trailing padding requests it
     * again, as a longer member's refetch requests segments it has released,
     * and DodgeHandler tells it as a refetch.
     * @param {number} trailingIndex
     * @returns {boolean}
     */
    function isTrailingIndexCredited(trailingIndex) {
        return creditedTrailingIndices.has(trailingIndex);
    }

    /**
     * Called when a padding cycle is finished. Increment the mock buffer for
     * trailing cycles; reset it if trailing ended due to a seek.
     *
     * A trailing buffer directive credits a nominal segment once for the trailing index
     * it releases. A switch in the trailing padding resumes bursts back and requests
     * buffer directives again, as a longer video's refetch requests segments it has
     * buffered, and the content cycles such a refetch reaches release nothing new:
     * neither adds to the mock buffer, and neither ends the phase. Nor does a padding
     * cycle among the new representation's init cycles, which carry no `trail`: only a
     * seek back into the content leaves the phase (_hasLeftTrailingPhase).
     */
    function onPaddingLoaded(e) {
        if (!e.trail) {
            if (_hasLeftTrailingPhase()) {
                completionReleased = false;
                if (isInTrailingPhase) {
                    logger.debug('Trailing reset on padding loaded');
                    _leaveTrailingPhase();
                }
            }
            _releaseHeldCompletion();
            return;
        }

        if (e.buffer && e.trailingIndex >= 0 && !creditedTrailingIndices.has(e.trailingIndex)) {
            creditedTrailingIndices.add(e.trailingIndex);
            currentMockBuffer += e.representation.segmentDuration;
            trailingCreditInSeconds += e.representation.segmentDuration;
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
            _onHomeInit(chunk.representation.id);
        }

        const generation = appendGeneration;
        const isCut = () => generation !== appendGeneration;
        appendChain = appendChain
            .then(() => {
                // SourceBufferSink drops a chunk's bytes when its append fails.
                const bytes = chunk ? chunk.bytes : null;
                return _handOverWhenIdle(() => (isCut() ? undefined : _handOver(chunk,
                    () => _parentOnInitFragmentLoaded.call(parent, e))))
                    .then(() => _appendAgainWhileNoRoom(chunk, bytes, null, isCut));
            })
            .catch((err) => {
                // One failed release must not poison the chain for the rest.
                logger.warn('Init fragment append failed, defense may not progress: ' + (err && err.message ? err.message : err));
            });
        return appendChain;
    }

    /**
     * A home init segment: at a switch outside the trailing phase, the deferral the representation left had set goes.
     * Which padding trails at the end of a plan is the representation's: a member's own segment can be the last
     * request of the final cycle group at one representation and not at another. A deferral that plan set and a
     * seek left in place waits for trailing padding the plan of the new representation may not have, and the
     * member's playback would never end; where it has some, its trailing phase defers the completion again.
     * @param {string} representationId
     */
    function _onHomeInit(representationId) {
        if (homeInitRepresentationId !== null && representationId !== homeInitRepresentationId && completionDeferred &&
                dashHandler && dashHandler.getIsTrailing && !dashHandler.getIsTrailing()) {
            logger.debug('Lifting the completion deferred for the trailing padding of ' + homeInitRepresentationId +
                ', which the switch to ' + representationId + ' leaves unfetched');
            completionDeferred = false;
        }
        homeInitRepresentationId = representationId;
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
        const generation = appendGeneration;
        if (e.request) {
            releaseGenerations.set(e.request, generation);
        }
        appendChain = appendChain
            .then(() => (generation === appendGeneration ? _appendMediaFragment(e, generation) : undefined))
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

    // The release's append is about to begin: from here what it adds to the media the
    // level counts takes the credit's place.
    function _beginReleaseAppend(request) {
        const credit = request ? releaseCredits.get(request) : undefined;
        if (credit) {
            credit.startEndInSeconds = _getCountedEndInSeconds();
        }
    }

    // The end of the media the level's real part counts, which a release's append moves: the end of what the
    // SourceBuffer holds, or, for a period ahead of the playhead, its own media from its start, none before its first
    // segment has gone in (_getOwnMediaEndInSeconds). Measured against the SourceBuffer's end there, the credit gave
    // way as the period's first segment went in while its own media still counted none, and, with a hole after the
    // earlier period's media, by the hole too: the level dipped in a member whose append was under way at a tick
    // and not in a set-mate whose append had ended.
    function _getCountedEndInSeconds() {
        const timeInSeconds = playbackController ? playbackController.getTime() : NaN;
        if (_isAheadOfPlayhead(timeInSeconds)) {
            const gaps = settings.get().streaming.gaps;
            return _getOwnMediaEndInSeconds(gaps.jumpGaps ? gaps.smallGapLimit : NaN);
        }
        return _getBufferedEndInSeconds();
    }

    // With nothing buffered, after a seek that cleared the buffer, where the level counts the media from: the nominal
    // start the plan resumed for (_reportBufferedEnd). Counted from 0, a release's credit fell by the whole of its
    // media's position once its append's first frames were in, and the clock stood until the append had ended.
    function _getBufferedEndInSeconds() {
        const sink = parent.getBuffer ? parent.getBuffer() : null;
        const ranges = sink && sink.getAllBufferRanges ? sink.getAllBufferRanges() : null;
        if (ranges && ranges.length > 0) {
            return ranges.end(ranges.length - 1);
        }
        return isNaN(nominalBaseInSeconds) ? 0 : nominalBaseInSeconds;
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
                    bufferedEndInSeconds = _getCountedEndInSeconds();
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
    async function _appendMediaFragment(e, generation) {
        const isCut = () => generation !== appendGeneration;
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
                await _appendWithRoom(() => alternateInit, null, isCut);
                if (isCut()) {
                    return;
                }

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
                await _appendWithRoom(() => {
                    const overrideChunk = _closeHole(chunk);
                    _beginReleaseAppend(e.request);
                    return overrideChunk;
                }, e.request, isCut);
                if (isCut()) {
                    return;
                }
                if (useChangeType) {
                    await parent.changeType(homeRep);
                }
                await _appendWithRoom(() => homeInit, null, isCut);
            } catch (err) {
                logger.warn('Quality override failed; defense may not progress: ' + (err && err.message ? err.message : err));
            }
            return;
        }
        
        // The normal path: every media segment goes through _closeHole
        // (a no-op unless video, defended, and a hole or overlap).
        return _appendWithRoom(() => {
            const appendedChunk = _closeHole(chunk);
            _beginReleaseAppend(e.request);
            return appendedChunk;
        }, e.request, isCut);
    }

    /**
     * Append a chunk of the chain once the SourceBuffer is idle, and again while it
     * has no room for it (_appendAgainWhileNoRoom). `prepare` gives the chunk, once.
     *
     * @param {function(): Object} prepare - Gives the chunk to append.
     * @param {Object|null} request - The request that fetched it.
     * @param {function(): boolean} isCut - Whether a clear of the buffer has come since it was chained.
     * @returns {Promise}
     */
    async function _appendWithRoom(prepare, request, isCut) {
        let chunk = null;
        let bytes = null;
        await _handOverWhenIdle(() => {
            if (isCut()) {
                return undefined;
            }
            chunk = prepare();
            // SourceBufferSink drops a chunk's bytes when its append fails.
            bytes = chunk.bytes;
            return _handOver(chunk, () => parent.appendToBuffer(chunk, request));
        });
        return _appendAgainWhileNoRoom(chunk, bytes, request, isCut);
    }

    /**
     * Hand a chunk of the chain to the SourceBuffer, marked as the chain's while
     * its append is under way, so that _handleAppendedError takes over a
     * QuotaExceededError of the chain's chunks alone. An init segment's chunk is
     * appended again as the same object, so the marks are counted.
     *
     * @param {Object} chunk - The chunk.
     * @param {function(): Promise} append - Begins its append.
     * @returns {Promise}
     */
    function _handOver(chunk, append) {
        handedOver.set(chunk, (handedOver.get(chunk) || 0) + 1);
        const forget = () => {
            const left = handedOver.get(chunk) - 1;
            if (left > 0) {
                handedOver.set(chunk, left);
            } else {
                handedOver.delete(chunk);
            }
        };
        return Promise.resolve(append()).then(forget, (err) => {
            forget();
            throw err;
        });
    }

    /**
     * The SourceBuffer's buffered ranges, as [start, end] pairs.
     *
     * @returns {Array<Array<number>>}
     */
    function _bufferedRanges() {
        const sink = parent.getBuffer ? parent.getBuffer() : null;
        const ranges = sink && sink.getAllBufferRanges ? sink.getAllBufferRanges() : null;
        const list = [];
        for (let i = 0; ranges && i < ranges.length; i++) {
            list.push([ranges.start(i), ranges.end(i)]);
        }
        return list;
    }

    /**
     * Where a clear for room ends: QUOTA_KEEP_BEHIND_IN_SECONDS behind the playhead, and before the segment the
     * playhead plays. MSE's removal runs on to the next keyframe after the end of the range it is given, so a clear
     * ending inside that segment would take its frames out to its end, and the picture would skip a segment. dash.js's
     * own clear keeps it (getClearRanges, from the start time of the request at the playhead). A segment's first frame
     * sits within half a segment of its nominal start, so the segment the playhead plays begins after the nominal start
     * of the segment that holds the time half a segment before the playhead, less half a segment: the clear ends there,
     * where the next keyframe is that segment's or an earlier one's.
     * @param {number} playheadInSeconds
     * @return {number}
     * @private
     */
    function _getQuotaClearEndInSeconds(playheadInSeconds) {
        const keptBehindEndInSeconds = playheadInSeconds - QUOTA_KEEP_BEHIND_IN_SECONDS;
        const durationInSeconds = _getNominalDurationInSeconds();
        if (!(durationInSeconds > 0)) {
            return keptBehindEndInSeconds;
        }
        const halfInSeconds = durationInSeconds / 2;
        return Math.min(keptBehindEndInSeconds, _getNominalStartInSeconds(playheadInSeconds - halfInSeconds) - halfInSeconds);
    }

    /**
     * Append again a chunk the SourceBuffer had no room for.
     *
     * dash.js answers a QuotaExceededError by lowering the buffer targets for good,
     * stopping the scheduler, and resuming at the segment that did not fit. When
     * the error comes depends on a member's own bytes, so the members of a set
     * would schedule apart from then on. For a defended stream, the media behind
     * the playhead is cleared but for the segment at the playhead and at least
     * QUOTA_KEEP_BEHIND_IN_SECONDS, which changes nothing a request waits on, and
     * the chunk is tried again, at once and then every QUOTA_RETRY_IN_MS while
     * there is still no room.
     *
     * Meanwhile the chain holds what comes after the chunk, and the plan keeps
     * its timing: the scheduler reads the mock buffer, which credits a segment
     * from its release (_creditRelease). Only the real playhead can run out.
     */
    async function _appendAgainWhileNoRoom(chunk, bytes, request, isCut) {
        let isNoRoomLogged = false;
        for (let tries = 0; chunk && quotaRejected.has(chunk); tries++) {
            quotaRejected.delete(chunk);
            // At once, so that a chunk kept to be appended again later, an init segment's, has its bytes whatever
            // ends the tries.
            chunk.bytes = bytes;
            if (isCut()) {
                return;
            }
            if (tries > 0) {
                await new Promise((resolve) => setTimeout(resolve, QUOTA_RETRY_IN_MS));
                if (isCut()) {
                    return;
                }
            }
            const playheadInSeconds = playbackController.getTime();
            const behindEndInSeconds = _getQuotaClearEndInSeconds(playheadInSeconds);
            const ranges = _bufferedRanges();
            const canClear = ranges.length > 0 && ranges[0][0] < behindEndInSeconds;
            if (!canClear && !ranges.some(range => range[1] > playheadInSeconds) && !isNoRoomLogged) {
                // Nothing behind the playhead to clear and nothing ahead of it to play: the stream's own media will
                // make no room. dash.js's answer would lower its buffer targets for good at this member's own moment,
                // so the chain holds the segment and tries again while the plan goes on, until a seek or a switch.
                isNoRoomLogged = true;
                logger.error('The SourceBuffer has no room for ' + type + ' segment ' + chunk.index + ' with nothing ' +
                    'buffered around the playhead; holding it and trying again every ' + QUOTA_RETRY_IN_MS + ' ms');
            }
            if (canClear) {
                await parent.clearBuffers([{ start: 0, end: behindEndInSeconds }]);
            }
            await _handOverWhenIdle(() => {
                if (isCut()) {
                    return undefined;
                }
                return _handOver(chunk, () => parent.appendToBuffer(chunk, request));
            });
        }
    }

    /**
     * An append ended in an error. A QuotaExceededError of a chunk the append
     * chain handed over, in a defended stream, is answered by appending the
     * chunk again (_appendAgainWhileNoRoom), with the buffer targets left as
     * they are; every other error is dash.js's, an append dash.js makes itself
     * (an init segment from its cache) included.
     *
     * @param {Object} e - BufferController's append result, with its error.
     */
    function _handleAppendedError(e) {
        if (e.error && e.error.code === QUOTA_EXCEEDED_ERROR_CODE && handedOver.has(e.chunk) && dashHandler &&
                dashHandler.getIsDefended && dashHandler.getIsDefended()) {
            logger.warn('The SourceBuffer has no room for ' + type + ' segment ' + (e.chunk ? e.chunk.index : '') +
                '; clearing the media behind the playhead and appending it again, the buffer targets kept');
            quotaRejected.add(e.chunk);
            return;
        }
        _parentHandleAppendedError.call(parent, e);
    }

    // SourceBufferSink.abort(), which every quality switch calls, empties the sink's queue of appends without settling
    // them, and the chain waits for each append it hands over. An append handed over while the SourceBuffer is busy
    // (dash.js's pruning removes media every bufferPruningInterval) waits in that queue and could be dropped there, the
    // chain then waiting for good; handed over once the SourceBuffer is idle it begins at once, and an abort waits for
    // it to end. The check and the hand-over run in one task, so no remove begins between them. updateend ends every
    // operation of a SourceBuffer, and the sink's own appends wait for it too.
    function _handOverWhenIdle(handOver) {
        const sink = parent.getBuffer ? parent.getBuffer() : null;
        const sourceBuffer = sink && sink.getBuffer ? sink.getBuffer() : null;
        if (!sourceBuffer || !sourceBuffer.updating || typeof sourceBuffer.addEventListener !== 'function') {
            return handOver();
        }
        return new Promise((resolve) => {
            const onUpdateEnd = () => {
                if (!sourceBuffer.updating) {
                    sourceBuffer.removeEventListener('updateend', onUpdateEnd);
                    resolve();
                }
            };
            sourceBuffer.addEventListener('updateend', onUpdateEnd);
        }).then(() => _handOverWhenIdle(handOver));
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
        const generation = appendGeneration;
        const isCut = {};
        const appended = appendChain
            // Appended straight into the sink (not via appendToBuffer),
            // so no BYTES_APPENDED event: the scheduler does not see it.
            .then(() => _handOverWhenIdle(() => {
                if (generation !== appendGeneration) {
                    return isCut;
                }
                upgradeInFlight = {
                    startInSeconds: chunk.start,
                    endInSeconds: chunk.end,
                    bufferedEndInSeconds: _getBufferedEndAtPlayhead()
                };
                return sink.append(chunk);
            }))
            .then((result) => {
                if (result === isCut) {
                    return false;
                }
                const endBeforeInSeconds = upgradeInFlight ? upgradeInFlight.bufferedEndInSeconds : NaN;
                upgradeInFlight = null;
                // Compensate: subtract what the copy added to where the buffer the level reads ends, so the level (and
                // request timing) is unchanged. Not what it added to the buffered time: a copy that starts earlier than
                // the one it replaces fills time before the playhead, which no level reads.
                const endAfterInSeconds = _getBufferedEndAtPlayhead();
                const addedInSeconds = isFinite(endBeforeInSeconds) && isFinite(endAfterInSeconds) ?
                    endAfterInSeconds - endBeforeInSeconds : 0;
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
     * A defended period whose start the real playhead has not reached counts its own media, from its start
     * (_getOwnMediaEndInSeconds).
     *
     * @param {number} time
     * @param {number} tolerance
     * @returns {number}
     */
    function _getRealBufferLengthInSeconds(time, tolerance) {
        if (_isAheadOfPlayhead(time)) {
            return Math.max(_getOwnMediaEndInSeconds(tolerance) - time, 0);
        }
        const lengthInSeconds = _parentGetRealBufferLength.call(parent, time, tolerance);
        if (!upgradeInFlight) {
            return lengthInSeconds;
        }
        return Math.max(lengthInSeconds, _bridgeUpgrade(time + lengthInSeconds, tolerance) - time);
    }

    /**
     * The real buffered seconds ahead of `time` that a defended stream's level counts: up to the end of the media
     * whose end it tells the playhead clock (_reportBufferedEnd), so that the level is that end, with the mock buffer,
     * less the clock, wherever the real playhead stands.
     * - Media at `time`: the real length.
     * - None there: counted from the end of the media before it, so below zero.
     * - None before it either, after a seek of the viewer's: counted from the nominal start of the segment or
     *   trailing index the plan resumed for.
     * - After a switch that replaced the buffer, until the real playhead is in media: from the media the plan resumed
     *   for, or its nominal start, as for a set-mate whose real playhead is in it (_reportBufferedEnd).
     *
     * The stall level is not adjusted this way: it counts what is buffered ahead of the real playhead
     * (_getRealBufferLengthInSeconds), nothing where there is none. After a switch that replaces the buffer, the media
     * resumes at the clock, seconds ahead of a real playhead that stalls have held back, and the playhead stalls until
     * the gap controller takes it there, not playing on with the other media type.
     *
     * @param {number} time
     * @param {number} tolerance
     * @param {number} realLengthInSeconds
     * @returns {number}
     */
    function _getRealLengthForLevelInSeconds(time, tolerance, realLengthInSeconds) {
        if (!_getPlayheadClock() || !parent.getRangeAt || !_isActivePeriod() || _isAheadOfPlayhead(time)) {
            return realLengthInSeconds;
        }
        const range = _getRangeAtElement(time, tolerance);
        if (isAwaitingResumedMedia && !isNaN(nominalBaseInSeconds) && !_isInResumedMedia(range)) {
            return _getResumedMediaEndInSeconds(tolerance) - time;
        }
        if (range) {
            return realLengthInSeconds;
        }
        const mediaEndInSeconds = _getMediaEndBefore(time);
        if (!isNaN(mediaEndInSeconds)) {
            return _bridgeUpgrade(mediaEndInSeconds, tolerance) - time;
        }
        return isNaN(nominalBaseInSeconds) ? realLengthInSeconds : nominalBaseInSeconds - time;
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
     * _getOverlapLeadInSeconds() short of it and playback under way: appended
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
        if (!shifted || playbackController.getTime() < shifted.startInSeconds - _getOverlapLeadInSeconds()) {
            return chunk;
        }
        logger.warn('Moved ' + type + ' segment ' + chunk.index + ' of ' + chunk.representation.id + ' later by ' +
            shifted.shiftInSeconds.toFixed(6) + ' s, to begin at the buffer\'s end');
        movedBack.add(chunk.index);
        const copy = Object.assign(Object.create(Object.getPrototypeOf(chunk)), chunk);
        copy.bytes = shifted.bytes.buffer;
        return copy;
    }

    // How far ahead of the playhead an overlap is moved away: OVERLAP_LEAD_IN_SECONDS, or the stall threshold
    // BufferController stalls playback at where a page sets it higher.
    function _getOverlapLeadInSeconds() {
        const bufferSettings = settings.get().streaming.buffer;
        const isLowLatency = !!(playbackController.getLowLatencyModeEnabled &&
            playbackController.getLowLatencyModeEnabled());
        const stallThreshold = isLowLatency ? bufferSettings.lowLatencyStallThreshold : bufferSettings.stallThreshold;
        return Math.max(OVERLAP_LEAD_IN_SECONDS, stallThreshold);
    }

    /**
     * Record which representation the SourceBuffer is initialized for.
     *
     * @param {string} representationId - Representation to record.
     */
    function _setLastInitializedRepresentation(representationId) {
        const dodgeHandler = context._dodgeHandler;
        if (dodgeHandler && dodgeHandler.setLastInitializedRepresentation) {
            // This stream's: a multi-period presentation loads its next period while the one before it plays.
            dodgeHandler.setLastInitializedRepresentation(type, representationId, streamInfo ? streamInfo.id : undefined);
        }
    }

    function _syncMockBuffer() {
        _parentSetMockBuffer.call(parent, _getCountedMockBufferInSeconds() + _getReleaseCreditInSeconds());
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

    // Whether this stream's level is measured against the playhead clock. The handler knows the stream is defended
    // from its first request; a stream that starts during playback, the next period's, can report a level before it,
    // which is measured against the clock as well where the representation the stream processor selected is defended
    // (DodgeHandler.isDefendedRepresentation). Only the level: the stream tells the clock where its buffer ends from
    // its first request on.
    function _isLevelOnClock() {
        if (!dashHandler || !dashHandler.getIsDefended) {
            return false;
        }
        if (dashHandler.getIsDefended()) {
            return true;
        }
        const dodgeHandler = context._dodgeHandler;
        const representation = representationController && representationController.getCurrentRepresentation ?
            representationController.getCurrentRepresentation() : null;
        return !!(dodgeHandler && dodgeHandler.isDefendedRepresentation &&
            dodgeHandler.isDefendedRepresentation(representation));
    }

    /**
     * The playhead a player without holes would have; before playback has
     * started, where the clock will start (DodgeHandler.getClockStartInSeconds):
     * dash.js has moved the element to the member's own first frame by then, and
     * with a start level the level measured from it decided when playback
     * started. The real one, `playheadInSeconds`, where neither is known
     * and for a stream that is not defended.
     */
    function _getSimulatedTime(playheadInSeconds) {
        const dodgeHandler = context._dodgeHandler;
        const playheadClock = _isLevelOnClock() && dodgeHandler && dodgeHandler.getPlayheadClock ?
            dodgeHandler.getPlayheadClock() : null;
        const simulatedInSeconds = playheadClock ? playheadClock.getTime(Date.now() / 1000, playheadInSeconds) : NaN;
        // With no element yet (preload()), there is no time to measure from: the parent measures from the target.
        if (!isNaN(simulatedInSeconds) || typeof playheadInSeconds !== 'number' || !isFinite(playheadInSeconds)) {
            return isNaN(simulatedInSeconds) ? playheadInSeconds : simulatedInSeconds;
        }
        const startInSeconds = playheadClock && dodgeHandler.getClockStartInSeconds ?
            dodgeHandler.getClockStartInSeconds() : NaN;
        return isNaN(startInSeconds) ? playheadInSeconds : startInSeconds;
    }

    /**
     * Tell the playhead clock where a player without holes would stop for want
     * of this stream's media: the nominal end. That is the buffered end, a hole
     * the gap controller jumps counted as buffered as the parent counts it, plus
     * the mock buffer. Its duration variance is what makes a title with a short
     * segment before a hole stop where the others do; in the trailing phase its
     * credit stands for the media a longer member plays past this member's
     * content, which the clock plays through as that member's playhead does.
     *
     * Called from updateBufferLevel. The clock first runs up to now against the
     * ends it already knows, then learns this stream's: told first, it would make
     * up the time it stood at the old end as if the media had been there all along.
     */
    function _reportBufferedEnd(playheadInSeconds) {
        const playheadClock = _getPlayheadClock();
        if (!playheadClock || !parent.getRangeAt || !_isActivePeriod()) {
            return;
        }
        const clockInSeconds = playheadClock.getTime(Date.now() / 1000, playheadInSeconds);
        const gaps = settings.get().streaming.gaps;
        // The buffered range containing the playhead, bridging holes up to
        // smallGapLimit (as the gap controller would).
        const toleranceInSeconds = gaps.jumpGaps ? gaps.smallGapLimit : NaN;
        const range = _getRangeAtElement(playheadInSeconds, toleranceInSeconds);
        let mediaEndInSeconds = range ? range.end : _getMediaEndBefore(playheadInSeconds);
        if (isAwaitingResumedMedia && !_isInResumedMedia(range)) {
            // After a switch that replaced the buffer, the media the switch left lies behind the real playhead, which
            // each member's own holes and stalls held back, and a player without holes plays the media the plan
            // resumed for, from the nominal start of the segment that holds the clock.
            if (isNaN(nominalBaseInSeconds)) {
                nominalBaseInSeconds = _getResumeStartInSeconds(isNaN(clockInSeconds) ? playheadInSeconds :
                    clockInSeconds);
            }
            mediaEndInSeconds = _getResumedMediaEndInSeconds(toleranceInSeconds);
        } else if (range) {
            nominalBaseInSeconds = NaN;
            isAwaitingResumedMedia = false;
        } else if (isNaN(mediaEndInSeconds)) {
            // No media before the playhead: after a clear, or where a period starts at a seek of the viewer's into it.
            // The media the plan sends counts from the nominal start of the segment or trailing index the plan
            // resumed for, where a set-mate's resumed segment starts, not from the target: in a shorter
            // member's trailing padding no media comes to say where.
            if (isNaN(nominalBaseInSeconds)) {
                nominalBaseInSeconds = _getResumeStartInSeconds(isNaN(clockInSeconds) ? playheadInSeconds :
                    clockInSeconds);
            }
            mediaEndInSeconds = nominalBaseInSeconds;
        }
        if (_isAheadOfPlayhead(playheadInSeconds)) {
            mediaEndInSeconds = _getOwnMediaEndInSeconds(toleranceInSeconds);
        }
        const realEndInSeconds = _bridgeUpgrade(mediaEndInSeconds, toleranceInSeconds) + _getReleaseCreditInSeconds();
        // Until the first release after a seek to where nothing was buffered, the variance banked describes media
        // the seek cleared, and a player without holes stands at the target.
        const mockBufferInSeconds = _getCountedMockBufferInSeconds();
        reportedEndInSeconds = realEndInSeconds + mockBufferInSeconds;
        // Until then, too, or the plan's first trailing credit, what the SourceBuffer holds after a seek of the
        // viewer's is media the clear takes out, all of it (getAllRangesWithSafetyFactor), and the element can play
        // what is at the target until the clear has gone through, the clock with it, and every later request would go
        // out that much sooner: how long is the browser's, and whether there is media there the member's own
        // pruning's.
        if (isClearedForSeek && isVarianceStale && releaseCredits.size === 0 && mockBufferInSeconds === 0 &&
                !isNaN(clockInSeconds)) {
            reportedEndInSeconds = Math.min(reportedEndInSeconds, clockInSeconds);
        }
        playheadClock.setEnd(type, _getEndAcrossPeriodEnd(reportedEndInSeconds, toleranceInSeconds));
    }

    // A period other than the last ends where the clock gets to its end, and the next period's streams tell the clock
    // where their media ends once that period plays (DodgeHandler, at PERIOD_SWITCH_COMPLETED). Where this period's media
    // runs without a hole into the next period's, loaded ahead into the same SourceBuffers, the end of that range took the
    // clock past the period's end, while a set-mate whose period is shorter than the set's, its trailing padding carrying
    // it to the period's end and a hole after its media, had the clock stand there until the switch: the switch's own time
    // apart, kept for the rest of the session. An end at the period's end or past it is the end of the media from the
    // period's end on, the next period's where it is in, in every member.
    function _getEndAcrossPeriodEnd(endInSeconds, toleranceInSeconds) {
        const periodEndInSeconds = streamInfo ? streamInfo.start + streamInfo.duration : NaN;
        if (!streamInfo || streamInfo.isLast !== false || !isFinite(periodEndInSeconds) ||
                endInSeconds < periodEndInSeconds - MEDIA_END_TOLERANCE_IN_SECONDS) {
            return endInSeconds;
        }
        const next = parent.getRangeAt(periodEndInSeconds, toleranceInSeconds);
        return next ? Math.max(periodEndInSeconds, next.end) : periodEndInSeconds;
    }

    /**
     * Put the element at the start of this stream's period where it stands short
     * of it, with a hole between the media it plays and the period's start; where
     * media remains before the hole, once that has played. For a defended period
     * after the first, once it has begun to play (DodgeHandler, at
     * PERIOD_SWITCH_COMPLETED).
     *
     * A period ends where the playhead clock gets to its end. A member's element
     * can be short of it then by what its seeks across holes and its stalls cost
     * it, or by the trailing padding of an earlier period shorter than its set's,
     * through which it stands at the end of its content. dash.js's gap controller
     * would wait the whole hole out, so the jump is left to this
     * (DodgeHandler.holdsGapJump): an internal seek to the period's start, or to
     * its first media where that begins within `smallGapLimit` after the start.
     * @returns {boolean} Whether the element was put there or will be.
     */
    function playFromPeriodStart() {
        clearTimeout(periodStartTimer);
        periodStartTimer = null;
        if (!playbackController || !streamInfo || !(streamInfo.index > 0) || !_isActivePeriod() || !_isLevelOnClock()) {
            return false;
        }
        const startInSeconds = streamInfo.start;
        const timeInSeconds = playbackController.getTime();
        if (!(timeInSeconds < startInSeconds - MEDIA_END_TOLERANCE_IN_SECONDS)) {
            return false;
        }
        // The element's ranges, not this stream's: the element stands where the first of its media types runs out, and
        // a hole in another type's media before the period's start holds it as one in this stream's would.
        const ranges = _getElementRanges();
        const range = _getRangeAt(ranges, timeInSeconds);
        if (range && range.end >= startInSeconds - MEDIA_END_TOLERANCE_IN_SECONDS) {
            return false;
        }
        // An element that has not moved since the last look stands, whatever its ranges say.
        const leftInSeconds = range ? range.end - timeInSeconds : 0;
        if (leftInSeconds > PERIOD_HOLE_EDGE_IN_SECONDS && timeInSeconds !== periodStartWaitedAt) {
            const rate = playbackController.getPlaybackRate ? playbackController.getPlaybackRate() : 1;
            periodStartWaitedAt = timeInSeconds;
            periodStartTimer = setTimeout(playFromPeriodStart, leftInSeconds * 1000 / (rate > 0 ? rate : 1));
            return true;
        }
        periodStartWaitedAt = NaN;
        const toInSeconds = _getPeriodStartTarget(ranges, startInSeconds);
        logger.info('The period began with the element short of it, at ' + timeInSeconds.toFixed(3) +
            ', putting it at ' + toInSeconds.toFixed(3));
        playbackController.seek(toInSeconds, false, true);
        return true;
    }

    // The element's buffered ranges (DodgeHandler.getElementBufferedRanges).
    function _getElementRanges() {
        const dodgeHandler = context._dodgeHandler;
        return dodgeHandler && dodgeHandler.getElementBufferedRanges ? dodgeHandler.getElementBufferedRanges() : null;
    }

    // The range of `ranges` holding `timeInSeconds`, joined to the ranges that follow it without a gap; null where
    // none holds it.
    function _getRangeAt(ranges, timeInSeconds) {
        for (let i = 0; ranges && i < ranges.length; i++) {
            if (timeInSeconds >= ranges.start(i) && timeInSeconds < ranges.end(i)) {
                let endInSeconds = ranges.end(i);
                for (let j = i + 1; j < ranges.length && ranges.start(j) <= endInSeconds; j++) {
                    endInSeconds = Math.max(endInSeconds, ranges.end(j));
                }
                return { start: ranges.start(i), end: endInSeconds };
            }
        }
        return null;
    }

    // The period's start, or the element's first media where that begins within smallGapLimit after the start.
    function _getPeriodStartTarget(ranges, startInSeconds) {
        const limitInSeconds = settings.get().streaming.gaps.smallGapLimit;
        for (let i = 0; ranges && i < ranges.length; i++) {
            if (ranges.end(i) > startInSeconds + MEDIA_END_TOLERANCE_IN_SECONDS) {
                const rangeStartInSeconds = ranges.start(i);
                return rangeStartInSeconds > startInSeconds && rangeStartInSeconds - startInSeconds <= limitInSeconds ?
                    rangeStartInSeconds : startInSeconds;
            }
        }
        return startInSeconds;
    }

    /**
     * Whether this stream is a defended period's whose start the real playhead, at `time`, has not reached: one that
     * loads while the period before it plays, or one that has begun to play while the element is still short of it
     * (playFromPeriodStart). What lies at the playhead is the earlier period's media, which ends short of the
     * period's start in a member whose earlier period is shorter than its set's and declared at the set's length:
     * measured from there, the level of the period that loads would have its requests go out early, and its end,
     * told to the playhead clock, would hold the clock until the element moved.
     */
    function _isAheadOfPlayhead(time) {
        return !!streamInfo && streamInfo.index > 0 && time < streamInfo.start - MEDIA_END_TOLERANCE_IN_SECONDS &&
            _isLevelOnClock();
    }

    // Where this stream's own media ends, from its period's start: the start where nothing is buffered there, and
    // before the stream's first release, since what is buffered at the start then is the earlier period's media. Its
    // last audio frame can end a few milliseconds past the start, where the append window lets it, and a member whose
    // earlier period is shorter than its set's has its padding there instead: counted, the period's level before its
    // first segment read about 10 ms apart in audio between such a member and the others.
    function _getOwnMediaEndInSeconds(tolerance) {
        if (isBeforeFirstRelease) {
            return streamInfo.start;
        }
        const range = parent.getRangeAt ? parent.getRangeAt(streamInfo.start, tolerance) : null;
        return range ? Math.max(range.end, streamInfo.start) : streamInfo.start;
    }

    /**
     * Whether this stream's period is the one that plays. A source's next period
     * loads while the one before it plays, into the same SourceBuffers, so the
     * media at the playhead is the earlier period's; reported by the next period's
     * stream, its end left out the earlier period's mock buffer, and with it the
     * trailing credit of a member whose earlier period is shorter than the set's,
     * where the clock would stop. StreamProcessor gives BufferController no stream
     * controller, so it is PlaybackController's.
     */
    function _isActivePeriod() {
        const streamController = playbackController && playbackController.getStreamController ?
            playbackController.getStreamController() : null;
        const activeStreamInfo = streamController && streamController.getActiveStreamInfo ?
            streamController.getActiveStreamInfo() : null;
        return !activeStreamInfo || !streamInfo || activeStreamInfo.id === streamInfo.id;
    }

    /**
     * The buffered range at the element, holes up to `tolerance` bridged as the gap controller bridges them, or null.
     * dash.js's getRangeAt also takes a range whose start lies within the tolerance of the time where the range ends
     * before it: the media of a short last segment, its start within smallGapLimit of an element a seek put a quarter
     * of a second past its end. That media ends before the element, as longer media does (_getMediaEndBefore).
     * @param {number} timeInSeconds
     * @param {number} tolerance
     * @returns {object|null}
     */
    function _getRangeAtElement(timeInSeconds, tolerance) {
        const range = parent.getRangeAt(timeInSeconds, tolerance);
        return range && range.end >= timeInSeconds ? range : null;
    }

    // Where the media the plan resumed for after a switch that replaced the buffer ends, once some of it is in, and
    // its nominal start until then, and while the clear is under way.
    function _getResumedMediaEndInSeconds(tolerance) {
        const resumed = isReplacementClearPending ? null : _getRangeAtElement(nominalBaseInSeconds, tolerance);
        return resumed ? resumed.end : nominalBaseInSeconds;
    }

    /**
     * Where this stream's media ends when the real playhead is not in it: the end
     * of the last buffered range before the playhead, or NaN when there is none.
     * Some browsers (e.g., Chrome) play on with the sound after the video
     * runs out, and in the trailing phase the credit holds a stall off, so the
     * real playhead can pass the end of a media type's media; reported at the
     * playhead, that type's end ran on with the sound.
     */
    function _getMediaEndBefore(playheadInSeconds) {
        const sink = parent.getBuffer ? parent.getBuffer() : null;
        const ranges = sink && sink.getAllBufferRanges ? sink.getAllBufferRanges() : null;
        let endInSeconds = -Infinity;
        for (let i = 0; ranges && i < ranges.length; i++) {
            if (ranges.end(i) <= playheadInSeconds) {
                endInSeconds = Math.max(endInSeconds, ranges.end(i));
            }
        }
        return endInSeconds > -Infinity ? endInSeconds : NaN;
    }

    // The start of the segment, or of the trailing index past the content, that holds `time`, at the duration the MPD
    // declares (DodgeDashHandlerOverride._getNominalIndex): where a resume for it begins in every member.
    function _getNominalStartInSeconds(time) {
        const duration = _getNominalDurationInSeconds();
        const periodStartInSeconds = streamInfo && streamInfo.start > 0 ? streamInfo.start : 0;
        if (!(duration > 0)) {
            return time;
        }
        return periodStartInSeconds + Math.floor((time - periodStartInSeconds) / duration + 1e-9) * duration;
    }

    // The nominal start of the segment or trailing index the plan resumed for after the buffer was cleared, `time`
    // being where the playhead clock stands: after a seek of the viewer's, the one getSeekResumeIndex names, which is
    // the one before the target's where the target lies just past a segment's nominal start, and after a
    // switch that replaced the buffer, the one that holds the clock.
    function _getResumeStartInSeconds(time) {
        const duration = _getNominalDurationInSeconds();
        const periodStartInSeconds = streamInfo && streamInfo.start > 0 ? streamInfo.start : 0;
        if (!isClearedForSeek || !(duration > 0)) {
            return _getNominalStartInSeconds(time);
        }
        return periodStartInSeconds + getSeekResumeIndex(time, periodStartInSeconds, duration) * duration;
    }

    // A segment's duration as the MPD declares it, NaN where the stream has no representation yet.
    function _getNominalDurationInSeconds() {
        const representation = representationController && representationController.getCurrentRepresentation ?
            representationController.getCurrentRepresentation() : null;
        return representation ? (representation.fragmentDuration > 0 ? representation.fragmentDuration :
            representation.segmentDuration) : NaN;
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
     * A defended stream's level, rounded to the microsecond (LEVELS_PER_SECOND).
     * Each member reaches the same nominal level through sums over its own media's
     * positions, and the floating-point error differs.
     * @param {number} levelInSeconds
     * @returns {number}
     */
    function _getReportedLevelInSeconds(levelInSeconds) {
        if (!_isLevelOnClock()) {
            return _parentGetReportedLevelInSeconds.call(parent, levelInSeconds);
        }
        return Math.round(levelInSeconds * LEVELS_PER_SECOND) / LEVELS_PER_SECOND;
    }

    /**
     * Update the buffer level: tell the playhead clock where this stream's media
     * ends, keep the trailing phase's state, and let the parent compute the level
     * against the clock. The mock buffer changes only in onBufferCycleLoaded and
     * onPaddingLoaded, and goes to zero where the stream leaves the trailing phase
     * through a seek back into content.
     */
    function updateBufferLevel() {
        _keepDurationPastMedia();
        if (playbackController && dashHandler) {
            _reportBufferedEnd(playbackController.getTime());
            if (dashHandler.getIsTrailing()) {
                completionDeferred = true;
                isInTrailingPhase = true;
            } else if (isInTrailingPhase && _hasLeftTrailingPhase()) {
                // getIsTrailing() goes false when the last trailing cycle is requested, and the credit stays to the
                // plan's end: the audio scheduler's target is the video level last reported, and audio's own last
                // trailing cycles can come after video's. Only a seek out of the phase, with cycles left to request,
                // ends it.
                logger.debug('Trailing reset on buffer level update');
                _leaveTrailingPhase();
            }
            // A release credit gives way as its append adds to the buffered end, so it is synced on every report
            // while one is outstanding, not only when the mock buffer changes.
            if (releaseCredits.size > 0) {
                _syncMockBuffer();
            }
        }

        // Delegate to parent: it will compute buffer level.
        _parentUpdateBufferLevel.call(parent);
    }

    setup();

    return {
        _getLevelForBufferState,
        _getMockBufferForStalls,
        _handleAppendedError,
        _getPlayheadStallThreshold,
        _getPlayheadLag,
        _getReportedLevelInSeconds,
        _getRealBufferLengthInSeconds,
        _getRealLengthForLevelInSeconds,
        _onAppendEnded,
        _onInitFragmentLoaded,
        appendUpgrade,
        _onMediaFragmentLoaded,
        getIsBufferingCompleted,
        hasBufferAtTime,
        playFromKeptTarget,
        getAllRangesWithSafetyFactor,
        holdsStreamEnd,
        isTrailingIndexCredited,
        playToTheEnd,
        playFromPeriodStart,
        isTrailingPhaseOpen,
        reset,
        onBufferCycleLoaded,
        onPaddingLoaded,
        prepareForPlaybackSeek,
        prepareForReplacementTrackSwitch,
        prepareForForceReplacementQualitySwitch,
        setSeekTarget,
        updateBufferLevel,
    };
}

export default DodgeBufferControllerOverride;
