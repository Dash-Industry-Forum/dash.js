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
import FactoryMaker from '../../core/FactoryMaker.js';
import Debug from '../../core/Debug.js';
import Events from '../../core/events/Events.js';
import MediaPlayerEvents from '../MediaPlayerEvents.js';
import EventBus from '../../core/EventBus.js';
import Constants from '../constants/Constants.js';

const THRESHOLD_TO_STALLS = 10;
const GAP_JUMP_WAITING_TIME_OFFSET = 0.1;
const GAP_SEEK_PAST_PLAYHEAD_IN_SECONDS = 0.001;

function GapController() {
    const context = this.context;
    const eventBus = EventBus(context).getInstance();

    let instance,
        lastPlaybackTime,
        decoderRestartTime,
        settings,
        wallclockTicked,
        gapHandlerInterval,
        lastGapJumpPosition,
        playbackController,
        streamController,
        videoModel,
        jumpTimeoutHandler,
        trackSwitchByMediaType,
        logger;

    function initialize() {
        _registerEvents();
    }

    function setup() {
        logger = Debug(context).getInstance().getLogger(instance);

        reset();
    }

    function reset() {
        _stopGapHandler();
        _unregisterEvents();
        resetInitialSettings();
    }

    function resetInitialSettings() {
        gapHandlerInterval = null;
        lastGapJumpPosition = NaN;
        decoderRestartTime = NaN;
        wallclockTicked = 0;
        jumpTimeoutHandler = null;
        trackSwitchByMediaType = {};
    }

    function setConfig(config) {
        if (!config) {
            return;
        }
        if (config.settings) {
            settings = config.settings;
        }
        if (config.playbackController) {
            playbackController = config.playbackController;
        }
        if (config.streamController) {
            streamController = config.streamController;
        }
        if (config.videoModel) {
            videoModel = config.videoModel;
        }
    }

    function _registerEvents() {
        eventBus.on(Events.WALLCLOCK_TIME_UPDATED, _onWallclockTimeUpdated, this);
        eventBus.on(Events.INITIAL_STREAM_SWITCH, _onInitialStreamSwitch, this);
        eventBus.on(Events.PLAYBACK_SEEKING, _onPlaybackSeeking, this);
        eventBus.on(Events.BUFFER_REPLACEMENT_STARTED, _onBufferReplacementStarted, instance);
        eventBus.on(Events.TRACK_CHANGE_RENDERED, _onBufferReplacementEnded, instance);
        eventBus.on(MediaPlayerEvents.QUALITY_CHANGE_RENDERED, _onQualityChangeRendered, instance);
    }

    function _unregisterEvents() {
        eventBus.off(Events.WALLCLOCK_TIME_UPDATED, _onWallclockTimeUpdated, this);
        eventBus.off(Events.INITIAL_STREAM_SWITCH, _onInitialStreamSwitch, this);
        eventBus.off(Events.PLAYBACK_SEEKING, _onPlaybackSeeking, this);
        eventBus.off(Events.BUFFER_REPLACEMENT_STARTED, _onBufferReplacementStarted, instance);
        eventBus.off(Events.TRACK_CHANGE_RENDERED, _onBufferReplacementEnded, instance);
        eventBus.off(MediaPlayerEvents.QUALITY_CHANGE_RENDERED, _onQualityChangeRendered, instance);
    }

    /**
     * Clear scheduled gap jump when seeking
     * @private
     */
    function _onPlaybackSeeking() {
        if (jumpTimeoutHandler) {
            clearTimeout(jumpTimeoutHandler);
            jumpTimeoutHandler = null;
        }
        decoderRestartTime = NaN;
    }

    /**
     *  If the track was changed in the current active period and the player might aggressively replace segments the buffer will be empty for a short period of time. Avoid gap jumping at that time.
     *  We wait until the next media fragment of the target type has been appended before activating again
     * @param {object} e
     * @private
     */
    function _onBufferReplacementStarted(e) {
        try {
            if (e.streamId !== streamController.getActiveStreamInfo().id || (e.mediaType !== Constants.VIDEO && e.mediaType !== Constants.AUDIO)) {
                return;
            }

            if (e.streamId === streamController.getActiveStreamInfo().id) {
                trackSwitchByMediaType[e.mediaType] = true;
            }
        } catch (e) {
            logger.error(e);
        }
    }

    /**
     * Activate gap jumping again once segment of target type has been appended
     * @param {object} e
     * @private
     */
    function _onBufferReplacementEnded(e) {
        if (!e || !e.mediaType) {
            return;
        }

        trackSwitchByMediaType[e.mediaType] = false;
    }

    /**
     * Dodge: a quality switch that replaces the buffer brings no TRACK_CHANGE_RENDERED, and gap jumping stayed off for
     * the rest of the stream, so a stream stood at its next hole for good, which in a set's members lies at places of
     * their own. While a defense is active, the new quality rendered turns it back on.
     * @param {object} e
     * @private
     */
    function _onQualityChangeRendered(e) {
        const dodgeHandler = context._dodgeHandler;
        if (dodgeHandler && dodgeHandler.isDodgeActive && dodgeHandler.isDodgeActive()) {
            _onBufferReplacementEnded(e);
        }
    }

    /**
     * Activate the gap handler after the first stream switch
     * @private
     */
    function _onInitialStreamSwitch() {
        if (!gapHandlerInterval) {
            _startGapHandler();
        }
    }

    /**
     * Callback handler for when the wallclock time has been updated
     * @private
     */
    function _onWallclockTimeUpdated(/*e*/) {
        if (!_shouldCheckForGaps(settings.get().streaming.gaps.enableSeekFix)) {
            return;
        }

        wallclockTicked++;
        if (wallclockTicked >= THRESHOLD_TO_STALLS) {
            const currentTime = playbackController.getTime();
            if (lastPlaybackTime === currentTime) {
                _jumpGap(currentTime, true);
            } else {
                lastPlaybackTime = currentTime;
                lastGapJumpPosition = NaN;
            }
            wallclockTicked = 0;
        }
    }

    /**
     * Returns if we are supposed to check for gaps
     * @param {boolean} checkSeekingState - Usually we are not checking for gaps in the videolement is in seeking state. If this flag is set to true we check for a potential exceptions of this rule.
     * @return {boolean}
     * @private
     */
    function _shouldCheckForGaps(checkSeekingState = false) {
        if (!streamController.getActiveStream()) {
            return false;
        }
        let trackSwitchInProgress = false;
        for (const key in trackSwitchByMediaType) {
            if (trackSwitchByMediaType[key]) {
                trackSwitchInProgress = true;
                break;
            }
        }
        const shouldIgnoreSeekingState = checkSeekingState ? instance._shouldIgnoreSeekingState() : false;

        return !trackSwitchInProgress && settings.get().streaming.gaps.jumpGaps && streamController.getActiveStreamProcessors().length > 0 && (!playbackController.isSeeking() || shouldIgnoreSeekingState) && !playbackController.isPaused() && !streamController.getIsStreamSwitchInProgress() &&
            !streamController.getHasMediaOrInitialisationError();
    }

    /**
     * There are cases in which we never transition out of the seeking state and still need to jump a gap. For instance if the user seeks right before a gap and video element will not transition out of the seeking state.
     * For now limit this to period boundaries. In this case the current period is completely buffered and we are right before the end of the period.
     * Exposed in the instance object so it can be overridden by DodgeGapControllerOverride.
     * @private
     */
    function _shouldIgnoreSeekingState() {
        const activeStream = streamController.getActiveStream();
        const streamEnd = parseFloat((activeStream.getStartTime() + activeStream.getDuration()).toFixed(5))

        return playbackController.getTime() + settings.get().streaming.gaps.threshold >= streamEnd;
    }

    /**
     * Returns the index of the range object that comes after the current time
     * @param {object} ranges
     * @param {number} currentTime
     * @private
     * @return {null|number}
     */
    function _getNextRangeIndex(ranges, currentTime) {
        try {

            if (!ranges || (ranges.length <= 1 && currentTime > 0)) {
                return NaN;
            }
            let nextRangeIndex = NaN;
            let j = 0;

            while (isNaN(nextRangeIndex) && j < ranges.length) {
                const rangeEnd = j > 0 ? ranges.end(j - 1) : 0;
                if (currentTime < ranges.start(j) && rangeEnd - currentTime < settings.get().streaming.gaps.threshold) {
                    nextRangeIndex = j;
                }
                j += 1;
            }
            return nextRangeIndex;

        } catch (e) {
            return null;
        }
    }

    /**
     * Check if the currentTime exist within the buffered range
     * @param {object} ranges
     * @param {number} currentTime
     * @private
     * @return {boolean}
     */
    function _isTimeBuffered(ranges, currentTime) {
        for (let i = 0, len = ranges.length; i < len; i++) {
            if (currentTime >= ranges.start(i) && currentTime <= ranges.end(i)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Starts the interval that checks for gaps
     * @private
     */
    function _startGapHandler() {
        try {
            if (!gapHandlerInterval) {
                logger.debug('Starting the gap controller');
                gapHandlerInterval = setInterval(() => {
                    if (!_shouldCheckForGaps()) {
                        return;
                    }
                    const currentTime = playbackController.getTime();
                    _jumpGap(currentTime);

                }, settings.get().streaming.gaps.checkInterval);
            }
        } catch (e) {
        }
    }

    /**
     * Clears the gap interval handler
     * @private
     */
    function _stopGapHandler() {
        logger.debug('Stopping the gap controller');
        if (gapHandlerInterval) {
            clearInterval(gapHandlerInterval);
            gapHandlerInterval = null;
        }
    }

    /**
     * Returns whether a jump should proceed. Exposed in the instance object
     * so it can be overridden by DodgeGapControllerOverride.
     * @param {object} jump
     * @param {boolean} jump.isToNextRange - the jump goes to the buffered range after a gap, rather than to the
     * stream end or out of a stall
     * @param {number} jump.toInSeconds - where the jump goes, where it goes to the next range (NaN otherwise)
     * @param {number} jump.fromInSeconds - where the playhead is
     * @return {boolean}
     */
    function _shouldJumpGap(/*jump*/) {
        return true;
    }

    /**
     * Returns whether a gap the playhead has passed since the last seek is sought across once a
     * check finds it behind the playhead. Exposed in the instance object so it can be overridden
     * by DodgeGapControllerOverride.
     * @return {boolean}
     */
    function _shouldSeekCrossedGap() {
        return false;
    }

    /**
     * The end of a gap the playhead has passed since the last seek: the start of a buffered range
     * after the first that lies after where the playhead stood at the last seek and at or before
     * where it is now.
     * @param {object} ranges
     * @param {number} currentTime
     * @return {number} NaN when no gap was passed
     * @private
     */
    function _getCrossedGapEnd(ranges, currentTime) {
        if (!ranges || isNaN(decoderRestartTime)) {
            return NaN;
        }
        for (let i = 1; i < ranges.length; i++) {
            const start = ranges.start(i);
            if (decoderRestartTime < start && start <= currentTime) {
                return start;
            }
        }
        return NaN;
    }

    /**
     * Milliseconds to wait before jumping a gap. Exposed in the instance object
     * so it can be overridden by DodgeGapControllerOverride.
     * @param {object} gap
     * @param {number} gap.timeUntilGapEnd - media time from the playhead to the gap end
     * @param {boolean} gap.isDynamic
     * @param {number} gap.playbackRate
     * @return {number}
     */
    function _gapJumpWaitMs(gap) {
        return !gap.isDynamic ? 0 : Math.max(0, gap.timeUntilGapEnd - GAP_JUMP_WAITING_TIME_OFFSET) * 1000;
    }

    /**
     * Jump a gap
     * @param {number} currentTime
     * @param {boolean} playbackStalled
     * @private
     */
    function _jumpGap(currentTime, playbackStalled = false) {
        const gapSettings = settings.get().streaming.gaps;
        const enableStallFix = gapSettings.enableStallFix;
        const stallSeek = gapSettings.stallSeek;
        const smallGapLimit = gapSettings.smallGapLimit;
        const jumpLargeGaps = gapSettings.jumpLargeGaps;
        const seekOffset = gapSettings.seekOffset;
        const ranges = videoModel.getBufferRange();
        let nextRangeIndex;
        let seekToPosition = NaN;
        let jumpToStreamEnd = false;


        // Get the range just after current time position
        nextRangeIndex = _getNextRangeIndex(ranges, currentTime);

        if (!isNaN(nextRangeIndex)) {
            const start = ranges.start(nextRangeIndex);
            const gap = start - currentTime;
            if (gap > 0 && (gap <= smallGapLimit || jumpLargeGaps)) {
                seekToPosition = start;
            }
        }
        
        if (isNaN(decoderRestartTime)) {
            decoderRestartTime = currentTime;
        }
        const crossedGapEnd = isNaN(seekToPosition) && !jumpTimeoutHandler && instance._shouldSeekCrossedGap()
            ? _getCrossedGapEnd(ranges, currentTime)
            : NaN;
        const pastPlayheadInSeconds = currentTime + GAP_SEEK_PAST_PLAYHEAD_IN_SECONDS;
        if (!isNaN(crossedGapEnd) && instance._shouldJumpGap({
            isToNextRange: true, toInSeconds: pastPlayheadInSeconds, fromInSeconds: currentTime
        })) {
            decoderRestartTime = NaN;
            playbackController.seek(pastPlayheadInSeconds, true, true);
            logger.warn(`Seeking past a gap ending at ${crossedGapEnd}, which playback passed by ${currentTime} with no seek`);
            return;
        }

        if (!instance._shouldJumpGap({
            isToNextRange: !isNaN(seekToPosition), toInSeconds: seekToPosition, fromInSeconds: currentTime
        })) {
            return;
        }

        // Playback has stalled before period end. We seek to the end of the period
        const timeToStreamEnd = playbackController.getTimeToStreamEnd();
        if (isNaN(seekToPosition) && playbackStalled && isFinite(timeToStreamEnd) && !isNaN(timeToStreamEnd) && timeToStreamEnd < smallGapLimit) {
            seekToPosition = parseFloat(playbackController.getStreamEndTime().toFixed(5));
            jumpToStreamEnd = true;
        }

        if (enableStallFix && isNaN(seekToPosition) && playbackStalled && isNaN(nextRangeIndex) && _isTimeBuffered(ranges, currentTime)) {
            if (stallSeek === 0) {
                logger.warn(`Toggle play pause to break stall`);
                videoModel.pause();
                videoModel.play();
            } else {
                logger.warn(`Jumping ${stallSeek}s to break stall`);
                seekToPosition = currentTime + stallSeek;
            }
        }

        if (seekToPosition > 0 && lastGapJumpPosition !== seekToPosition && seekToPosition > currentTime && !jumpTimeoutHandler) {
            const timeUntilGapEnd = seekToPosition - currentTime;

            if (jumpToStreamEnd) {
                const nextStream = streamController.getStreamForTime(seekToPosition);
                const internalSeek = nextStream && !!nextStream.getPreloaded();

                logger.warn(`Jumping to end of stream because of gap from ${currentTime} to ${seekToPosition}. Gap duration: ${timeUntilGapEnd}`);
                playbackController.seek(seekToPosition + seekOffset, true, internalSeek);
            } else {
                const isDynamic = playbackController.getIsDynamic();
                const start = nextRangeIndex > 0 ? ranges.end(nextRangeIndex - 1) : currentTime;
                const timeToWait = instance._gapJumpWaitMs({
                    timeUntilGapEnd,
                    isDynamic,
                    playbackRate: videoModel.getPlaybackRate()
                });

                jumpTimeoutHandler = window.setTimeout(() => {
                    // Where playback plays into holes (_shouldSeekCrossedGap), a wait can end with the playhead
                    // at or past the gap end (DodgeGapControllerOverride._gapJumpWaitMs). A seek to where the
                    // playhead already is goes nowhere, and some browsers' video decoders wait at a hole
                    // until something seeks and would then stay there.
                    const fromInSeconds = playbackController.getTime();
                    const toInSeconds = instance._shouldSeekCrossedGap() ?
                        Math.max(seekToPosition + seekOffset, fromInSeconds + GAP_SEEK_PAST_PLAYHEAD_IN_SECONDS) :
                        seekToPosition + seekOffset;
                    // Dodge can end playback while the jump waits.
                    if (!instance._shouldJumpGap({ isToNextRange: true, toInSeconds, fromInSeconds })) {
                        jumpTimeoutHandler = null;
                        return;
                    }
                    playbackController.seek(toInSeconds, true, true);
                    decoderRestartTime = NaN;
                    const activeStream = streamController.getActiveStream();
                    if (activeStream) {
                        logger.warn(`Jumping gap occuring in period ${activeStream.getStreamId()} starting at ${start} and ending at ${seekToPosition}. Jumping by: ${(seekToPosition + seekOffset) - start}`);
                    }
                    jumpTimeoutHandler = null;
                }, timeToWait);
            }
            lastGapJumpPosition = seekToPosition;
        }
    }

    instance = {
        reset,
        setConfig,
        initialize,
        _shouldJumpGap,
        _shouldSeekCrossedGap,
        _shouldIgnoreSeekingState,
        _gapJumpWaitMs,
    };

    setup();

    return instance;
}

GapController.__dashjs_factory_name = 'GapController';
export default FactoryMaker.getSingletonFactory(GapController);
