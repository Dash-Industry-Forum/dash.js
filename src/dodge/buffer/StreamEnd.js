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

import { getLargestBufferedEnd } from './BufferRanges.js';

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

/**
 * Where a defended stream ends, for DodgeBufferControllerOverride: its end waits for the playhead clock to get to the
 * end of the plan, and the element is then put at the end of its media, at the same moment in every member of a set.
 * Until then the media source's duration is held past the media, so no browser ends the element at a member's own
 * content. (When the player's playback, and each of its periods, may end is playback/PlaybackEnd.js's.)
 *
 * @param {Object} deps
 * @param {Object} deps.parent - The BufferController.
 * @param {function(boolean): void} deps.parentSetIsBufferingCompleted - dash.js's own setter, which fires
 *        BUFFERING_COMPLETED where the value is true.
 * @param {Object} deps.playbackController
 * @param {Object} deps.streamInfo
 * @param {Object} deps.logger
 * @param {function(): boolean} deps.isDefended
 * @param {function(): (Object|null)} deps.getPlayheadClock
 * @param {function(): boolean} deps.isBufferingCompleted - Whether the stream's buffering has completed, as
 *        everything outside BufferController sees it.
 * @param {function(): number} deps.getReportedEndInSeconds - Where the stream last told the playhead clock its media
 *        and mock buffer end.
 * @param {function(): void} deps.markPlaybackAtPlanEnd - DodgeHandler's record that the element is put at the end.
 * @returns {Object}
 */
export function createStreamEnd(deps) {
    const {
        parent,
        parentSetIsBufferingCompleted,
        playbackController,
        streamInfo,
        logger,
        isDefended,
        getPlayheadClock,
        isBufferingCompleted,
        getReportedEndInSeconds,
        markPlaybackAtPlanEnd
    } = deps;

    // the timer that looks again whether the playhead clock has got to the end of the plan (holdsStreamEnd).
    let planEndTimer = null;

    function reset() {
        clearTimeout(planEndTimer);
        planEndTimer = null;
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
        const playheadClock = getPlayheadClock();
        if (!playheadClock || !isBufferingCompleted() || (streamInfo && streamInfo.isLast === false)) {
            return NaN;
        }
        const nowInSeconds = Date.now() / 1000;
        if (isNaN(getReportedEndInSeconds()) || isNaN(playheadClock.getTime(nowInSeconds))) {
            return Infinity;
        }
        return playheadClock.getSecondsToStop(getReportedEndInSeconds(), nowInSeconds);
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
            parentSetIsBufferingCompleted(true);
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
     *   until then (keepDurationPastMedia), and the end of the media source brings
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
            endInSeconds = getLargestBufferedEnd(mediaSource) + END_SEEK_PAST_MEDIA_IN_SECONDS;
        } else if (_holdsNoMediaToEnd(mediaSource)) {
            const mediaEndInSeconds = getLargestBufferedEnd(mediaSource);
            endInSeconds = isNaN(mediaEndInSeconds) ? mediaSource.duration :
                mediaEndInSeconds + END_SEEK_PAST_MEDIA_IN_SECONDS;
            isEndedHere = true;
        }
        if (isNaN(endInSeconds)) {
            return;
        }
        markPlaybackAtPlanEnd();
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
    function keepDurationPastMedia() {
        if (!isDefended()) {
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

    return {
        holdsStreamEnd,
        keepDurationPastMedia,
        playToTheEnd,
        reset
    };
}
