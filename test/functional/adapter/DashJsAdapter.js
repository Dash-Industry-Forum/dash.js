import Constants from '../src/Constants.js';
import {getRandomNumber} from '../test/common/common.js';
import {MediaPlayer, Debug} from '../../../dist/modern/esm/dash.all.min.js';
import '../../../dist/modern/esm/dash.mss.min.js';
import '../../../dist/modern/esm/dash.dodge.min.js';

class DashJsAdapter {

    constructor() {
        this.player = null;
        this.videoElement = document.getElementById('video-element');
        this.ttmlRenderingDiv = document.getElementById('ttml-rendering-div');
        this.startedFragmentDownloads = [];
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
        // Both of these patch XMLHttpRequest.prototype, which outlives the
        // player. Unwind them here so a test that forgets cannot leak a wrapper
        // into whatever runs next. Teardown order is the reverse of setup.
        this.stopWireFaultInjection();
        this.stopWireRequestLog();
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
     * How many times an event has fired. Lets a test tell a second occurrence
     * from the first, which `hasEventBeenTriggered` cannot.
     * @param eventName
     */
    getEventTriggerCount(eventName) {
        return this.triggeredEvents.has(eventName) ? this.triggeredEvents.get(eventName).length : 0;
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
        }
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
                const buffer = this.getBufferLengthByType();
                if (buffer >= targetBuffer - tolerance) {
                    _onComplete(true);
                }
            };
            timeout = setTimeout(_onTimeout, timeoutValue);
            delayPollInterval = setInterval(_checkBuffer, 100);
        })
    }

    async sleep(timeoutValue) {
        return new Promise((resolve) => {
            setTimeout(resolve, timeoutValue)
        });
    }

    isDodgeActive() {
        try {
            return this.player.isDodgeActive();
        } catch (e) {
            return false;
        }
    }

    isDodgeTrailing() {
        try {
            return this.player.isDodgeTrailing();
        } catch (e) {
            return false;
        }
    }

    // Progressive defense generation.
    appendDodgeDataCycles(label, periodIndex, cycles) {
        return this.player.appendDodgeDataCycles(label, periodIndex, cycles);
    }

    finalizeDodgeStream(label, periodIndex, paddingCycles) {
        return this.player.finalizeDodgeStream(label, periodIndex, paddingCycles);
    }

    _dodgeTrafficEntry(request) {
        return {
            type: request.type,
            mediaType: request.mediaType,
            url: request.url,
            index: request.index,
            range: request.range || null,
            full: request.full,
            buffer: request.buffer,
            padding: request.padding,
            trail: request.trail,
            representationId: request.representation ? request.representation.id : null,
            homeRepresentationId: request.homeRepresentationId || null,
            requestRef: request,
            timestamp: Date.now()
        };
    }

    /**
     * Record Dodge traffic into a log that can be read at any point, rather than
     * awaited as one batch. Progressive generation is a loop of append, observe,
     * append, so a test has to see what has been requested so far while
     * playback is still going.
     */
    startDodgeTrafficLog() {
        this.stopDodgeTrafficLog();
        this.dodgeTrafficLog = [];
        this.dodgeTrafficListener = (e) => {
            if (e && e.request) {
                this.dodgeTrafficLog.push(this._dodgeTrafficEntry(e.request));
            }
        };
        this.player.on(MediaPlayer.events.FRAGMENT_LOADING_STARTED, this.dodgeTrafficListener);
    }

    getDodgeTrafficLog() {
        return this.dodgeTrafficLog ? this.dodgeTrafficLog.slice() : [];
    }

    stopDodgeTrafficLog() {
        if (this.dodgeTrafficListener) {
            this.player.off(MediaPlayer.events.FRAGMENT_LOADING_STARTED, this.dodgeTrafficListener);
            this.dodgeTrafficListener = null;
        }
    }

    /**
     * Break matching requests at the XHR layer, to reach the failure paths a
     * healthy origin never produces.
     *
     * `urlMatch` selects which requests to break, and `skip` lets the first N
     * matches through so the fault lands mid-stream on a defense that is already
     * running rather than on its first request.
     *
     * @param {Object} rule - `{ kind: 'notFound'|'ignoreRange', urlMatch, skip }`
     */
    startWireFaultInjection(rule) {
        this.stopWireFaultInjection();

        const state = { matched: 0, applied: 0 };
        this.wireFaultState = state;

        const proto = XMLHttpRequest.prototype;
        const original = { open: proto.open, setRequestHeader: proto.setRequestHeader };
        this.wireFaultOriginal = original;

        const matches = (url) => rule.urlMatch && String(url).indexOf(rule.urlMatch) !== -1;

        proto.open = function (method, url, ...rest) {
            let target = String(url);
            this.dodgeFaulted = false;

            if (matches(target)) {
                state.matched++;
                if (state.matched > (rule.skip || 0)) {
                    this.dodgeFaulted = true;
                    if (rule.kind === 'notFound') {
                        // A path the origin does not serve. HTTPLoader sees a
                        // real 404 and runs its own retry policy to exhaustion,
                        // which is the state the stall is meant to handle.
                        target = target.replace(/(\?|$)/, '.dodge-missing$1');
                        state.applied++;
                    }
                }
            }

            return original.open.call(this, method, target, ...rest);
        };

        proto.setRequestHeader = function (key, value) {
            if (this.dodgeFaulted && rule.kind === 'ignoreRange' && String(key).toLowerCase() === 'range') {
                state.applied++;
                return;
            }
            return original.setRequestHeader.call(this, key, value);
        };
    }

    getWireFaultCount() {
        return this.wireFaultState ? this.wireFaultState.matched : 0;
    }

    /**
     * How many requests the fault was actually carried out on, as opposed to
     * merely matched. For `ignoreRange` these differ whenever the defense asks
     * for whole segments.
     */
    getWireFaultAppliedCount() {
        return this.wireFaultState ? this.wireFaultState.applied : 0;
    }

    stopWireFaultInjection() {
        if (this.wireFaultOriginal) {
            const proto = XMLHttpRequest.prototype;
            proto.open = this.wireFaultOriginal.open;
            proto.setRequestHeader = this.wireFaultOriginal.setRequestHeader;
            this.wireFaultOriginal = null;
        }
    }

    /**
     * Record what actually leaves the browser, by wrapping XMLHttpRequest.
     *
     * Dodge normalizes request wire size in its FetchLoader/XHRLoader overrides,
     * which run after HTTPLoader has merged queryParams and CMCD, set the Range
     * header, and applied any application request interceptor. The request
     * carried by FRAGMENT_LOADING_STARTED is the state before all of that, so
     * collectDodgeTraffic cannot see the padded request. xhr.open and
     * xhr.setRequestHeader are the last point before the wire.
     *
     * Only XMLHttpRequest is wrapped. HTTPLoader._getLoader picks FetchLoader
     * only for low-latency streams (availabilityTimeComplete false), so static
     * VoD never reaches it. A test asserts it captured requests, so a change
     * that moved segments onto fetch would fail here.
     */
    startWireRequestLog() {
        this.stopWireRequestLog();
        this.wireRequestLog = [];

        const log = this.wireRequestLog;

        // What leaves the browser is an XHR, which knows nothing about media
        // types. FRAGMENT_LOADING_STARTED fires before the loader sends, so the
        // type for a given URL is already known by the time the request goes
        // out. Keyed without the query, since the loaders extend it afterwards.
        const typeByPath = new Map();
        this.wireTypeListener = (e) => {
            if (e && e.request && e.request.url) {
                typeByPath.set(String(e.request.url).split('?')[0],
                    { mediaType: e.request.mediaType, type: e.request.type });
            }
        };
        this.player.on(MediaPlayer.events.FRAGMENT_LOADING_STARTED, this.wireTypeListener);
        const proto = XMLHttpRequest.prototype;
        const original = { open: proto.open, setRequestHeader: proto.setRequestHeader, send: proto.send };
        this.wireRequestOriginal = original;

        proto.open = function (method, url, ...rest) {
            this.dodgeWireRecord = { url: String(url), headerBytes: 0 };
            return original.open.call(this, method, url, ...rest);
        };

        proto.setRequestHeader = function (key, value) {
            // applyRequestPadding skips falsy header values, so this must too.
            if (this.dodgeWireRecord && value) {
                this.dodgeWireRecord.headerBytes += key.length + String(value).length + 4;
                if (String(key).toLowerCase() === 'range') {
                    this.dodgeWireRecord.range = String(value);
                }
            }
            return original.setRequestHeader.call(this, key, value);
        };

        proto.send = function (...args) {
            const record = this.dodgeWireRecord;
            if (record) {
                const entry = {
                    url: record.url,
                    urlLength: record.url.length,
                    headerBytes: record.headerBytes,
                    size: record.url.length + record.headerBytes,
                    range: record.range || null,
                    timestamp: Date.now(),
                    responseBytes: NaN,
                    mediaType: (typeByPath.get(record.url.split('?')[0]) || {}).mediaType || null,
                    requestType: (typeByPath.get(record.url.split('?')[0]) || {}).type || null
                };
                log.push(entry);
                // What came back, which is the half of the exchange an observer
                // on the network actually sizes. Read off the response itself
                // rather than Content-Length, so a chunked or recompressed
                // answer is still counted as the bytes that arrived.
                this.addEventListener('loadend', () => {
                    const body = this.response;
                    if (body && typeof body.byteLength === 'number') {
                        entry.responseBytes = body.byteLength;
                    } else if (typeof body === 'string') {
                        entry.responseBytes = body.length;
                    }
                });
            }
            return original.send.apply(this, args);
        };
    }

    getWireRequestLog() {
        return this.wireRequestLog ? this.wireRequestLog.slice() : [];
    }

    clearWireRequestLog() {
        if (this.wireRequestLog) {
            this.wireRequestLog.length = 0;
        }
    }

    stopWireRequestLog() {
        if (this.wireTypeListener && this.player) {
            this.player.off(MediaPlayer.events.FRAGMENT_LOADING_STARTED, this.wireTypeListener);
            this.wireTypeListener = null;
        }
        if (this.wireRequestOriginal) {
            const proto = XMLHttpRequest.prototype;
            proto.open = this.wireRequestOriginal.open;
            proto.setRequestHeader = this.wireRequestOriginal.setRequestHeader;
            proto.send = this.wireRequestOriginal.send;
            this.wireRequestOriginal = null;
        }
    }

    collectDodgeTraffic(timeoutValue, minRequests = Infinity) {
        return new Promise((resolve) => {
            const traffic = [];
            let timer = null;

            const _done = () => {
                clearTimeout(timer);
                this.player.off(MediaPlayer.events.FRAGMENT_LOADING_STARTED, _onStarted);
                resolve(traffic);
            };

            const _onStarted = (e) => {
                if (e && e.request) {
                    traffic.push(this._dodgeTrafficEntry(e.request));
                    if (traffic.length >= minRequests) {
                        _done();
                    }
                }
            };

            timer = setTimeout(_done, timeoutValue);
            this.player.on(MediaPlayer.events.FRAGMENT_LOADING_STARTED, _onStarted);
        });
    }
}

export default DashJsAdapter;
