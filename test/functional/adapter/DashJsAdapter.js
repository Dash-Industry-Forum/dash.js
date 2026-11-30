import Constants from '../src/Constants.js';
import {getRandomNumber} from '../test/common/common.js';
import {MediaPlayer, Debug} from '../../../dist/modern/esm/dash.all.min.js';
import '../../../dist/modern/esm/dash.mss.min.js';

class DashJsAdapter {

    constructor() {
        this.player = null;
        this.videoElement = document.getElementById('video-element');
        this.ttmlRenderingDiv = document.getElementById('ttml-rendering-div');
        this.startedFragmentDownloads = [];
        this.requestedMediaEnd = {};
        this.logEvents = {};
        this.errorEvents = [];
        this.registeredEvents = new Set();
        this.triggeredEvents = new Map();
        this._onEventTriggered = this._onEventTriggered.bind(this);
        this._onFragmentLoadedHandler = this._onFragmentLoaded.bind(this);
        this._onLogEvent = this._onLogEvent.bind(this);
        this._onErrorEvent = this._onErrorEvent.bind(this);
    }

    /**
     * Initialize the player
     * @param autoplay
     */
    init(autoplay = true) {
        this._initLogEvents();
        this._createPlayerInstance();

        this.player.initialize(this.videoElement, null, autoplay);
        this.attachTtmlRenderingDiv();
        this._registerInternalEvents();
    }

    initForPreload(mpd) {
        this._initLogEvents();
        this._createPlayerInstance();
        this.player.initialize(null, mpd, true);
        this.player.updateSettings({
            streaming: {
                cacheInitSegments: true
            }
        })
    }

    _initLogEvents() {
        this.logEvents[Debug.LOG_LEVEL_NONE] = [];
        this.logEvents[Debug.LOG_LEVEL_FATAL] = [];
        this.logEvents[Debug.LOG_LEVEL_ERROR] = [];
        this.logEvents[Debug.LOG_LEVEL_WARNING] = [];
        this.logEvents[Debug.LOG_LEVEL_INFO] = [];
        this.logEvents[Debug.LOG_LEVEL_DEBUG] = [];
    }

    _createPlayerInstance() {
        this.player = MediaPlayer().create();
        this.player.updateSettings({
            debug: {
                logLevel: 3,
                dispatchEvent: true
            }
        })
    }

    attachView() {
        this.player.attachView(this.videoElement)
    }

    getLogEvents() {
        return this.logEvents;
    }

    getErrorEvents() {
        return this.errorEvents;
    }

    getVideoElement() {
        return this.videoElement
    }

    attachTtmlRenderingDiv() {
        this.player.attachTTMLRenderingDiv(this.ttmlRenderingDiv);
    }

    destroy() {
        this.logEvents = {};
        this.errorEvents = [];
        this.registeredEvents.clear()
        this.triggeredEvents.clear()
        if (this.player) {
            this._unregisterInternalEvents();
            this.player.resetSettings();
            this.player.destroy();
        }
    }

    updateSettings(settings) {
        if (this.player) {
            this.player.updateSettings(settings);
        }
    }

    getSettings() {
        return this.player.getSettings();
    }

    setInitialMediaSettingsFor(type, value) {
        this.player.setInitialMediaSettingsFor(type, value)
    }

    /**
     *
     * @private
     */
    _registerInternalEvents() {
        this.player.on(MediaPlayer.events.FRAGMENT_LOADING_STARTED, this._onFragmentLoadedHandler);
        this.player.on(MediaPlayer.events.LOG, this._onLogEvent);
        this.player.on(MediaPlayer.events.ERROR, this._onErrorEvent);
    }

    /**
     *
     * @private
     */
    _unregisterInternalEvents() {
        this.player.off(MediaPlayer.events.FRAGMENT_LOADING_STARTED, this._onFragmentLoadedHandler)
        this.player.off(MediaPlayer.events.LOG, this._onLogEvent)
        this.player.off(MediaPlayer.events.ERROR, this._onErrorEvent);
    }

    /**
     *
     * @param eventName
     * @param callback
     */
    registerEvent(eventName, callback) {
        if (callback) {
            this.player.on(eventName, callback)
        }
        if (!this.registeredEvents.has(eventName)) {
            this.registeredEvents.add(eventName);
            this.player.on(eventName, this._onEventTriggered)
        }
    }

    _onEventTriggered(event) {
        if (!this.triggeredEvents.has(event.type)) {
            this.triggeredEvents.set(event.type, []);
        }
        this.triggeredEvents.get(event.type).push({
            timestamp: Date.now(),
        });
    }

    hasEventBeenTriggered(eventName) {
        return this.triggeredEvents.has(eventName) && this.triggeredEvents.get(eventName).length > 0;
    }

    /**
     *
     * @param type
     * @param callback
     */
    unregisterEvent(type, callback) {
        this.player.off(type, callback)
        if (this.registeredEvents.has(type)) {
            this.registeredEvents.delete(type);
            this.player.off(type, this._onEventTriggered)
        }
    }

    _onFragmentLoaded(e) {
        if (e && e.request && e.request.type === Constants.SEGMENT_TYPES.MEDIA) {
            let targetString = e.request.url;
            if (e.request.range && e.request.range !== '') {
                targetString += e.request.range;
            }
            this.startedFragmentDownloads.push(targetString);
            const end = e.request.startTime + e.request.duration;
            if (!isNaN(end)) {
                this.requestedMediaEnd[e.request.mediaType] = Math.max(this.requestedMediaEnd[e.request.mediaType] || 0, end);
            }
        }
    }

    /**
     * Returns the end of the furthest media segment that has been requested for the given media type
     * @param {string} mediaType
     * @returns {number}
     */
    getRequestedMediaEnd(mediaType) {
        return this.requestedMediaEnd[mediaType] || 0;
    }

    _onLogEvent(e) {
        this.logEvents[e.level].push(e.message);
    }

    _onErrorEvent(e) {
        this.errorEvents.push(e);
    }

    /**
     * Attach a new MPD for playback
     * @param mpd
     * @param startTime
     */
    attachSource(mpd, startTime = null) {
        this.startedFragmentDownloads = [];
        this.requestedMediaEnd = {};
        this.player.attachSource(mpd, startTime);
    }

    setDrmData(data) {
        if (data) {
            this.player.setProtectionData(data);
        }
    }

    /**
     * Pause playback
     */
    pause() {
        this.player.pause();
    }

    /**
     *
     */
    play() {
        this.player.play();
    }

    preload() {
        this.player.preload()
    }

    /**
     *
     */
    getCurrentTime() {
        return this.player.time();
    }

    getCurrentTimeWithinDvrWindow() {
        return this.player.timeInDvrWindow();
    }

    getBufferLengthByType(type) {
        return this.player.getBufferLength(type);
    }

    /**
     * Forward buffer of the main media type. getBufferLength() without a type returns the minimum of all types, including fragmented text which is only buffered one segment ahead.
     * @return {number}
     */
    getForwardBufferLength() {
        const type = this.player.getTracksFor(Constants.DASH_JS.MEDIA_TYPES.VIDEO).length > 0 ? Constants.DASH_JS.MEDIA_TYPES.VIDEO : Constants.DASH_JS.MEDIA_TYPES.AUDIO;
        return this.getBufferLengthByType(type);
    }

    getTargetLiveDelay() {
        return this.player.getTargetLiveDelay();
    }

    getManifest() {
        return this.player.getManifest();
    }

    seek(value) {
        this.player.seek(value);
    }

    seekToPresentationTime(value) {
        this.player.seekToPresentationTime(value);
    }

    getCurrentTextTrackIndex() {
        return this.player.getCurrentTextTrackIndex();
    }

    setTextTrack(idx) {
        this.player.setTextTrack(idx)
    }

    /**
     * Returns the target buffer level that the player keeps in the backwards buffer
     * @return {number|*}
     */
    getTargetBackwardsBuffer() {
        return this.player.getSettings().streaming.buffer.bufferToKeep;
    }

    /**
     * Checks whether the provided time is within a threshold compared to the current playback time within the DVR window
     * @param time
     * @param threshold
     * @return {boolean}
     */
    timeWithinThresholdForDvrWindow(time, threshold) {
        const currentTime = this.getCurrentTimeWithinDvrWindow();
        return currentTime + threshold > time && currentTime - threshold < time;
    }

    /**
     * Checks whether the provided time is within a threshold compared to the current playback time. Works with absolute presentation times
     * @param time
     * @param threshold
     * @return {boolean}
     */
    timeWithinThreshold(time, threshold) {
        const currentTime = this.getCurrentTime();
        return currentTime + threshold > time && currentTime - threshold < time;
    }

    /**
     * Check if any segment downloads have been triggered multiple times
     * @returns {boolean}
     */
    hasDuplicateFragmentDownloads() {
        return new Set(this.startedFragmentDownloads).size !== this.startedFragmentDownloads.length;
    }

    generateValidSeekPosition(duration = NaN) {
        duration = isNaN(duration) ? this.getDuration() : duration;
        const targetDuration = this.isDynamic() ? duration - this.getCurrentLiveLatency() : duration - Constants.TEST_INPUTS.SEEK.VOD_RANDOM_SEEK_DURATION_SUBTRACT_OFFSET;
        return Math.random() * targetDuration;
    }

    generateValidPresentationTimeSeekPosition() {
        let min;
        let max;

        if (this.isDynamic()) {
            const dvrWindow = this.getDvrWindow();
            min = dvrWindow.start
            max = dvrWindow.end - this.getTargetLiveDelay();
        } else {
            min = 0;
            max = this.getDuration() - Constants.TEST_INPUTS.SEEK.VOD_RANDOM_SEEK_DURATION_SUBTRACT_OFFSET;
        }

        return getRandomNumber(min, max);
    }

    generateValidStartPosition() {
        if (this.isDynamic()) {
            // getDvrSeekOffset of 0 gives us the start of the DVR window relative to AST. To that number we add a random start time within the DVR window
            return (Math.random() * (this.player.getDvrWindow().size - this.player.getTargetLiveDelay())) + this.player.getDvrSeekOffset(0);
        } else {
            return Math.random() * this.getDuration();
        }
    }

    getDuration() {
        return this.player.duration();
    }

    getDvrSeekOffset(value) {
        return this.player.getDvrSeekOffset(value);
    }

    getDvrWindow() {
        return this.player.getDvrWindow();
    }

    getCurrentLiveLatency() {
        return this.player.getCurrentLiveLatency();
    }

    isDynamic() {
        return this.player.isDynamic();
    }

    getTracksFor(type) {
        return this.player.getTracksFor(type);
    }

    getCurrentTrackFor(type) {
        return this.player.getCurrentTrackFor(type);
    }

    setCurrentTrack(track) {
        this.player.setCurrentTrack(track);
    }

    getRepresentationsByType(type) {
        return this.player.getRepresentationsByType(type);
    }

    getCurrentRepresentationForType(type) {
        return this.player.getCurrentRepresentationForType(type);
    }

    setRepresentationForTypeById(type, id) {
        this.player.setRepresentationForTypeById(type, id);
    }

    /**
     * Checks if the player is in playing state when calling this function or after the configured threshold has been reached
     * @return {Promise<boolean>}
     */
    async isInPlayingState(timeoutValue) {
        return new Promise((resolve) => {
            if (!this.player.isPaused()) {
                resolve(true);
            } else {
                let timeout = null;
                const _onComplete = (res) => {
                    clearTimeout(timeout);
                    timeout = null;
                    this.player.off(MediaPlayer.events.PLAYBACK_PLAYING, _onPlaying);
                    resolve(res);
                }
                const _onTimeout = () => {
                    _onComplete(false);
                }
                const _onPlaying = () => {
                    _onComplete(true);
                }
                timeout = setTimeout(_onTimeout, timeoutValue);
                this.player.on(MediaPlayer.events.PLAYBACK_PLAYING, _onPlaying);
            }
        })
    }

    /**
     * Checks if the player is progressing by the provided minimum time in the provided timeout value
     * @param timeoutValue
     * @param minimumProgress
     * @return {Promise<boolean>}
     */
    async isProgressing(timeoutValue, minimumProgress) {
        return new Promise((resolve) => {
            let startTime = -1;
            let timeout = null;

            const _onComplete = (res) => {
                clearTimeout(timeout);
                timeout = null;
                this.player.off(MediaPlayer.events.PLAYBACK_TIME_UPDATED, _onPlaybackTimeUpdated);
                resolve(res);
            }
            const _onTimeout = () => {
                _onComplete(false);
            }
            const _onPlaybackTimeUpdated = (e) => {
                if (startTime < 0) {
                    startTime = e.time;
                } else {
                    if (e.time > startTime + minimumProgress) {
                        _onComplete(true);
                    }
                }
            }
            timeout = setTimeout(_onTimeout, timeoutValue);
            this.player.on(MediaPlayer.events.PLAYBACK_TIME_UPDATED, _onPlaybackTimeUpdated);
        })
    }

    async reachedPlaybackPosition(timeoutValue, targetTime) {
        return new Promise((resolve) => {
            let timeout = null;

            const _onComplete = (res) => {
                clearTimeout(timeout);
                timeout = null;
                this.player.off(MediaPlayer.events.PLAYBACK_TIME_UPDATED, _onPlaybackTimeUpdated);
                resolve(res);
            }
            const _onTimeout = () => {
                _onComplete(false);
            }
            const _onPlaybackTimeUpdated = (e) => {
                if (e.time >= targetTime) {
                    _onComplete(true);
                }
            }
            timeout = setTimeout(_onTimeout, timeoutValue);
            this.player.on(MediaPlayer.events.PLAYBACK_TIME_UPDATED, _onPlaybackTimeUpdated);
        })
    }

    async performedPeriodTransitions(timeoutValue) {
        return new Promise((resolve) => {
            let timeout = null;
            let periodSwitches = 0;

            const _onComplete = () => {
                clearTimeout(timeout);
                timeout = null;
                this.player.off(MediaPlayer.events.PERIOD_SWITCH_COMPLETED, _onPeriodSwitched);
                resolve(periodSwitches);
            }
            const _onTimeout = () => {
                _onComplete();
            }
            const _onPeriodSwitched = () => {
                periodSwitches += 1;
            }
            timeout = setTimeout(_onTimeout, timeoutValue);
            this.player.on(MediaPlayer.events.PERIOD_SWITCH_COMPLETED, _onPeriodSwitched);
        })
    }

    /**
     * Counts period transitions and how many of them were not seamless, i.e. dash.js replaced the MediaSource.
     * A non-seamless switch detaches the MediaSource and attaches a new one, which changes the src (object URL)
     * of the video element between PERIOD_SWITCH_STARTED and PERIOD_SWITCH_COMPLETED.
     * The initial stream activation (no previous period) is ignored.
     * Resolves once targetNumberOfPeriodSwitches is reached or the timeout expires.
     * @param {number} timeoutValue
     * @param {number} targetNumberOfPeriodSwitches
     * @return {Promise<{periodSwitches: number, mediaSourceResets: number}>}
     */
    async trackPeriodTransitionsAndMediaSourceResets(timeoutValue, targetNumberOfPeriodSwitches) {
        return new Promise((resolve) => {
            let timeout = null;
            let sourceBeforeSwitch = null;
            const result = { periodSwitches: 0, mediaSourceResets: 0 };

            const _onComplete = () => {
                clearTimeout(timeout);
                timeout = null;
                this.player.off(MediaPlayer.events.PERIOD_SWITCH_STARTED, _onPeriodSwitchStarted);
                this.player.off(MediaPlayer.events.PERIOD_SWITCH_COMPLETED, _onPeriodSwitchCompleted);
                resolve(result);
            }
            const _onPeriodSwitchStarted = (e) => {
                if (!e || !e.fromStreamInfo) {
                    sourceBeforeSwitch = null;
                    return;
                }
                sourceBeforeSwitch = this.videoElement.src;
            }
            const _onPeriodSwitchCompleted = () => {
                if (sourceBeforeSwitch === null) {
                    return;
                }
                result.periodSwitches += 1;
                if (this.videoElement.src !== sourceBeforeSwitch) {
                    result.mediaSourceResets += 1;
                }
                sourceBeforeSwitch = null;
                if (result.periodSwitches >= targetNumberOfPeriodSwitches) {
                    _onComplete();
                }
            }
            timeout = setTimeout(_onComplete, timeoutValue);
            this.player.on(MediaPlayer.events.PERIOD_SWITCH_STARTED, _onPeriodSwitchStarted);
            this.player.on(MediaPlayer.events.PERIOD_SWITCH_COMPLETED, _onPeriodSwitchCompleted);
        })
    }

    async replacedSegmentsInBuffer(maxNumberOfSegmentDownloadsToWait, timeoutValue, bufferInformation) {
        return new Promise((resolve) => {
            let timeout = null;

            const _onComplete = (replaced = false) => {
                clearTimeout(timeout);
                timeout = null;
                this.player.off(MediaPlayer.events.FRAGMENT_LOADING_COMPLETED, _onFragmentLoadingCompleted);
                resolve(replaced);
            }
            const _onTimeout = () => {
                _onComplete(false);
            }
            const _onFragmentLoadingCompleted = (e) => {
                if (e && e.request && e.request.mediaType === Constants.DASH_JS.MEDIA_TYPES.VIDEO && !isNaN(e.request.presentationStartTime)) {
                    if (e.request.presentationStartTime > bufferInformation.currentTime
                        && e.request.presentationStartTime < bufferInformation.currentTime + bufferInformation.forwardBuffer
                        && e.request.representation.id !== bufferInformation.currentRepresentation.id) {
                        _onComplete(true);
                    }
                }
            }
            timeout = setTimeout(_onTimeout, timeoutValue);
            this.player.on(MediaPlayer.events.FRAGMENT_LOADING_COMPLETED, _onFragmentLoadingCompleted);
        })
    }

    async isKeepingBackwardsBufferTarget(timeoutValue, target, tolerance) {
        return new Promise((resolve) => {
            let timeout = null;

            const _onComplete = (res) => {
                clearTimeout(timeout);
                timeout = null;
                this.player.off(MediaPlayer.events.BUFFER_LEVEL_UPDATED, _onBufferLevelUpdated);
                resolve(res);
            }
            const _onTimeout = () => {
                _onComplete(true);
            }
            const _onBufferLevelUpdated = (e) => {
                if (e.mediaType === Constants.DASH_JS.MEDIA_TYPES.VIDEO || e.mediaType === Constants.DASH_JS.MEDIA_TYPES.AUDIO) {
                    try {
                        const currentTime = this.videoElement.currentTime;
                        const bufferStart = this.getBufferStartForCurrentTime(currentTime);
                        if (currentTime - bufferStart > target + tolerance) {
                            _onComplete(false);
                        }
                    } catch (e) {
                    }
                }
            }

            const _onBufferingCompleted = () => {
                const currentTime = this.videoElement.currentTime;
                if (currentTime > 0) {
                    _onComplete(true);
                }
            }
            timeout = setTimeout(_onTimeout, timeoutValue);
            this.player.on(MediaPlayer.events.BUFFER_LEVEL_UPDATED, _onBufferLevelUpdated);
            this.player.on('bufferingCompleted', _onBufferingCompleted);
        })
    }

    async isKeepingForwardBufferTarget(timeoutValue, target, tolerance) {
        return new Promise((resolve) => {
            let timeout = null;
            let hasVideoBufferUpdate = false;

            const _onComplete = (res) => {
                clearTimeout(timeout);
                timeout = null;
                this.player.off(MediaPlayer.events.BUFFER_LEVEL_UPDATED, _onBufferLevelUpdated);
                resolve(res);
            }
            const _onTimeout = () => {
                _onComplete(hasVideoBufferUpdate);
            }
            const _onBufferLevelUpdated = (e) => {
                if (e.mediaType === Constants.DASH_JS.MEDIA_TYPES.VIDEO) {
                    hasVideoBufferUpdate = true;
                    if (e.bufferLevel > target + tolerance) {
                        _onComplete(false);
                    }
                }
            }
            timeout = setTimeout(_onTimeout, timeoutValue);
            this.player.on(MediaPlayer.events.BUFFER_LEVEL_UPDATED, _onBufferLevelUpdated);
        })
    }

    getBufferStartForCurrentTime(currentTime) {
        const ranges = this.videoElement.buffered;
        for (let i = 0; i < ranges.length; i++) {
            if (ranges.start(i) <= currentTime && ranges.end(i) >= currentTime) {
                return ranges.start(i)
            }
        }

        return ranges.start(0);
    }

    async emsgEvents(timeoutValue, schemeIdUri) {
        return new Promise((resolve) => {
            let timeout = null;
            let eventCounter = { onReceive: 0, onStart: 0 };

            const _onComplete = () => {
                clearTimeout(timeout);
                timeout = null;
                this.player.off(schemeIdUri, _onStartEvent);
                this.player.off(schemeIdUri, _onReceiveEvent);
                resolve(eventCounter);
            }
            const _onTimeout = () => {
                _onComplete();
            }
            const _onStartEvent = () => {
                eventCounter.onStart += 1;
            }
            const _onReceiveEvent = () => {
                eventCounter.onReceive += 1;
            }
            timeout = setTimeout(_onTimeout, timeoutValue);
            this.player.on(schemeIdUri, _onStartEvent, null); /* Default mode is onStart, no need to specify a mode */
            this.player.on(schemeIdUri, _onReceiveEvent, null, { mode: MediaPlayer.events.EVENT_MODE_ON_RECEIVE });
        })
    }

    async waitForEvent(timeoutValue, event) {
        return new Promise((resolve) => {
            let timeout = null;

            const _onComplete = (res) => {
                clearTimeout(timeout);
                timeout = null;
                this.player.off(event, _onEvent);
                resolve(res);
            }
            const _onTimeout = () => {
                _onComplete(false);
            }
            const _onEvent = (e) => {
                _onComplete(true);
            }
            timeout = setTimeout(_onTimeout, timeoutValue);
            this.player.on(event, _onEvent);
        })
    }

    async waitForEventAndGetPayload(timeoutValue, event) {
        return new Promise((resolve) => {
            let timeout = null;

            const _onComplete = (res) => {
                clearTimeout(timeout);
                timeout = null;
                this.player.off(event, _onEvent);
                resolve(res);
            }
            const _onTimeout = () => {
                _onComplete(null);
            }
            const _onEvent = (e) => {
                _onComplete(e);
            }
            timeout = setTimeout(_onTimeout, timeoutValue);
            this.player.on(event, _onEvent);
        })
    }

    async waitForMediaSegmentDownload(timeoutValue, mediaType = 'all') {
        return new Promise((resolve) => {
            let timeout = null;

            const _onComplete = (res) => {
                clearTimeout(timeout);
                timeout = null;
                this.player.off(event, _onEvent);
                resolve(res);
            }
            const _onTimeout = () => {
                _onComplete({});
            }
            const _onEvent = (e) => {
                if (e.request.type === 'MediaSegment' && (e.request.mediaType === mediaType || mediaType === 'all')) {
                    _onComplete(e);
                }
            }
            timeout = setTimeout(_onTimeout, timeoutValue);
            this.player.on(MediaPlayer.events.FRAGMENT_LOADING_COMPLETED, _onEvent);
        })
    }

    async reachedTargetDelay(timeoutValue, targetDelay, tolerance) {
        return new Promise((resolve) => {
            let timeout = null;
            let delayPollInterval = null;

            const _onComplete = (res) => {
                clearTimeout(timeout);
                clearInterval(delayPollInterval);
                delayPollInterval = null;
                timeout = null;
                resolve(res);
            }
            const _onTimeout = () => {
                _onComplete(false);
            }
            const _onEvent = (e) => {
                _onComplete(true);
            }

            const _checkDelay = () => {
                const delay = this.getCurrentLiveLatency();
                if (Math.abs(delay - targetDelay) <= tolerance) {
                    _onComplete(true);
                }
            };
            timeout = setTimeout(_onTimeout, timeoutValue);
            delayPollInterval = setInterval(_checkDelay, 100);
        })
    }

    async reachedTargetForwardBuffer(timeoutValue, targetBuffer, tolerance) {
        return new Promise((resolve) => {
            let timeout = null;
            let delayPollInterval = null;

            const _onComplete = (res) => {
                clearTimeout(timeout);
                clearInterval(delayPollInterval);
                delayPollInterval = null;
                timeout = null;
                resolve(res);
            }
            const _onTimeout = () => {
                _onComplete(false);
            }

            const _checkBuffer = () => {
                const buffer = this.getForwardBufferLength();
                if (buffer >= targetBuffer - tolerance) {
                    _onComplete(true);
                }
            };
            timeout = setTimeout(_onTimeout, timeoutValue);
            delayPollInterval = setInterval(_checkBuffer, 100);
        })
    }

    getVideoElementTime() {
        return this.videoElement.currentTime;
    }

    /**
     * Returns the number of cues of the showing text tracks that overlap the given range in video element time
     * @param {number} start
     * @param {number} end
     * @return {number}
     */
    getShowingTextTrackCuesInRange(start, end) {
        return Array.from(this.videoElement.textTracks)
            .filter((track) => track.mode === 'showing' && track.cues)
            .reduce((count, track) => {
                const cuesInRange = Array.from(track.cues).filter((cue) => cue.startTime < end && cue.endTime > start);
                return count + cuesInRange.length;
            }, 0);
    }

    /**
     * Returns the start and end times of the cues of the showing text tracks
     * @return {Array<{start: number, end: number}>}
     */
    getShowingTextTrackCueTimes() {
        return this.getShowingTextTrackCues().map((cue) => ({ start: cue.startTime, end: cue.endTime }));
    }

    /**
     * Returns the cue objects of all showing text tracks
     * @return {Array<TextTrackCue>}
     */
    getShowingTextTrackCues() {
        return Array.from(this.videoElement.textTracks)
            .filter((track) => track.mode === 'showing' && track.cues)
            .flatMap((track) => Array.from(track.cues));
    }

    /**
     * Waits until a showing text track has a cue that overlaps the given range in video element time
     * @param {number} timeoutValue
     * @param {number} start
     * @param {number} end
     * @return {Promise<boolean>}
     */
    async waitForShowingTextTrackCuesInRange(timeoutValue, start, end) {
        const pollInterval = 250;
        for (let elapsed = 0; elapsed <= timeoutValue; elapsed += pollInterval) {
            if (this.getShowingTextTrackCuesInRange(start, end) > 0) {
                return true;
            }
            await this.sleep(pollInterval);
        }
        return false;
    }

    /**
     * Waits until a showing text track has a cue with the start and end time of one of the given cues
     * @param {number} timeoutValue
     * @param {Array<{start: number, end: number}>} expectedCues
     * @param {Array<TextTrackCue>} ignoredCues cue objects that do not count, e.g. to require re-created cues
     * @return {Promise<boolean>}
     */
    async waitForShowingTextTrackCues(timeoutValue, expectedCues, ignoredCues = []) {
        const pollInterval = 250;
        const tolerance = 0.001;
        for (let elapsed = 0; elapsed <= timeoutValue; elapsed += pollInterval) {
            const showingCues = this.getShowingTextTrackCues().filter((cue) => !ignoredCues.includes(cue));
            const hasExpectedCue = expectedCues.some((expected) => showingCues.some((cue) => {
                return Math.abs(cue.startTime - expected.start) < tolerance &&
                    Math.abs(cue.endTime - expected.end) < tolerance;
            }));
            if (hasExpectedCue) {
                return true;
            }
            await this.sleep(pollInterval);
        }
        return false;
    }

    async sleep(timeoutValue) {
        return new Promise((resolve) => {
            setTimeout(resolve, timeoutValue)
        });
    }
}

export default DashJsAdapter;
