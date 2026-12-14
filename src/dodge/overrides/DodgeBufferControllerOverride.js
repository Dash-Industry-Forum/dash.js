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

import { getDodgeDebug } from '../utils/PlayerServices.js';
import { createStreamEnd } from '../buffer/StreamEnd.js';
import { createSegmentAppender } from '../buffer/SegmentAppender.js';
import { getNominalDurationInSeconds, getNominalIndex, getSeekResumeIndex } from '../plan/NominalTime.js';
import {
    getBufferedRanges,
    getJoinedRangeAt,
    getLastRange,
    getNextRangeStart,
    getRangeEndBefore,
    toRangePairs
} from '../buffer/BufferRanges.js';
import Constants from '../../streaming/constants/Constants.js';
import { HTTPRequest } from '../../streaming/vo/metrics/HTTPRequest.js';

// How finely a defended stream's level is reported: a level is the plan's nominal durations ahead of the playhead
// clock, which each member reaches through sums over its own media's positions, whose floating-point error differs.
const LEVELS_PER_SECOND = 1e6;

// A defended stream's playhead stalls with this much real media left.
const PLAYHEAD_STALL_THRESHOLD_IN_SECONDS = 1;

// A real playhead this close to the end of the media is there (the element's times carry rounding).
const MEDIA_END_TOLERANCE_IN_SECONDS = 0.001;

// An element this close to the end of the media it plays stands there: it is put at the next period's start.
const PERIOD_HOLE_EDGE_IN_SECONDS = 0.05;

/**
 * Dodge override for BufferController: the level a defended stream reports, and what decides it (the mock buffer,
 * the playhead clock, seeks and switches that clear the buffer, the trailing phase and when buffering completes).
 *
 * The mock buffer, which the parent adds to the level it reports (setMockBuffer),
 * has two parts:
 *  - the duration variance: onBufferCycleLoaded adds (segmentDuration - actualDuration)
 *    for each released segment, so the level follows the plan's nominal durations,
 *    not the segments' own. It is negative where a segment is longer than the MPD
 *    duration.
 *  - the trailing credit: onPaddingLoaded credits segmentDuration once for each
 *    trailing index a trailing buffer directive releases, the time past the end of
 *    the content that the trailing padding stands for.
 *
 * Beside it, a segment a buffer directive releases is credited its nominal duration
 * from its release until its append ends: the level counts it from the response, as
 * the scheduler's tick after the response does, not from the end of an
 * append, which takes each member of a set its own time. As the append adds to the
 * buffered end the credit gives way by as much, since a browser may report the
 * segment buffered before the append has ended, and once it ends the variance
 * above takes the rest of its place.
 *
 * The playhead a defended stream's level is measured against is the one a
 * player without holes would have (playback/PlayheadClock.js), not the real one: a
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
 * How segments go into the SourceBuffer (one at a time, quality overrides, holes
 * closed, upgrades, no room) is buffer/SegmentAppender.js's.
 */
function DodgeBufferControllerOverride(config) {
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
        // the mock buffer: the duration variance the released segments banked and the trailing credit, summed in the
        // order they came, less what upgrades added to the buffered end.
        mockBufferInSeconds,
        // trailing index -> the nominal duration its buffer directive credited in this trailing phase: a switch can
        // request one again.
        trailingCredits,
        // the trailing phase has begun; it ends where the stream leaves it through a seek back into content.
        isInTrailingPhase,
        // the mock buffer when the buffer was last cleared, the variance banked for the media cleared: until the next
        // release sets the variance from where its own media ends, what the mock buffer holds past it is trailing
        // credit the plan has brought since. null while the variance describes the media buffered.
        staleMockBufferInSeconds,
        // how segments go into the SourceBuffer (buffer/SegmentAppender.js).
        appender,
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
        // released segments whose append has not ended, by the request that fetched each: its nominal duration
        // and, once its append has begun, the buffered end it began from.
        releaseCredits,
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
        // where the stream ends (buffer/StreamEnd.js).
        streamEnd,
        // the timer that puts the element at the start of this stream's period once the media before it has played
        // (playFromPeriodStart), and where the element stood when it was set.
        periodStartTimer,
        periodStartWaitedAt,
        // the highest the playhead clock has stood at a seek of the viewer's since this stream's buffer was last
        // cleared whole (hasBufferAtTime).
        highestSeekFromInSeconds;

    function setup() {
        logger = debug.getLogger({ __dashjs_factory_name: 'DodgeBufferControllerOverride' });
        mockBufferInSeconds = 0;
        trailingCredits = new Map();
        isInTrailingPhase = false;
        staleMockBufferInSeconds = null;
        appender = createSegmentAppender({
            parent,
            parentAppendInit: (e) => _parentOnInitFragmentLoaded.call(parent, e),
            capabilities,
            settings,
            playbackController,
            type,
            logger,
            isDefended: _isDefended,
            getPlayheadClock: _getPlayheadClock,
            getNominalDurationInSeconds: _getNominalDurationInSeconds,
            getNominalStartInSeconds: _getNominalStartInSeconds,
            onReleaseAppendBegin: _beginReleaseAppend,
            onUpgradeAppended: _takeOutUpgrade,
            setLastInitializedRepresentation: _setLastInitializedRepresentation
        });
        completionDeferred = false;
        homeInitRepresentationId = null;
        completionReleased = false;
        completionHeld = false;
        releaseCredits = new Map();
        isClearedForSeek = false;
        isReplacementTargetPending = false;
        isAwaitingResumedMedia = false;
        isReplacementClearPending = false;
        nominalBaseInSeconds = NaN;
        isBeforeFirstRelease = true;
        reportedEndInSeconds = NaN;
        streamEnd = createStreamEnd({
            parent,
            parentSetIsBufferingCompleted: (value) => _parentSetIsBufferingCompleted.call(parent, value),
            playbackController,
            streamInfo,
            logger,
            isDefended: _isDefended,
            getPlayheadClock: _getPlayheadClock,
            isBufferingCompleted: getIsBufferingCompleted,
            getReportedEndInSeconds: () => reportedEndInSeconds,
            markPlaybackAtPlanEnd: () => context._dodgeHandler.markPlaybackAtPlanEnd()
        });
        periodStartTimer = null;
        periodStartWaitedAt = NaN;
        highestSeekFromInSeconds = NaN;
    }

    function reset(errored, keepBuffers) {
        mockBufferInSeconds = 0;
        trailingCredits.clear();
        isInTrailingPhase = false;
        staleMockBufferInSeconds = null;
        appender.reset();
        completionDeferred = false;
        homeInitRepresentationId = null;
        completionReleased = false;
        completionHeld = false;
        releaseCredits.clear();
        isClearedForSeek = false;
        isReplacementTargetPending = false;
        isAwaitingResumedMedia = false;
        isReplacementClearPending = false;
        nominalBaseInSeconds = NaN;
        isBeforeFirstRelease = true;
        reportedEndInSeconds = NaN;
        streamEnd.reset();
        clearTimeout(periodStartTimer);
        periodStartTimer = null;
        periodStartWaitedAt = NaN;
        highestSeekFromInSeconds = NaN;
        _parentReset.call(parent, errored, keepBuffers);
    }

    /**
     * A seek to where nothing is buffered: StreamProcessor calls this only
     * then, and dash.js clears the buffer around the target. The variance
     * banked so far is where the media cleared ended against where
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
     * cycle would never be requested.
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
        const generation = appender.getGeneration();
        return Promise.resolve(cleared).then((result) => {
            if (generation === appender.getGeneration()) {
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
     * the member's own holes and stalls can have put more than a segment ahead of the real playhead, and the element
     * would stand where nothing is buffered for good. The target is the clock where the clock is ahead, so the
     * element is moved to the resumed media, as it is within a segment.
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
        appender.cut();
        isClearedForSeek = isForSeek;
        nominalBaseInSeconds = NaN;
        releaseCredits.clear();
        if (isInTrailingPhase || completionReleased) {
            _leaveTrailingPhase();
            completionReleased = false;
        }
        staleMockBufferInSeconds = mockBufferInSeconds;
        _syncMockBuffer();
    }

    // The mock buffer the level's nominal end counts: all of it but, until the first release after a seek to where
    // nothing was buffered, the variance banked for the media the seek cleared. Trailing credit the plan brings in
    // the meantime counts: a seek into the trailing padding of an earlier period shorter than its set's, declared at
    // the set's length, resumes the plan in that padding, and no release of content comes before the period's end.
    function _getCountedMockBufferInSeconds() {
        return staleMockBufferInSeconds === null ? mockBufferInSeconds :
            mockBufferInSeconds - staleMockBufferInSeconds;
    }

    function _getTrailingCreditInSeconds() {
        let creditInSeconds = 0;
        trailingCredits.forEach((durationInSeconds) => {
            creditInSeconds += durationInSeconds;
        });
        return creditInSeconds;
    }

    // The stream leaves the trailing phase: the credit for padding past the content's end goes, with the trailing
    // indices it was given for, so that the plan's padding credits them anew when it reaches them again. The variance
    // the content's segments banked stays: a switch that resumes in the content leaves the phase with the buffer
    // kept, and with the variance gone the level, and where the plan ends, would be off by it against a set-mate that
    // never trailed there. After a seek that clears the buffer the next release sets the variance afresh, and until
    // then the variance of the media the seek took out counts for nothing (staleMockBufferInSeconds).
    function _leaveTrailingPhase() {
        mockBufferInSeconds -= _getTrailingCreditInSeconds();
        trailingCredits.clear();
        isInTrailingPhase = false;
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
        if (dashHandler && dashHandler.getIsTrailing()) {
            return false;
        }
        if (completionDeferred || completionHeld) {
            return false;
        }
        const completed = _parentGetIsBufferingCompleted.call(parent);
        if (completed && dashHandler && dashHandler.hasUnrequestedCycles()) {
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
     * segment's end, Chrome's decoder could stop for good after an underflow.
     * Not where the media ahead ends at a gap wider than smallGapLimit that more media
     * follows: dash.js's gap controller jumps that only from within gaps.threshold of it,
     * and its seek restarts the decoder anyway.
     * @param {number} stallThreshold
     * @return {number}
     */
    function _getPlayheadStallThreshold(stallThreshold) {
        const isDefended = _isDefended();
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
        const ranges = toRangePairs(getBufferedRanges(parent));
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
     * reads, measured against the playhead clock, so they change at the same point of
     * the plan in every member of a set. Decided from real media, as the playhead's stall is,
     * they would follow each member's own segment lengths, and so would ABR's decisions.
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
        if (dashHandler && dashHandler.getIsTrailing()) {
            return true;
        }
        return !!(completionDeferred || completionReleased);
    }

    // The stream has left the trailing phase through a seek back into content: the handler is not trailing and
    // has cycles to request. After the last trailing cycle is requested it is not trailing either, with
    // nothing left.
    function _hasLeftTrailingPhase() {
        return !!dashHandler && !dashHandler.getIsTrailing() && !!dashHandler.hasUnrequestedCycles();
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
        // period's loading, would come later in a member that trails. The parent's look is made here instead, once
        // the appends under way have ended.
        const generation = appender.getGeneration();
        appender.afterQueuedAppends(() => {
            if (generation === appender.getGeneration() && !completionDeferred && dashHandler &&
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
        if (!completionHeld || !dashHandler || dashHandler.hasUnrequestedCycles() || dashHandler.getIsTrailing()) {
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
        if (appender.isCutRelease(e.request)) {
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
     * Called once a released segment's append has ended (_onAppendEnded). Adds
     * the difference between its nominal and its actual duration to the duration
     * variance, which is negative where a segment is longer than segmentDuration;
     * the first release after a clear sets the variance afresh instead.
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
        // The trailing phase begins when the last content cycle is requested, so the last segment's
        // append can end in it: that adds the segment's variance to what the phase carries. Only a content
        // cycle requested after a seek out of the phase leaves it.
        if (_hasLeftTrailingPhase()) {
            completionReleased = false;
            if (isInTrailingPhase) {
                logger.debug('Trailing reset on buffer cycle loaded');
                _leaveTrailingPhase();
            }
        }

        // Trailing padding credited before this append ended stays credited: which of the two comes first is each
        // member's own timing.
        const rebasedInSeconds = staleMockBufferInSeconds !== null || isBeforeFirstRelease ?
            _getVarianceFromEnd(e.request) : NaN;
        staleMockBufferInSeconds = null;
        isBeforeFirstRelease = false;
        if (isNaN(rebasedInSeconds)) {
            mockBufferInSeconds += e.representation.segmentDuration - e.actualDuration;
        } else {
            mockBufferInSeconds = rebasedInSeconds + _getTrailingCreditInSeconds();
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
        const isDefended = _isDefended();
        if (isDefended && _isBeyondKeptMedia(time)) {
            return false;
        }
        if (isDefended && _isFollowedByLoadingPeriod()) {
            return false;
        }
        if (isDefended && _isPastFinishedPlan(time)) {
            return true;
        }
        if (isDefended && gaps.jumpGaps && !_hasMediaBefore(time) &&
                time < _getNominalStartOfFirstMedia()) {
            return false;
        }
        if (isDefended) {
            const toleranceInSeconds = gaps.jumpGaps ? gaps.smallGapLimit : 0;
            const last = getLastRange(getBufferedRanges(parent), toleranceInSeconds);
            if (last && time >= last.start) {
                return time < appender.bridgeUpgrade(last.end, toleranceInSeconds) + _getReleaseCreditInSeconds() +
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
        if (!isDefended || !gaps.jumpGaps) {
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
        const isDefended = _isDefended();
        if (!isDefended || !playbackController || !_isAudioOrVideo()) {
            return;
        }
        // dash.js's own setSeekTarget: through `parent`, FactoryMaker's merge reaches this override's, which takes a
        // target for a switch's that replaced the buffer while one is pending.
        _parentSetSeekTarget.call(parent, NaN);
        if (parent.getRangeAt(timeInSeconds, 0)) {
            return;
        }
        const startInSeconds = getNextRangeStart(getBufferedRanges(parent), timeInSeconds);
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
        return type === Constants.AUDIO || type === Constants.VIDEO;
    }

    // Whether `time` lies at the end of a plan that has gone out in full, or past it (DashHandler).
    function _isPastFinishedPlan(time) {
        const representation = _getCurrentRepresentation();
        return !!dashHandler && dashHandler.isPastFinishedPlan(representation, time);
    }

    // Whether media is buffered that ends at or before `time`.
    function _hasMediaBefore(time) {
        const ranges = getBufferedRanges(parent);
        return !!ranges && ranges.length > 0 && ranges.end(0) <= time;
    }

    // The nominal start of the segment whose media is the first buffered after `time`: the next range's start, rounded
    // to the representation's segments, a few frames either side of which a member's own encoding puts it. NaN with
    // no such range or no segment duration.
    function _getNominalStartOfNextMedia(time) {
        return _getNominalStartOfMediaAt(getNextRangeStart(getBufferedRanges(parent), time));
    }

    // The nominal start of the segment whose media is the first buffered: NaN with nothing buffered.
    function _getNominalStartOfFirstMedia() {
        const ranges = getBufferedRanges(parent);
        return _getNominalStartOfMediaAt(ranges && ranges.length > 0 ? ranges.start(0) : NaN);
    }

    // The nominal start of the segment whose media starts at `startInSeconds`.
    function _getNominalStartOfMediaAt(startInSeconds) {
        const duration = _getNominalDurationInSeconds();
        const periodStartInSeconds = _getPeriodStartInSeconds();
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
        const seekFromInSeconds = dodgeHandler ? dodgeHandler.getViewerSeekFrom() : NaN;
        // Asked more than once at one seek, so only ever raised: the same answer each time.
        if (isNaN(highestSeekFromInSeconds) || seekFromInSeconds > highestSeekFromInSeconds) {
            highestSeekFromInSeconds = seekFromInSeconds;
        }
        const representation = _getCurrentRepresentation();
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
        if (!streamInfo || streamInfo.isLast !== false || !dashHandler) {
            return false;
        }
        const representation = _getCurrentRepresentation();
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
        const isDefended = _isDefended();
        if (!isDefended) {
            return _parentGetAllRangesWithSafetyFactor.call(parent, seekTime);
        }
        highestSeekFromInSeconds = NaN;
        return _parentGetAllRangesWithSafetyFactor.call(parent, NaN);
    }

    /**
     * The variance of a released segment's media that ends its buffered range,
     * holes the gap controller jumps counted as buffered: its nominal end less
     * the range's end. NaN when the segment does not end the range, behind
     * media kept through a seek, whose variance the mock buffer still holds.
     */
    function _getVarianceFromEnd(request) {
        if (!request || isNaN(request.startTime) || !(request.duration > 0)) {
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
        return trailingCredits.has(trailingIndex);
    }

    /**
     * Called when a padding cycle's response is in. Credits a trailing buffer
     * directive's trailing index; a padding cycle of the content after a seek out
     * of the trailing phase leaves the phase.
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

        if (e.buffer && e.trailingIndex >= 0 && !trailingCredits.has(e.trailingIndex)) {
            trailingCredits.set(e.trailingIndex, e.representation.segmentDuration);
            mockBufferInSeconds += e.representation.segmentDuration;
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
                dashHandler && !dashHandler.getIsTrailing()) {
            _releaseBufferingCompleted();
        }
    }

    /**
     * An init segment, cached for quality overrides and appended unless it is an alternate representation's
     * (buffer/SegmentAppender.js). A home init segment can lift the completion a switch's old representation deferred
     * (_onHomeInit).
     * @param {Object} e
     * @returns {Promise|undefined}
     */
    function _onInitFragmentLoaded(e) {
        const chunk = e.chunk;
        if (chunk && chunk.representation && !chunk.homeRepresentationId) {
            _onHomeInit(chunk.representation.id);
        }
        return appender.appendInitSegment(e);
    }

    /**
     * A home init segment for another representation, outside the trailing phase, lifts the completion deferred for
     * the trailing padding of the representation before. Which padding trails at the end of a plan is the
     * representation's: a member's own segment can be the last request of the final cycle group at one representation
     * and not at another. A deferral that plan set and a seek left in place waits for trailing padding the plan of the
     * new representation may not have, and the member's playback would never end; where it has some, its trailing
     * phase defers the completion again.
     * @param {string} representationId
     */
    function _onHomeInit(representationId) {
        if (homeInitRepresentationId !== null && representationId !== homeInitRepresentationId && completionDeferred &&
                dashHandler && !dashHandler.getIsTrailing()) {
            logger.debug('Lifting the completion deferred for the trailing padding of ' + homeInitRepresentationId +
                ', which the switch to ' + representationId + ' leaves unfetched');
            completionDeferred = false;
        }
        homeInitRepresentationId = representationId;
    }

    /**
     * A released segment: counted in the level from now (_creditRelease) and appended in release order
     * (buffer/SegmentAppender.js). A release whose append ended without onBufferCycleLoaded (it failed, stalled or
     * measured nothing) gives its credit back.
     * @param {Object} e
     * @returns {Promise}
     */
    function _onMediaFragmentLoaded(e) {
        _creditRelease(e);
        return appender.appendRelease(e, () => _endReleaseCredit(e.request));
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
        if (!_isDefended() || !request ||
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
    // segment has gone in (_getOwnMediaEndInSeconds). Measured against the SourceBuffer's end there, the credit would
    // give way as the period's first segment goes in while its own media still counts none, and, with a hole after
    // the earlier period's media, by the hole too: the level would dip in a member whose append is under way at a
    // tick and not in a set-mate whose append has ended.
    function _getCountedEndInSeconds() {
        const timeInSeconds = playbackController ? playbackController.getTime() : NaN;
        if (_isAheadOfPlayhead(timeInSeconds)) {
            const gaps = settings.get().streaming.gaps;
            return _getOwnMediaEndInSeconds(gaps.jumpGaps ? gaps.smallGapLimit : NaN);
        }
        return _getBufferedEndInSeconds();
    }

    // With nothing buffered, after a seek that cleared the buffer, where the level counts the media from: the nominal
    // start the plan resumed for (_reportBufferedEnd). Counted from 0, a release's credit would fall by the whole of
    // its media's position once its append's first frames are in, and the clock would stand until the append ends.
    function _getBufferedEndInSeconds() {
        const ranges = getBufferedRanges(parent);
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
     * An append ended in an error: a QuotaExceededError of a defended stream's release is the appender's to answer
     * (buffer/SegmentAppender.js), every other error dash.js's.
     * @param {Object} e - BufferController's append result, with its error.
     */
    function _handleAppendedError(e) {
        if (!appender.takesAppendedError(e)) {
            _parentHandleAppendedError.call(parent, e);
        }
    }

    // A better copy of a segment has gone in: what it added to where the buffer at the playhead ends comes out of the
    // mock buffer, so the level, and the plan's timing, stay as they were.
    function _takeOutUpgrade(addedInSeconds) {
        mockBufferInSeconds -= addedInSeconds;
        _syncMockBuffer();
        updateBufferLevel();
    }

    /**
     * Real buffered seconds ahead of `time` for the parent's level and stall level, the hole a better copy's append
     * leaves bridged while it is under way (SegmentAppender.js, bridgeUpgrade).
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
        if (!appender.hasUpgradeInFlight()) {
            return lengthInSeconds;
        }
        return Math.max(lengthInSeconds, appender.bridgeUpgrade(time + lengthInSeconds, tolerance) - time);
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
        if (!_getPlayheadClock() || !_isActivePeriod() || _isAheadOfPlayhead(time)) {
            return realLengthInSeconds;
        }
        const range = _getRangeAtElement(time, tolerance);
        if (isAwaitingResumedMedia && !isNaN(nominalBaseInSeconds) && !_isInResumedMedia(range)) {
            return _getResumedMediaEndInSeconds(tolerance) - time;
        }
        if (range) {
            return realLengthInSeconds;
        }
        const mediaEndInSeconds = getRangeEndBefore(getBufferedRanges(parent), time);
        if (!isNaN(mediaEndInSeconds)) {
            return appender.bridgeUpgrade(mediaEndInSeconds, tolerance) - time;
        }
        return isNaN(nominalBaseInSeconds) ? realLengthInSeconds : nominalBaseInSeconds - time;
    }

    /**
     * Record which representation the SourceBuffer is initialized for.
     *
     * @param {string} representationId - Representation to record.
     */
    function _setLastInitializedRepresentation(representationId) {
        const dodgeHandler = context._dodgeHandler;
        if (dodgeHandler) {
            // This stream's: a multi-period presentation loads its next period while the one before it plays.
            dodgeHandler.setLastInitializedRepresentation(type, representationId,
                streamInfo ? streamInfo.id : undefined);
        }
    }

    function _syncMockBuffer() {
        _parentSetMockBuffer.call(parent, _getCountedMockBufferInSeconds() + _getReleaseCreditInSeconds());
    }

    // The shared playhead clock (playback/PlayheadClock.js), for defended
    // streams only; null otherwise.
    function _getPlayheadClock() {
        const dodgeHandler = context._dodgeHandler;
        if (!_isDefended()) {
            return null;
        }
        return dodgeHandler ? dodgeHandler.getPlayheadClock() : null;
    }

    // Whether this stream's level is measured against the playhead clock. The handler knows the stream is defended
    // from its first request; a stream that starts during playback, the next period's, can report a level before it,
    // which is measured against the clock as well where the representation the stream processor selected is defended
    // (DodgeHandler.isDefendedRepresentation). Only the level: the stream tells the clock where its buffer ends from
    // its first request on.
    function _isLevelOnClock() {
        return _isDefended() || _isSelectedRepresentationDefended();
    }

    // Whether a defense covers the representation the stream processor selected
    // (DodgeHandler.isDefendedRepresentation).
    function _isSelectedRepresentationDefended() {
        const dodgeHandler = context._dodgeHandler;
        return !!dodgeHandler && dodgeHandler.isDefendedRepresentation(_getCurrentRepresentation());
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
        const playheadClock = _isLevelOnClock() && dodgeHandler ? dodgeHandler.getPlayheadClock() : null;
        const simulatedInSeconds = playheadClock ? playheadClock.getTime(Date.now() / 1000, playheadInSeconds) : NaN;
        // With no element yet (preload()), there is no time to measure from: the parent measures from the target.
        if (!isNaN(simulatedInSeconds) || typeof playheadInSeconds !== 'number' || !isFinite(playheadInSeconds)) {
            return isNaN(simulatedInSeconds) ? playheadInSeconds : simulatedInSeconds;
        }
        const startInSeconds = playheadClock ? dodgeHandler.getClockStartInSeconds() : NaN;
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
        if (!playheadClock || !_isActivePeriod()) {
            return;
        }
        const clockInSeconds = playheadClock.getTime(Date.now() / 1000, playheadInSeconds);
        const gaps = settings.get().streaming.gaps;
        // The buffered range containing the playhead, bridging holes up to
        // smallGapLimit (as the gap controller would).
        const toleranceInSeconds = gaps.jumpGaps ? gaps.smallGapLimit : NaN;
        const range = _getRangeAtElement(playheadInSeconds, toleranceInSeconds);
        let mediaEndInSeconds = range ? range.end : getRangeEndBefore(getBufferedRanges(parent), playheadInSeconds);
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
        const realEndInSeconds = appender.bridgeUpgrade(mediaEndInSeconds, toleranceInSeconds) +
            _getReleaseCreditInSeconds();
        // Until the first release after a seek to where nothing was buffered, the variance banked describes media
        // the seek cleared, and a player without holes stands at the target.
        const mockBufferInSeconds = _getCountedMockBufferInSeconds();
        reportedEndInSeconds = realEndInSeconds + mockBufferInSeconds;
        // Until then, too, or the plan's first trailing credit, what the SourceBuffer holds after a seek of the
        // viewer's is media the clear takes out, all of it (getAllRangesWithSafetyFactor), and the element can play
        // what is at the target until the clear has gone through, the clock with it, and every later request would go
        // out that much sooner: how long is the browser's, and whether there is media there the member's own
        // pruning's.
        if (isClearedForSeek && staleMockBufferInSeconds !== null && releaseCredits.size === 0 &&
                mockBufferInSeconds === 0 && !isNaN(clockInSeconds)) {
            reportedEndInSeconds = Math.min(reportedEndInSeconds, clockInSeconds);
        }
        playheadClock.setEnd(type, _getEndAcrossPeriodEnd(reportedEndInSeconds, toleranceInSeconds));
    }

    // A period other than the last ends where the clock gets to its end, and the next period's streams tell the clock
    // where their media ends once that period plays (DodgeHandler, at PERIOD_SWITCH_COMPLETED). Where this period's
    // media runs without a hole into the next period's, loaded ahead into the same SourceBuffers, the end of that range
    // would take the clock past the period's end, while a set-mate whose period is shorter than the set's, its trailing
    // padding carrying it to the period's end and a hole after its media, has the clock stand there until the switch:
    // the switch's own time apart, kept for the rest of the session. An end at the period's end or past it is the end
    // of the media from the period's end on, the next period's where it is in, in every member.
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
        const range = getJoinedRangeAt(ranges, timeInSeconds);
        if (range && range.end >= startInSeconds - MEDIA_END_TOLERANCE_IN_SECONDS) {
            return false;
        }
        // An element that has not moved since the last look stands, whatever its ranges say.
        const leftInSeconds = range ? range.end - timeInSeconds : 0;
        if (leftInSeconds > PERIOD_HOLE_EDGE_IN_SECONDS && timeInSeconds !== periodStartWaitedAt) {
            const rate = playbackController.getPlaybackRate();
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
        return dodgeHandler ? dodgeHandler.getElementBufferedRanges() : null;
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
    // first segment would differ in audio between such a member and the others.
    function _getOwnMediaEndInSeconds(tolerance) {
        if (isBeforeFirstRelease) {
            return streamInfo.start;
        }
        const range = parent.getRangeAt(streamInfo.start, tolerance);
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
        const streamController = playbackController ? playbackController.getStreamController() : null;
        const activeStreamInfo = streamController ? streamController.getActiveStreamInfo() : null;
        return !activeStreamInfo || !streamInfo || activeStreamInfo.id === streamInfo.id;
    }

    /**
     * The buffered range at the element, holes up to `tolerance` bridged as the gap controller bridges them, or null.
     * dash.js's getRangeAt also takes a range whose start lies within the tolerance of the time where the range ends
     * before it: the media of a short last segment, its start within smallGapLimit of an element a seek put a quarter
     * of a second past its end. That media ends before the element, as longer media does (getRangeEndBefore).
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

    // The start of the segment, or of the trailing index past the content, that holds `time`, at the duration the MPD
    // declares (DodgeDashHandlerOverride._getNominalIndex): where a resume for it begins in every member.
    function _getNominalStartInSeconds(time) {
        const duration = _getNominalDurationInSeconds();
        const periodStartInSeconds = _getPeriodStartInSeconds();
        if (!(duration > 0)) {
            return time;
        }
        return periodStartInSeconds + getNominalIndex(time, periodStartInSeconds, duration) * duration;
    }

    // The nominal start of the segment or trailing index the plan resumed for after the buffer was cleared, `time`
    // being where the playhead clock stands: after a seek of the viewer's, the one getSeekResumeIndex names, which is
    // the one before the target's where the target lies just past a segment's nominal start, and after a
    // switch that replaced the buffer, the one that holds the clock.
    function _getResumeStartInSeconds(time) {
        const duration = _getNominalDurationInSeconds();
        const periodStartInSeconds = _getPeriodStartInSeconds();
        if (!isClearedForSeek || !(duration > 0)) {
            return _getNominalStartInSeconds(time);
        }
        return periodStartInSeconds + getSeekResumeIndex(time, periodStartInSeconds, duration) * duration;
    }

    // A segment's duration as the MPD declares it, NaN where the stream has no representation yet.
    function _getNominalDurationInSeconds() {
        return getNominalDurationInSeconds(_getCurrentRepresentation());
    }

    // Where this stream's period starts: 0 for a stream that does not know.
    function _getPeriodStartInSeconds() {
        return streamInfo && streamInfo.start > 0 ? streamInfo.start : 0;
    }

    // The representation the stream processor has selected; null before it has one.
    function _getCurrentRepresentation() {
        return representationController ? representationController.getCurrentRepresentation() : null;
    }

    // Whether a defense covers this stream.
    function _isDefended() {
        return !!dashHandler && dashHandler.getIsDefended();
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
     * against the clock. The mock buffer changes in onBufferCycleLoaded and
     * onPaddingLoaded and as an upgrade goes in; leaving the trailing phase through
     * a seek back into content takes its trailing credit out.
     */
    function updateBufferLevel() {
        streamEnd.keepDurationPastMedia();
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
        appendUpgrade: (chunk) => appender.appendUpgrade(chunk),
        _onMediaFragmentLoaded,
        getIsBufferingCompleted,
        hasBufferAtTime,
        playFromKeptTarget,
        getAllRangesWithSafetyFactor,
        holdsStreamEnd: () => streamEnd.holdsStreamEnd(),
        isTrailingIndexCredited,
        playToTheEnd: () => streamEnd.playToTheEnd(),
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
