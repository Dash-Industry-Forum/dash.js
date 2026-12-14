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

import DashJSError from '../streaming/vo/DashJSError.js';
import DefenseRegistry from './DefenseRegistry.js';
import { getReleaseCycleIndex, getReleasedFloor, getSwitchDryTimeInSeconds } from './plan/CyclePlan.js';
import DodgeBolaRuleOverride from './overrides/DodgeBolaRuleOverride.js';
import DodgeBufferControllerOverride from './overrides/DodgeBufferControllerOverride.js';
import DodgeDashHandlerOverride from './overrides/DodgeDashHandlerOverride.js';
import DodgeErrors from './errors/DodgeErrors.js';
import DodgeEvents from './events/DodgeEvents.js';
import DodgeFetchLoaderOverride from './overrides/DodgeFetchLoaderOverride.js';
import DodgeGapControllerOverride from './overrides/DodgeGapControllerOverride.js';
import DodgeInsufficientBufferRuleOverride from './overrides/DodgeInsufficientBufferRuleOverride.js';
import DodgeScheduleControllerOverride from './overrides/DodgeScheduleControllerOverride.js';
import DodgeStreamProcessorOverride from './overrides/DodgeStreamProcessorOverride.js';
import DodgeXHRLoaderOverride from './overrides/DodgeXHRLoaderOverride.js';
import Constants from '../streaming/constants/Constants.js';
import DodgeConstants from './constants/DodgeConstants.js';
import DashManifestModel from '../dash/models/DashManifestModel.js';
import { getDodgeDebug, setDodgeDebug, setDodgeSettings } from './utils/PlayerServices.js';
import { createStrictModeReader, resolveNumericSetting } from './utils/StrictMode.js';
import { createPlayheadClock } from './playback/PlayheadClock.js';
import { createPlayheadClockSync } from './playback/PlayheadClockSync.js';
import { createPlaybackEnd } from './playback/PlaybackEnd.js';
import { areBufferRangesReadable } from './buffer/BufferRanges.js';
import { concatPartialSegments, createDataChunk, isBufferActive, parseRequestRange, releaseOrder }
    from './requests/SegmentAssembly.js';
import { createSourceSettingsHold } from './utils/SourceSettingsHold.js';
import { createManifestGates } from './manifest/ManifestGates.js';
import FactoryMaker from '../core/FactoryMaker.js';
import EventBus from '../core/EventBus.js';
import { HTTPRequest } from '../streaming/vo/metrics/HTTPRequest.js';

/**
 * The main orchestrator for the Dodge module. Dodge is a framework that
 * provides the building blocks for client-side, application-layer video
 * fingerprinting defenses. It does not require any changes to servers or
 * network infrastructures, nor does it need to coordinate with servers.
 * All defense logic is handled within dash.js.
 * 
 * Dodge was first described in the PoPETS 2026 paper "Dodge: A Client-Side
 * Framework for Application-Layer Video Fingerprinting Defenses". See the
 * paper for more details about the original design.
 *
 * DodgeHandler connects the module to the player:
 *  1. It registers the controller and loader overrides and its event listeners.
 *  2. It takes an extended manifest from ManifestLoader, records its defense in
 *     DefenseRegistry, hands back the MPD it embeds, and holds the player settings
 *     a defended source needs (utils/SourceSettingsHold.js). The parsed MPD then
 *     goes through the strict-mode gates (manifest/ManifestGates.js).
 *  3. It handles every response to one of the plan's cycles, ahead of
 *     FragmentController: pieces are assembled into segments, which wait for the
 *     buffer directive that releases them and go to the buffer controller in
 *     segment order, and padding is dropped.
 *  4. It re-arms a stream's schedule timer from each response, routes padding to
 *     the buffer controller's mock buffer, and tells ABR's rules of each buffer
 *     directive.
 *  5. It keeps the playhead clock, and holds the end of playback, and of each
 *     period, until the clock gets there.
 *  6. It guards ABR's switches of a defended stream (applySwitchGuard).
 *
 * What MediaPlayer always gives it, the stream controller and the player, and the methods of dash.js's classes and of
 * the Dodge overrides, whose core stubs FactoryMaker needs, are called directly. What can be missing is checked: a
 * stream processor, or one of its controllers, once its stream is torn down; a buffer controller's Dodge methods,
 * which the sidecar text one (NotFragmentedTextBufferController) lacks; and the protection module's events, since
 * that module is optional.
 */
function DodgeHandler(config) {

    const context = this.context;
    const eventBus = config.eventBus;
    const events = config.events;
    const settings = config.settings;
    const streamController = config.streamController;
    const mediaPlayer = config.mediaPlayer;

    // Record the player's own Debug for everything else in this bundle before
    // anything here logs or builds a singleton. Resolving Debug from inside the
    // bundle instead finds this bundle's private FactoryMaker, and the fresh
    // Debug it builds has no settings, so it discards every message.
    // See utils/PlayerServices.js.
    setDodgeDebug(context, mediaPlayer.getDebug());

    setDodgeSettings(context, settings);
    const debug = getDodgeDebug(context);
    let logger,
        defenseRegistry,
        dashManifestModel,
        getStrictMode,
        playheadClock,
        playheadClockSync,
        playbackEnd,
        // When the latest response to a cycle of any stream arrived (getLatestResponseTimeInMs).
        latestResponseTimeInMs = NaN,
        // Classes whose Dodge override registerExtensions could not register: an application extended them first.
        displacedOverrides = [],
        // Told of every data buffer directive (the BolaRule and InsufficientBufferRule overrides).
        bufferDirectiveListeners = new Set(),
        manifestGates,
        sourceSettingsHold,
        instance;

    // Per stream, by stream id: the pieces collected so far (partialSegments), segments whole and waiting for the
    // buffer directive that releases them (pendingInit, pendingMedia), the media types that cannot go on with their
    // cycles (stalled), the last cycle position answered per media type and representation (lastCompleted), when each
    // media type's last response came (responseTimesInMs), the pieces of refetched segments (upgradePieces), and where
    // each media type's last buffer directive was told (directivePositions).
    let streamState;

    function setup() {
        logger = debug.getLogger(instance);
        defenseRegistry = DefenseRegistry(context).getInstance();
        dashManifestModel = DashManifestModel(context).getInstance();
        getStrictMode = createStrictModeReader(settings, logger, () => defenseRegistry.getStrictModeAtLoad());
        manifestGates = createManifestGates({ settings, logger, getStrictMode, dashManifestModel, defenseRegistry,
            eventBus, events, triggerStrictModeError: _triggerStrictModeError });
        sourceSettingsHold = createSourceSettingsHold({ settings, logger });
        streamState = new Map();
        // One clock per player instance, shared by the buffer controllers. dash.js stops reporting the text level
        // once text is switched off, and the player plays on without it, so the clock waits for text only while
        // text is enabled.
        playheadClock = createPlayheadClock({
            isWaitedFor: (type) => type !== Constants.TEXT || mediaPlayer.isTextEnabled()
        });
        playheadClockSync = createPlayheadClockSync({ playheadClock });
        playbackEnd = createPlaybackEnd({ streamController, mediaPlayer, settings, eventBus, events, logger,
            playheadClock, isDodgeActive, isDefendedRepresentation });
    }

    // ************************************************************************
    // REGISTRATION AND THE EXTENDED MANIFEST
    // ************************************************************************

    /**
     * Register controller overrides. Must be called before attachSource() so
     * that stream processors are initialized with the Dodge controllers.
     * Called from MediaPlayer._detectDodge() during attachView().
     */
    function registerExtensions() {
        // Set override to true: we only want to replace specific functions
        // (the ones defined in the Dodge controllers). Others should remain
        // unchanged, as in default dash.js
        const overrides = {
            DashHandler: DodgeDashHandlerOverride,
            BufferController: DodgeBufferControllerOverride,
            ScheduleController: DodgeScheduleControllerOverride,
            GapController: DodgeGapControllerOverride,
            StreamProcessor: DodgeStreamProcessorOverride,
            InsufficientBufferRule: DodgeInsufficientBufferRuleOverride,
            BolaRule: DodgeBolaRuleOverride,
            FetchLoader: DodgeFetchLoaderOverride,
            XHRLoader: DodgeXHRLoaderOverride
        };
        Object.keys(overrides).forEach(name => mediaPlayer.extend(name, overrides[name], true));
        // FactoryMaker keeps the first extension of a name: one an application
        // registered before the module leaves that part of the defense out.
        displacedOverrides = Object.keys(overrides)
            .filter(name => !context[name] || context[name].instance !== overrides[name]);
        if (displacedOverrides.length > 0) {
            logger.error('The application extended ' + displacedOverrides.join(', ') +
                ' before Dodge registered, so Dodge does not run there');
        }
    }

    /**
     * Register the event listeners: the responses to the plan's cycles (FRAGMENT_LOADING_COMPLETED, ahead of
     * FragmentController), Dodge's own events, switches and stream teardowns, the playback events the playhead clock
     * follows, a period's switch and the end of buffering, updates of the ABR rules, and DRM's events.
     * Called from MediaPlayer._detectDodge() during attachView().
     */
    function registerEvents() {
        // Set high priority to intercept before FragmentController
        eventBus.on(events.FRAGMENT_LOADING_COMPLETED, _onFragmentLoadingCompleted, instance,
            { priority: EventBus.EVENT_PRIORITY_HIGH });
        // No special priority needed, these are Dodge-specific events
        eventBus.on(events.INIT_FRAGMENT_PARTIAL, _onPartialSegment, instance);
        eventBus.on(events.MEDIA_FRAGMENT_PARTIAL, _onPartialSegment, instance);
        eventBus.on(events.PADDING_LOADED, _onPaddingLoaded, instance);
        eventBus.on(events.REPRESENTATION_SWITCHED, _onRepresentationSwitched, instance);
        eventBus.on(events.BUFFER_REPLACEMENT_STARTED, _onBufferReplacementStarted, instance);
        eventBus.on(events.STREAM_DEACTIVATED, _onStreamDeactivated, instance);
        eventBus.on(events.STREAM_TEARDOWN_COMPLETE, _onStreamTeardownComplete, instance);
        // The playhead clock follows playback.
        eventBus.on(events.INITIAL_STREAM_SWITCH, playheadClockSync.onInitialStreamSwitch, instance);
        eventBus.on(events.PLAYBACK_STARTED, playheadClockSync.onPlaybackStarted, instance);
        eventBus.on(events.PLAYBACK_PLAYING, playheadClockSync.onPlaybackPlaying, instance);
        eventBus.on(events.PLAYBACK_PAUSED, playheadClockSync.onPlaybackPaused, instance);
        // Before dash.js's own handlers: a seek into the buffer can complete a stream's buffering again within them,
        // and Stream then asks where the playhead clock is.
        eventBus.on(events.PLAYBACK_SEEKING, _onPlaybackSeeking, instance, { priority: EventBus.EVENT_PRIORITY_HIGH });
        eventBus.on(events.PLAYBACK_RATE_CHANGED, playheadClockSync.onPlaybackRateChanged, instance);
        eventBus.on(events.PLAYBACK_ENDED, playbackEnd.onPlaybackEnded, instance);
        eventBus.on(events.PERIOD_SWITCH_COMPLETED, playbackEnd.onPeriodSwitchCompleted, instance);
        // Before StreamController, which ends the media source there.
        eventBus.on(events.STREAM_BUFFERING_COMPLETED, playbackEnd.onStreamBufferingCompleted, instance,
            { priority: EventBus.EVENT_PRIORITY_HIGH });
        eventBus.on(events.SETTING_UPDATED_ABR_ACTIVE_RULES, sourceSettingsHold.keepUnsupportedAbrRulesOff, instance);
        // DRM's events, for diagnostics only; they exist only where the protection module is loaded.
        if (events.NEED_KEY) {
            eventBus.on(events.NEED_KEY, _onNeedKey, instance);
        }
        if (events.KEY_SESSION_CREATED) {
            eventBus.on(events.KEY_SESSION_CREATED, _onKeySessionCreated, instance);
        }
    }

    /**
     * Called by ManifestLoader before parsing. If `bytes` is a valid extended
     * manifest JSON, register it with DefenseRegistry and return the embedded
     * MPD string and base URI. If not a valid extended manifest, returns null
     * (graceful degradation). If strict mode 'manifest' or 'max' is enabled
     * and no defense can be applied, generates an error and returns false
     * to signal an abort to ManifestLoader.
     * @param {string} bytes - Raw response body.
     * @param {string} [url] - Original request URL, included in error messages.
     * @returns {{ mpd: string, baseUri: string }|null|false}
     */
    function tryProcessExtendedManifest(bytes, url) {
        // 'max' inherits 'manifest' behavior: abort (rather than degrade to
        // vanilla DASH) when the source is not a valid extended manifest.
        const strictMode = getStrictMode();
        const strict = strictMode === DodgeConstants.STRICT_MODE.MANIFEST ||
            strictMode === DodgeConstants.STRICT_MODE.MAX;

        let extended;
        try {
            extended = JSON.parse(bytes);
        } catch (e) {
            if (strict) {
                _triggerStrictModeError(url);
                return false;
            }
            return null; // not valid JSON
        }

        // An extended manifest arriving is the start of a new source, so drop what
        // the previous one left behind.
        _forgetSource();
        playheadClock.forget();

        if (!defenseRegistry.addExtendedManifest(extended)) {
            logger.debug('Extended manifest rejected by DefenseRegistry');
            if (strict) {
                _triggerStrictModeError(url);
                return false;
            }
            return null;
        }

        // Everything that depends on the MPD's own structure - thumbnail tracks,
        // sidecar text, XLink, DRM, content steering, DVB reporting - is checked
        // after DashParser has run, by rejectIfUnshapedTracks(), rejectIfManifestMismatch(),
        // rejectIfTitleShapesTraffic(), and rejectIfSideChannels(). The checks below need
        // only the settings.
        if (displacedOverrides.length > 0) {
            if (strictMode !== DodgeConstants.STRICT_MODE.NONE) {
                logger.error('Dodge does not run in ' + displacedOverrides.join(', ') +
                    ', which the application extended first; blocking playback');
                _triggerStrictModeError(url);
                return false;
            }
            logger.warn('Dodge does not run in ' + displacedOverrides.join(', ') + ', which the application extended first');
        }

        if (strictMode === DodgeConstants.STRICT_MODE.NONE) {
            logger.warn('Dodge strictMode is disabled, undefended representations will fall back to vanilla dash.js without any defense!');
        }

        // Read through the resolver rather than comparing the raw setting: an
        // unusable value disables padding exactly as 0 does, but every
        // comparison against NaN or a string is false, so a raw `<= 0` 
        // gate would wave the misconfiguration through.
        // With padding off, every request's own length is on the wire.
        if (strictMode !== DodgeConstants.STRICT_MODE.NONE &&
                resolveNumericSetting(settings, 'paddingLengthBase').value <= 0) {
            logger.error('dodge.paddingLengthBase is not set to a positive number, request wire sizes are not ' +
                'normalized, rejected by strict mode ' + strictMode);
            _triggerStrictModeError(url);
            return false;
        }

        if (strictMode !== DodgeConstants.STRICT_MODE.NONE && _isCmcdInForce()) {
            if (strictMode === DodgeConstants.STRICT_MODE.MAX &&
                    settings.get().streaming.cmcd.mode === Constants.CMCD_MODE_HEADER) {
                logger.error('CMCD in header mode adds request headers that make the browser send a CORS preflight ' +
                    'before each cross-origin request, which the padding does not reach, rejected by strict mode max');
                _triggerStrictModeError(url);
                return false;
            }
            logger.warn('CMCD is enabled during Dodge playback - CMCD data is encrypted and is unlikely to aid ' +
                'passive fingerprinting; nor/nrr fields are suppressed');
        }

        // The player settings that would make the traffic follow a member's own media, held for this source only: a
        // page that also plays MPDs of its own plays them with its own settings.
        sourceSettingsHold.hold();

        // In 'max' mode, warn about settings that the defense designer
        // may want to change manually for strict threat models. These are
        // not changed automatically because they are standard dash.js
        // settings that can be set via updateSettings.
        if (strictMode === DodgeConstants.STRICT_MODE.MAX) {
            if (settings.get().streaming.retryAttempts[HTTPRequest.MEDIA_SEGMENT_TYPE] > 0 ||
                settings.get().streaming.retryAttempts[HTTPRequest.INIT_SEGMENT_TYPE] > 0) {
                logger.warn('strictMode max: segment retry attempts > 0, consider setting to 0 for plausible deniability against active attacks');
            }
            if (settings.get().streaming.utcSynchronization.enableBackgroundSyncAfterSegmentDownloadError) {
                logger.warn('strictMode max: background UTC sync on segment download error is enabled, consider disabling for plausible deniability against active attacks');
            }
            if (settings.get().streaming.applyContentSteering) {
                logger.warn('strictMode max: content steering is enabled, consider disabling to reduce extra traffic');
            }
        }

        defenseRegistry.setStrictModeAtLoad(strictMode);
        manifestGates.setStartBaseUri(extended['start']['base_uri']);

        return {
            mpd: extended['start']['mpd'],
            baseUri: extended['start']['base_uri'],
        };
    }

    /**
     * Whether the player's CMCD settings turn CMCD on, by the rule dash.js's
     * `CmcdModel.isCmcdEnabled()` applies to them: on, with at least one
     * request type it supports and one key it implements. CmcdModel is not
     * asked itself, since the Dodge bundle's own copy of FactoryMaker would
     * hand back an instance of its own, not the player's. The MPD's own CMCD
     * parameters are refused while they can act.
     *
     * @returns {boolean}
     */
    function _isCmcdInForce() {
        const cmcd = settings.get().streaming.cmcd;
        if (!cmcd || !cmcd.enabled) {
            return false;
        }
        const requests = cmcd.includeInRequests || [];
        if (!requests.some(type => Constants.CMCD_AVAILABLE_REQUESTS.includes(type))) {
            return false;
        }
        const keys = cmcd.enabledKeys || [];
        return keys.length === 0 || keys.some(key => Constants.CMCD_AVAILABLE_KEYS.includes(key) ||
            (cmcd.version === 2 && Constants.CMCD_V2_AVAILABLE_KEYS.includes(key)));
    }

    // ************************************************************************
    // THE GATES OF A PARSED MANIFEST (manifest/ManifestGates.js)
    // ************************************************************************

    /**
     * Every gate that runs on the parsed manifest, in one call: ManifestLoader calls it right after DashParser has
     * run and stops loading when it returns true.
     * @param {Object} manifest - Manifest as parsed by DashParser.
     * @param {string} [url] - Original request URL, for the error message.
     * @returns {boolean} True when a gate refused the manifest.
     */
    function rejectParsedManifest(manifest, url) {
        return manifestGates.rejectParsedManifest(manifest, url);
    }

    /**
     * Refuse a defended source once the device's capability check has removed a representation its plan defends or
     * fetches from. StreamController calls it once CapabilitiesFilter has run, and composes no streams when it
     * refuses.
     * @param {Object} manifest - The manifest as CapabilitiesFilter left it.
     * @returns {boolean} True when refused.
     */
    function rejectIfFilteredRepresentations(manifest) {
        return manifestGates.rejectIfFilteredRepresentations(manifest);
    }

    /**
     * Refuse, under 'manifest' and 'max', a source MediaPlayer is handed as a parsed manifest object.
     * @returns {boolean} True when refused and the source must not be loaded.
     */
    function rejectManifestObject() {
        return manifestGates.rejectManifestObject();
    }

    // The gates rejectParsedManifest runs, each on its own: only the unit tests call these.

    function rejectIfSideChannels(manifest, url) {
        return manifestGates.rejectIfSideChannels(manifest, url);
    }

    function rejectIfDynamic(manifest, url) {
        return manifestGates.rejectIfDynamic(manifest, url);
    }

    function rejectIfTitleShapesTraffic(manifest, url) {
        return manifestGates.rejectIfTitleShapesTraffic(manifest, url);
    }

    function rejectIfRangeDiscovery(manifest, url) {
        return manifestGates.rejectIfRangeDiscovery(manifest, url);
    }

    function rejectIfUnshapedTracks(manifest, url) {
        return manifestGates.rejectIfUnshapedTracks(manifest, url);
    }

    function rejectIfManifestMismatch(manifest, url) {
        return manifestGates.rejectIfManifestMismatch(manifest, url);
    }

    function rejectIfSameOriginMedia(manifest, url) {
        return manifestGates.rejectIfSameOriginMedia(manifest, url);
    }

    // ************************************************************************
    // STRICT-MODE REFUSALS AT RUNTIME
    // ************************************************************************

    /**
     * In every strict mode, a request the padding cannot bring
     * to a length every draw reaches is not sent: its own URL and Range
     * header would be on the wire. A media or init request stalls its stream,
     * and the first one a stream refuses is reported to the application, which
     * would otherwise see the player loading for good; a request of no stream,
     * the manifest's, refuses the source.
     *
     * @param {Object} [request] - The FragmentRequest, absent for a manifest request.
     * @param {string} url - The request URL, for the error message.
     * @returns {boolean} True when the request must not be sent.
     */
    function refuseUnpaddedRequest(request, url) {
        if (getStrictMode() === DodgeConstants.STRICT_MODE.NONE) {
            return false;
        }
        const streamInfo = request && request.representation && request.representation.mediaInfo
            ? request.representation.mediaInfo.streamInfo : null;
        if (streamInfo && request.mediaType) {
            const stalled = _getOrCreateStreamState(streamInfo.id).stalled;
            const isFirst = !stalled.has(request.mediaType);
            stalled.add(request.mediaType);
            logger.error(request.mediaType + ' request is longer than dodge.paddingLengthBase, so its own length ' +
                'would be on the wire; not sent, stalling to preserve defense pattern. URL: ' + url);
            if (isFirst) {
                eventBus.trigger(events.ERROR, {
                    error: new DashJSError(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE,
                        DodgeErrors.DODGE_STRICT_MODE_ERROR_MESSAGE + ' A ' + request.mediaType +
                        ' request is longer than dodge.paddingLengthBase: ' + url)
                });
            }
        } else {
            logger.error('Request is longer than dodge.paddingLengthBase, so its own length would be on the wire; ' +
                'not sent. URL: ' + url);
            _triggerStrictModeError(url);
        }
        return true;
    }

    /**
     * An application's retrieveManifest() or refreshManifest() while a defended
     * source is in force. dash.js hands a retrieved manifest to the playing
     * source's ManifestUpdater as an update of that source, and an extended
     * manifest, retrieved or refreshed, is a new source here, which drops the
     * plan, the partial segments, and the playhead clock of the one playing.
     * Refused under every strict mode before anything is requested; under
     * `strictMode: false`, warned and loaded. Playback goes on either way, so
     * no ERROR event is raised: the refusal goes to the application's callback.
     *
     * @param {string} [url] - The manifest asked for, for the message.
     * @returns {DashJSError|null} The refusal, or null to go ahead.
     */
    function refuseManifestReload(url) {
        if (!defenseRegistry.hasContent()) {
            return null;
        }
        const what = url ? 'the manifest at ' + url : 'the source\'s manifest again';
        if (getStrictMode() === DodgeConstants.STRICT_MODE.NONE) {
            logger.warn('Loading ' + what + ' while a defended source plays: dash.js updates the playing ' +
                'source with it, and an extended manifest replaces its defense');
            return null;
        }
        logger.error('Not loading ' + what + ' while a defended source plays: dash.js would update the playing ' +
            'source with it, and an extended manifest would replace its defense');
        return new DashJSError(
            DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE,
            'DODGE_STRICT_MODE_ERROR: a manifest was asked for while a defended source plays: ' +
                (url || '(the source)')
        );
    }

    function _triggerStrictModeError(url) {
        logger.error('Dodge strict mode is enabled and no valid extended manifest at ' + (url || '(unknown URL)') + ', blocking playback');

        const error = new DashJSError(
            DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE,
            DodgeErrors.DODGE_STRICT_MODE_ERROR_MESSAGE + (url || '')
        );

        eventBus.trigger(events.INTERNAL_MANIFEST_LOADED, {
            manifest: null,
            error: error
        });
        eventBus.trigger(events.ERROR, { error: error });
    }

    /**
     * Diagnostic warning when a NEED_KEY event fires during defended
     * playback. DRM is allowed in all modes but the defense designer
     * should be aware.
     */
    function _onNeedKey() {
        if (!defenseRegistry.hasContent()) {
            return;
        }

        if (getStrictMode() !== DodgeConstants.STRICT_MODE.NONE) {
            logger.warn('DRM key request detected during defended playback, DRM has not been tested with defenses');
        }
    }

    /**
     * Diagnostic warning when a DRM key session is created during
     * defended playback. DRM is allowed in all modes but the defense
     * designer should be aware.
     */
    function _onKeySessionCreated(e) {
        if (e.error || !defenseRegistry.hasContent()) {
            return;
        }

        if (getStrictMode() !== DodgeConstants.STRICT_MODE.NONE) {
            logger.warn('DRM key session created during defended playback, license requests may leak content-identifying information');
        }
    }

    // ************************************************************************
    // STREAM STATE, THE SWITCH GUARD AND PADDING
    // ************************************************************************

    /**
     * Get the number of partial responses, pending init events, and pending
     * media events for a stream.
     */
    function getStreamStats(streamId) {
        const state = _getOrCreateStreamState(streamId);
        const { partialSegments, pendingInit, pendingMedia } = state;

        return {
            partialSegments: partialSegments.length,
            pendingInit: pendingInit.length,
            pendingMedia: pendingMedia.length
        }
    }

    /**
     * Cycle position of the last data request whose response has arrived, for
     * one media type and home representation of a stream, or -1.
     *
     * @param {string} streamId
     * @param {string} mediaType
     * @param {string} label - Home representation id.
     * @returns {number}
     */
    function getLastCompletedCycle(streamId, mediaType, label) {
        const state = streamState.get(streamId);
        const lastCompleted = state ? state.lastCompleted.get(mediaType + ':' + label) : undefined;
        return lastCompleted === undefined ? -1 : lastCompleted;
    }

    /**
     * The switch ABR's check makes (AbrController._applySwitchGuard). A defended stream that resumes several bursts
     * back on a switch switches up only once its buffer covers the refetch (shouldHoldSwitch): the representation is
     * ABR's choice itself, else the highest one between the current one and the choice whose switch the buffer covers,
     * else the current one. A switch down is held only once the stream has released every segment (the end-of-content
     * hold); otherwise only switches up are lowered or held. The guard reads what ABR itself reads: the buffer level
     * (the level against the playhead clock for a defended stream), the safe throughput and the mean request latency.
     *
     * @param {Object} switchRequest
     * @param {string} switchRequest.streamId
     * @param {string} switchRequest.type
     * @param {Object} switchRequest.from - The representation playing.
     * @param {Object} switchRequest.to - ABR's choice.
     * @param {Object} switchRequest.abrController - The player's AbrController, for the representations between.
     * @param {Object} switchRequest.dashMetrics - Where ABR reads the buffer level.
     * @param {Object} switchRequest.throughputController - Where ABR reads the throughput and the latency.
     * @returns {Object} The representation to switch to, `from` for none.
     */
    function applySwitchGuard({ streamId, type, from, to, abrController, dashMetrics, throughputController }) {
        const abrInputs = {
            bufferLevel: dashMetrics.getCurrentBufferLevel(type),
            throughputInKbit: throughputController.getSafeAverageThroughput(type),
            latencyInMs: throughputController.getAverageLatency(type)
        };
        const representationsBetween = abrController.getPossibleVoRepresentationsFilteredBySettings(to.mediaInfo, true)
            .filter((r) => r.bandwidth > from.bandwidth && r.bandwidth < to.bandwidth)
            .sort((a, b) => b.bandwidth - a.bandwidth);
        for (const candidate of [to].concat(representationsBetween)) {
            if (!instance.shouldHoldSwitch(streamId, type, from, candidate, abrInputs)) {
                return candidate;
            }
        }
        return from;
    }

    /**
     * Whether ABR's switch of a defended stream from `from` to `to` waits.
     *
     * @param {string} streamId
     * @param {string} mediaType
     * @param {Object} from - The representation playing.
     * @param {Object} to - The representation ABR chose.
     * @param {{bufferLevel: number, throughputInKbit: number, latencyInMs: number}} abrInputs - What ABR read.
     * @returns {boolean}
     */
    function shouldHoldSwitch(streamId, mediaType, from, to, abrInputs) {
        if (!from || !to || from.id === to.id) {
            return false;
        }
        // Both representations must be defended; otherwise never hold.
        const period = to.adaptation && to.adaptation.period ? to.adaptation.period.index : null;
        const fromStream = defenseRegistry.getDefendedStreamInfo(from.id, period);
        const toStream = defenseRegistry.getDefendedStreamInfo(to.id, period);
        if (!fromStream || !toStream) {
            return false;
        }
        // Cursor: the next position to complete. If no buffer directive releases anything
        // from there on, a segment or a trailing index (every member of a set reaches that
        // point at the same request), hold every switch: the plan has nothing left to refetch.
        const position = getLastCompletedCycle(streamId, mediaType, from.id) + 1;
        if (getReleaseCycleIndex(fromStream, getReleasedFloor(fromStream, position)) < 0) {
            logger.debug('Holding the ' + mediaType + ' switch from ' + from.id + ' to ' + to.id +
                ': the last buffer directive has gone out');
            return true;
        }
        // Never hold: a switch down, a target stream without prefetchBursts, or a switch before
        // playback when a start level (initialBufferLevel) makes the player wait for the refetch
        // anyway (it only lengthens startup).
        const isBeforePlayback = isNaN(playheadClock.getTime(Date.now() / 1000));
        if (!(to.bandwidth > from.bandwidth) || !(toStream['prefetchBursts'] > 0) ||
                (isBeforePlayback && settings.get().streaming.buffer.initialBufferLevel > 0)) {
            return false;
        }
        // Mean wait the scheduler adds before each request: base + half the random part.
        const waitInMs = resolveNumericSetting(settings, 'scheduleWaitBase').value +
            resolveNumericSetting(settings, 'scheduleWaitRandom').value / 2;
        // Price the switch from what it would resume for. In a resume's refetch, the cursor stands
        // behind the floor that resume was made for, and a switch there resumes for that floor
        // (DashHandler.getSwitchFloor), whose refetch can be longer than the cursor's.
        const sp = _getStreamProcessor(mediaType, streamId);
        const dashHandler = sp ? sp.getDashHandler() : null;
        const switchFloor = dashHandler ? dashHandler.getSwitchFloor() : -Infinity;
        const floorReleasePosition = switchFloor > getReleasedFloor(fromStream, position)
            ? getReleaseCycleIndex(fromStream, switchFloor)
            : -1;
        const pricedPosition = floorReleasePosition >= 0 ? floorReleasePosition : position;
        const dryTimeInSeconds = getSwitchDryTimeInSeconds(fromStream, toStream, pricedPosition,
            { throughputInKbit: abrInputs.throughputInKbit, latencyInMs: abrInputs.latencyInMs, waitInMs });
        // Allow when the cost is unknown, or the buffer covers the refetch (dry time) plus one
        // more segment.
        if (dryTimeInSeconds === null || abrInputs.bufferLevel >= dryTimeInSeconds + (to.segmentDuration || 0)) {
            return false;
        }
        logger.debug('Holding the ' + mediaType + ' switch from ' + from.id + ' to ' + to.id + ': its refetch takes about ' +
            dryTimeInSeconds.toFixed(1) + ' s at ' + Math.round(abrInputs.throughputInKbit) + ' kbit/s, with ' +
            abrInputs.bufferLevel.toFixed(1) + ' s buffered');
        return true;
    }

    /**
     * True when this stream and media type cannot go on with its cycles (a
     * cycle names a segment that cannot be fetched, or a response is not the
     * length its range asks for), so nothing further should be scheduled for it.
     *
     * Read by DodgeScheduleControllerOverride, which is where the stall has to
     * be enforced: the paths that restart the schedule timer do not all consult
     * the fields `_onFragmentLoadingCompleted` clears.
     *
     * @param {string} streamId - Stream the request belonged to.
     * @param {string} mediaType - Media type the request belonged to.
     * @returns {boolean}
     */
    function isStalled(streamId, mediaType) {
        const state = streamState.get(streamId);
        return !!state && state.stalled.has(mediaType);
    }

    /**
     * When the last response of a defended stream's media type arrived, in
     * wall-clock milliseconds, until a schedule tick has run after it; NaN
     * otherwise. The schedule override measures the wait before the next
     * request from it, so that what a member's appends take after the
     * response, which depends on its own segments, does not move the request.
     * @param {string} streamId
     * @param {string} mediaType
     * @returns {number}
     */
    function getResponseTimeInMs(streamId, mediaType) {
        const state = streamState.get(streamId);
        const timeInMs = state ? state.responseTimesInMs.get(mediaType) : undefined;
        return timeInMs === undefined ? NaN : timeInMs;
    }

    /**
     * When the latest response to a cycle of any stream arrived, NaN before the first. A period that loads while the
     * one before it plays starts once that one's last segment is appended, a moment its size sets, and its streams'
     * first requests go out the wait after the period before's last response instead (DodgeScheduleControllerOverride).
     * @returns {number}
     */
    function getLatestResponseTimeInMs() {
        return latestResponseTimeInMs;
    }

    /**
     * A schedule tick has run: the wait after the last response is over.
     * @param {string} streamId
     * @param {string} mediaType
     */
    function clearResponseTime(streamId, mediaType) {
        const state = streamState.get(streamId);
        if (state) {
            state.responseTimesInMs.delete(mediaType);
        }
    }

    /**
     * Record that this stream and media type can no longer run its cycles.
     *
     * `_onFragmentLoadingCompleted` records the two response-side conditions
     * itself. This is the entry point for the request side, where
     * DodgeDashHandlerOverride finds that a cycle names a segment the
     * presentation does not contain and so can never be fetched. Same
     * consequence either way: the defense runs correctly or not at all, and a
     * stream that cannot run its cycles must stop rather than fall back to
     * whatever vanilla dash.js would have requested.
     *
     * The flag lives with the rest of the per-stream state, so a teardown, a
     * reset, or a new extended manifest clears it along with everything else.
     *
     * @param {string} streamId - Stream that cannot continue.
     * @param {string} mediaType - Media type that cannot continue.
     * @param {string} [reason] - Detail for the error log.
     */
    function recordStall(streamId, mediaType, reason) {
        const state = _getOrCreateStreamState(streamId);
        if (state.stalled.has(mediaType)) {
            return;
        }
        state.stalled.add(mediaType);
        logger.error(mediaType + ' cannot continue its cycles; stalling to preserve defense pattern' +
            (reason ? '. ' + reason : ''));
    }

    /**
     * True when at least one active stream processor is running a Dodge
     * defense. False when the module is loaded but no extended manifest is
     * active, or when all stream processors fell back to vanilla DASH.
     * @returns {boolean}
     */
    function isDodgeActive() {
        return streamController.getActiveStreamProcessors().some((sp) => {
            const dashHandler = sp.getDashHandler();
            return !!dashHandler && dashHandler.getIsDefended();
        });
    }

    /**
     * Whether a request was built from one of the plan's cycles (the
     * DashHandler override sets `full` or `padding` on every one), rather than
     * by dash.js.
     * @param {object} [request] - A FragmentRequest.
     * @returns {boolean}
     */
    function isCycleRequest(request) {
        return !!request && (request.full !== undefined || request.padding !== undefined);
    }

    /**
     * Whether the loader overrides pad a request: every request while
     * the source is an extended manifest, from the moment
     * tryProcessExtendedManifest() accepts it until the source is torn down,
     * and a manifest request when strictMode is 'manifest' or 'max', which
     * play nothing but extended manifests.
     * @param {object} [request] - The request HTTPLoader hands the loader
     * (`commonMediaRequest.customData.request`).
     * @returns {boolean}
     */
    function shouldPadRequest(request) {
        if (defenseRegistry.hasContent()) {
            return true;
        }
        const strictMode = getStrictMode();
        return !!request && request.type === HTTPRequest.MPD_TYPE &&
            (strictMode === DodgeConstants.STRICT_MODE.MANIFEST || strictMode === DodgeConstants.STRICT_MODE.MAX);
    }

    // ************************************************************************
    // THE END OF PLAYBACK AND OF EACH PERIOD (playback/PlaybackEnd.js)
    // ************************************************************************

    /**
     * Whether Dodge playback is in the trailing padding phase (MediaPlayer.isDodgeTrailing).
     * @returns {boolean}
     */
    function isDodgeTrailing() {
        return playbackEnd.isDodgeTrailing();
    }

    /**
     * Whether playback must not end yet: StreamController does not end it, and the gap controller does not jump to
     * the stream's end, while it is true. Asked where a period other than the last waits for the playhead clock, it
     * has the clock looked at again until it gets there.
     * @returns {boolean}
     */
    function holdsPlaybackEnd() {
        return playbackEnd.holdsPlaybackEnd();
    }

    /**
     * Whether a jump of the gap controller waits for Dodge (DodgeGapControllerOverride).
     * @param {Object} jump - `{ isToNextRange, toInSeconds, fromInSeconds }`, as the gap controller asks.
     * @returns {boolean}
     */
    function holdsGapJump(jump) {
        return playbackEnd.holdsGapJump(jump);
    }

    /**
     * The element's buffered ranges (DodgeBufferControllerOverride.playFromPeriodStart).
     * @returns {TimeRanges|null}
     */
    function getElementBufferedRanges() {
        return playbackEnd.getElementBufferedRanges();
    }

    /**
     * Whether the element stands right before a hole in what it can play
     * (DodgeGapControllerOverride._shouldIgnoreSeekingState).
     * @returns {boolean}
     */
    function isSeekingBeforeHole() {
        return playbackEnd.isSeekingBeforeHole();
    }

    /**
     * Notes that the element has been put at the end of its media where the playhead clock got to the end of the plan
     * (DodgeBufferControllerOverride.playToTheEnd).
     */
    function markPlaybackAtPlanEnd() {
        playbackEnd.markPlaybackAtPlanEnd();
    }

    /**
     * Whether the element has been put at the end of the plan, and no seek of the viewer's has come since
     * (DodgeGapControllerOverride).
     * @returns {boolean}
     */
    function isPlaybackAtPlanEnd() {
        return playbackEnd.isPlaybackAtPlanEnd();
    }

    // ************************************************************************
    // PLANS GENERATED DURING PLAYBACK, AND THE LIFECYCLE
    // ************************************************************************

    /**
     * Append data cycles to a progressive stream at runtime.
     * Delegates to DefenseRegistry.appendDataCycles. The append is atomic and
     * self-contained: a rejected batch changes nothing.
     * @param {string} label - Stream label (representation ID).
     * @param {number|null} periodIndex - Optional period index for multi-period MPDs.
     * @param {Array} cycles - Data cycles to append.
     * @returns {boolean} True if the batch was accepted.
     */
    function appendDataCycles(label, periodIndex, cycles) {
        return defenseRegistry.appendDataCycles(label, periodIndex, cycles);
    }

    /**
     * Finalize a progressive stream: append optional trailing
     * padding cycles and clear the progressive flag so the override finishes
     * (rather than stalls) when it runs off the end of the data. Delegates to
     * DefenseRegistry.finalizeStream.
     * @param {string} label - Stream label (representation ID).
     * @param {number|null} periodIndex - Optional period index for multi-period MPDs.
     * @param {Array} [paddingCycles] - Trailing padding cycles to append.
     * @returns {boolean} True if the stream was finalized.
     */
    function finalizeStream(label, periodIndex, paddingCycles) {
        return defenseRegistry.finalizeStream(label, periodIndex, paddingCycles);
    }
    
    // A page that plays the next video at `ended` attaches it to the same player, which tears the streams down without
    // a reset: the end of the plan goes with them, or the gap controller would jump no gap of the next source.
    function _onStreamTeardownComplete() {
        sourceSettingsHold.release();
        _forgetPlayback();
        if (!defenseRegistry.hasContent() && streamState.size === 0) {
            return;
        }
        logger.debug('Source torn down, dropping the defense set it was loaded with');
        _forgetSource();
    }

    // What a source leaves behind: its defense, what the gates read of its MPD, and its streams' state.
    function _forgetSource() {
        defenseRegistry.reset();
        manifestGates.forget();
        streamState.clear();
    }

    // Where playback stood: the playhead clock and where it starts, the latest seek, the end of the plan and of a
    // period, and the latest response.
    function _forgetPlayback() {
        playheadClock.forget();
        playheadClockSync.forget();
        playbackEnd.forget();
        latestResponseTimeInMs = NaN;
    }

    function reset() {
        eventBus.off(events.FRAGMENT_LOADING_COMPLETED, _onFragmentLoadingCompleted, instance);
        eventBus.off(events.INIT_FRAGMENT_PARTIAL, _onPartialSegment, instance);
        eventBus.off(events.MEDIA_FRAGMENT_PARTIAL, _onPartialSegment, instance);
        eventBus.off(events.PADDING_LOADED, _onPaddingLoaded, instance);
        eventBus.off(events.REPRESENTATION_SWITCHED, _onRepresentationSwitched, instance);
        eventBus.off(events.BUFFER_REPLACEMENT_STARTED, _onBufferReplacementStarted, instance);
        eventBus.off(events.STREAM_DEACTIVATED, _onStreamDeactivated, instance);
        eventBus.off(events.STREAM_TEARDOWN_COMPLETE, _onStreamTeardownComplete, instance);
        eventBus.off(events.INITIAL_STREAM_SWITCH, playheadClockSync.onInitialStreamSwitch, instance);
        eventBus.off(events.PLAYBACK_STARTED, playheadClockSync.onPlaybackStarted, instance);
        eventBus.off(events.PLAYBACK_PLAYING, playheadClockSync.onPlaybackPlaying, instance);
        eventBus.off(events.PLAYBACK_PAUSED, playheadClockSync.onPlaybackPaused, instance);
        eventBus.off(events.PLAYBACK_SEEKING, _onPlaybackSeeking, instance);
        eventBus.off(events.PLAYBACK_RATE_CHANGED, playheadClockSync.onPlaybackRateChanged, instance);
        eventBus.off(events.PLAYBACK_ENDED, playbackEnd.onPlaybackEnded, instance);
        eventBus.off(events.PERIOD_SWITCH_COMPLETED, playbackEnd.onPeriodSwitchCompleted, instance);
        eventBus.off(events.STREAM_BUFFERING_COMPLETED, playbackEnd.onStreamBufferingCompleted, instance);
        eventBus.off(events.SETTING_UPDATED_ABR_ACTIVE_RULES, sourceSettingsHold.keepUnsupportedAbrRulesOff, instance);
        sourceSettingsHold.release();
        if (events.NEED_KEY) {
            eventBus.off(events.NEED_KEY, _onNeedKey, instance);
        }
        if (events.KEY_SESSION_CREATED) {
            eventBus.off(events.KEY_SESSION_CREATED, _onKeySessionCreated, instance);
        }
        _forgetSource();
        _forgetPlayback();
    }

    // ************************************************************************
    // THE PLAYHEAD CLOCK (playback/PlayheadClock.js, playback/PlayheadClockSync.js)
    // ************************************************************************

    /**
     * The playhead a player without holes would have, which a defended stream's
     * buffer controller measures its level against (playback/PlayheadClock.js).
     * One per player, since the media types share the playhead. Read by the buffer controller and DashHandler
     * overrides.
     * @returns {Object}
     */
    function getPlayheadClock() {
        return playheadClock;
    }

    /**
     * Where the playhead clock stood when the latest seek of the viewer's moved it, in seconds; NaN before one, and
     * where playback had not started (DodgeBufferControllerOverride.hasBufferAtTime).
     * @returns {number}
     */
    function getViewerSeekFrom() {
        return playheadClockSync.getViewerSeekFrom();
    }

    /**
     * Where the playhead clock will start at the first play, which a defended stream measures its level from until
     * playback starts (DodgeBufferControllerOverride); NaN where it is not known, and once the source has played.
     * @returns {number}
     */
    function getClockStartInSeconds() {
        return playheadClockSync.getClockStartInSeconds();
    }

    /**
     * Whether the extended manifest defends `representation`, by the lookup a
     * stream's handler makes at the stream's first request
     * (DashHandler.updateDefendedStreamInfo). A stream that starts during
     * playback, the next period's, can report a buffer level before that
     * request, and that level is measured against the playhead clock as its
     * later ones are, or it would follow the real playhead, and with it each
     * member's own holes. Read by the buffer controller and schedule controller overrides, and by
     * playback/PlaybackEnd.js.
     * @param {Object} representation
     * @returns {boolean}
     */
    function isDefendedRepresentation(representation) {
        return !!(representation && representation.adaptation && representation.adaptation.period &&
            defenseRegistry.getDefendedStreamInfo(representation.id, representation.adaptation.period.index));
    }

    // Not triggered for an internal seek, which is how the gap controller jumps a hole: a seek of the viewer's moves
    // the clock, takes the element off the end of the plan, and lets a period ended on the clock end again.
    function _onPlaybackSeeking(e) {
        playheadClockSync.onPlaybackSeeking(e);
        playbackEnd.onPlaybackSeeking();
        // BOLA resets its state at the same event: a refetch's buffer directives must not take it back to where the
        // plan was before the seek.
        streamState.forEach(state => state.directivePositions.clear());
    }

    // ************************************************************************
    // SCHEDULING AND DODGE EVENTS
    // ************************************************************************

    /**
     * A media type's stream processor in the stream `streamId`, or in the active stream when no stream is named.
     * dash.js loads a multi-period presentation's next period while the one before it plays, so a response, and the
     * switch its ABR check asks about, can belong to a stream that is not the active one; a stream the stream
     * controller no longer knows, a period torn down since, has none, so that what its response sets in
     * motion does not act on the period that plays.
     * @param {string} mediaType
     * @param {string} [streamId]
     * @returns {Object|null}
     */
    function _getStreamProcessor(mediaType, streamId) {
        if (!mediaType) {
            return null;
        }
        let processors = streamController.getActiveStreamProcessors();
        if (streamId) {
            const stream = streamController.getStreamById(streamId);
            processors = stream ? stream.getStreamProcessors() : [];
        }
        return processors.find(sp => sp.getType() === mediaType) || null;
    }

    /**
     * A media type's BufferController in a stream, the active one if none is given, or null. A multi-period
     * presentation loads its next period while the one before it plays, each with buffer controllers of its own.
     * @param {string} mediaType
     * @param {string} [streamId]
     * @returns {Object|null}
     */
    function getBufferController(mediaType, streamId) {
        const sp = _getStreamProcessor(mediaType, streamId);
        return sp ? sp.getBufferController() : null;
    }

    /**
     * Record a media type's buffer level again, now, where its stream's SourceBuffer can still be read: dash.js's
     * level metric is the one last recorded, at the stream's own appends and the element's timeupdate, moments of
     * each member's own (DodgeBolaRuleOverride).
     * @param {string} mediaType
     * @param {string} [streamId] - The active stream's where none is given.
     */
    function refreshBufferLevel(mediaType, streamId) {
        const controller = getBufferController(mediaType, streamId);
        if (controller && controller.updateBufferLevel && areBufferRangesReadable(controller)) {
            controller.updateBufferLevel();
        }
    }

    /**
     * Tell a media type's ScheduleController which representation the
     * SourceBuffer is initialized for.
     *
     * DodgeBufferControllerOverride appends a sibling representation's init
     * segment to the real SourceBuffer as part of a quality override, and
     * StreamProcessor._onBytesAppended records whichever representation that
     * init belonged to, then starts the schedule timer. Between that append and
     * the home init going back in, the ScheduleController believes the active
     * representation still needs an init segment. A tick landing in that window
     * finds the init cycles used up, calls restartInitCycles(), and replays the
     * whole init sequence on the wire.
     *
     * The override calls this the moment the alternate init is appended, so the
     * window closes before any timer can run.
     *
     * @param {string} mediaType - Media type the SourceBuffer belongs to.
     * @param {string} representationId - Representation it is initialized for.
     * @param {string} [streamId] - Stream the SourceBuffer belongs to; the active one if not given.
     */
    function setLastInitializedRepresentation(mediaType, representationId, streamId) {
        const sp = _getStreamProcessor(mediaType, streamId);
        if (sp) {
            const sc = sp.getScheduleController();
            if (sc) {
                sc.setLastInitializedRepresentationId(representationId);
            }
        }
    }

    /**
     * Re-arm the schedule timer for a media type of the stream a response belongs to.
     */
    function _schedule(checkQuality, mediaType, streamId) {
        const sp = _getStreamProcessor(mediaType, streamId);
        if (sp) {
            const sc = sp.getScheduleController();
            if (sc) {
                sc.setShouldCheckPlaybackQuality(checkQuality);
                sc.startScheduleTimer(0);
            }
        }
    }

    /**
     * Drop what the media type `mediaType` of the stream `streamId` (every media
     * type where none is named) has assembled and not yet released, or collected
     * in pieces. Where the buffer is cleared, that covers media that is no longer
     * to go in, and the plan fetches again what it needs from where it resumes.
     * @param {string} streamId
     * @param {string} [mediaType]
     */
    function dropQueued(streamId, mediaType) {
        const state = streamState.get(streamId);
        if (!state) {
            return;
        }
        const isDropped = (entryMediaType) => mediaType === undefined || entryMediaType === mediaType;
        _spliceOut(state.pendingInit, (entry) => isDropped(entry.mediaType));
        _spliceOut(state.pendingMedia, (entry) => isDropped(entry.mediaType));
        _spliceOut(state.partialSegments, (piece) => isDropped(piece.request.mediaType));
        _spliceOut(state.upgradePieces, (piece) => isDropped(piece.request.mediaType));
    }

    /**
     * A switch that replaces the buffer (a switch of the audio track, or a
     * quality switch the application forces to replace what is buffered)
     * clears it and asks for media at the playhead. What the media type had
     * queued or in pieces is another track's, or covers media the replacement
     * cleared: it is dropped, and the new plan fetches from the playhead. A
     * seek of the viewer's that clears the buffer drops it too, and so does
     * a switch that keeps the buffer (_onRepresentationSwitched).
     * @param {Object} e
     */
    function _onBufferReplacementStarted(e) {
        dropQueued(e.streamId, e.mediaType);
    }

    /**
     * A period's stream deactivated (one loading ahead when a seek of the
     * viewer's moves elsewhere, the period playback has left, the active one
     * at a track switch that resets the SourceBuffers or at a decode error's
     * recovery, a source torn down) has its stream processors reset, and starts
     * afresh if it comes back: what it had queued or in pieces would be
     * released into the fresh stream's buffer at its first buffer directive.
     * @param {Object} e
     */
    function _onStreamDeactivated(e) {
        if (e && e.streamInfo) {
            dropQueued(e.streamInfo.id);
        }
    }

    /**
     * The home representation is about to change. What the outgoing one left
     * queued, segments whole but not released, goes, and the incoming
     * representation's plan fetches them again: its resume counts the lowest
     * index queued as needed (getLowestQueuedIndex, read by the DashHandler
     * override before this). A plan that fetches ahead can have a segment whole
     * in one member and in pieces still to come in a set-mate; released here,
     * it would raise the first member's level a segment, and its later requests
     * with it.
     *
     * The announcement comes from `updateDefendedStreamInfo`, which StreamProcessor
     * calls before every init and media request and before
     * `appendInitSegmentFromCache`.
     */
    function _onRepresentationSwitched(e) {
        const state = streamState.get(e.streamId);
        if (!state) {
            return;
        }

        // Refetch pieces collected for an upgrade (_collectUpgrade): the switch cuts their segment's refetch short,
        // so they would never complete.
        state.upgradePieces = state.upgradePieces.filter((p) => p.request.mediaType !== e.mediaType);

        // What the outgoing representation queued, whole but not yet released, goes (see above).
        const isOfMediaType = (entry) => entry.mediaType === e.mediaType;
        const stale = _spliceOut(state.pendingInit, isOfMediaType)
            .concat(_spliceOut(state.pendingMedia, isOfMediaType));
        if (stale.length > 0) {
            const reason = e.isAfterClearingSeek ? ', which a seek that cleared the buffer took out' :
                ', which the new representation\'s plan fetches again';
            logger.debug('Dropping ' + stale.length + ' queued ' + e.mediaType + ' segments of representation ' +
                e.previousRepresentationId + reason);
        }
    }

    /**
     * The lowest segment index a stream's media type has queued, whole but not yet released, or Infinity.
     * @param {string} streamId
     * @param {string} mediaType
     * @returns {number}
     */
    function getLowestQueuedIndex(streamId, mediaType) {
        const state = streamState.get(streamId);
        if (!state) {
            return Infinity;
        }
        return state.pendingMedia.reduce((lowest, queued) => (queued.mediaType === mediaType ?
            Math.min(lowest, queued.index) : lowest), Infinity);
    }

    // Partial segment download: start schedule timer. No quality switch after
    // a piece unless it carried a buffer flag, as for padding.
    function _onPartialSegment(e) {
        if (!e.suppress) {
            _schedule(e.bufferFlag || false, e.mediaType, e.streamId);
        }
    }

    // Padding loaded: schedule and update mock buffers
    function _onPaddingLoaded(e) {
        if (!e.suppress) {
            _schedule(e.bufferFlag || false, e.mediaType, e.streamId);
        }

        // Route to buffer controllers for mock buffer management
        const sp = _getStreamProcessor(e.mediaType, e.streamId);
        if (sp) {
            const bc = sp.getBufferController();
            if (bc && bc.onPaddingLoaded) {
                bc.onPaddingLoaded(e);
            }
        }
    }

    // ************************************************************************
    // RESPONSES TO THE PLAN'S CYCLES
    // ************************************************************************

    // A stream's state, made where it has none. The paths that record something of a stream call this, and those that
    // only read go to streamState itself, so that only a stream something has been recorded for has an entry
    // (teardown looks whether there is any).
    function _getOrCreateStreamState(streamId) {
        if (!streamState.has(streamId)) {
            streamState.set(streamId, {
                partialSegments: [],
                pendingInit: [],
                pendingMedia: [],
                stalled: new Set(),
                lastCompleted: new Map(),
                // media type -> when its last response arrived, until a schedule tick has run after it.
                responseTimesInMs: new Map(),
                upgradePieces: [],
                // media type -> the segment index its last buffer directive was reported at.
                directivePositions: new Map(),
            });
        }
        return streamState.get(streamId);
    }

    /**
     * Tell the buffer directive listeners (the BolaRule and InsufficientBufferRule
     * overrides) of a data buffer directive, before what it releases is fired:
     * what ABR's state should hear of the stream in place of its releases. The
     * position is the last segment index the directive releases, or for a trailing
     * directive the trailing index it credits, which counts on from one past the
     * member's last segment; a directive that releases nothing, a resume's refetch,
     * is told at the last position told, as dash.js tells BOLA of a segment fetched
     * again. A trailing directive whose index the buffer controller has credited is
     * a refetch too, as a longer member's directives at that point of the plan
     * release nothing.
     * Each is the same in every member of a set, as the representation is: the
     * one the stream plays, whichever representation the bytes came from.
     *
     * @param {string} streamId
     * @param {Object} request - The request whose response carried the directive.
     * @param {Object[]} releases - What the directive releases, in release order.
     */
    function _reportBufferDirective(streamId, request, releases) {
        if (bufferDirectiveListeners.size === 0) {
            return;
        }
        const positions = _getOrCreateStreamState(streamId).directivePositions;
        let position = request.trailingIndex >= 0 && !_isTrailingIndexCredited(streamId, request) ?
            request.trailingIndex : -1;
        releases.forEach((release) => {
            if (release.event === events.MEDIA_FRAGMENT_LOADED) {
                position = Math.max(position, release.index);
            }
        });
        if (position < 0) {
            // Before a stream's first release, and from a seek of the viewer's to the first release after it, dash.js
            // appends nothing for BOLA to hear either.
            if (!positions.has(request.mediaType)) {
                return;
            }
            position = positions.get(request.mediaType);
        }
        positions.set(request.mediaType, position);

        const representation = request.homeRepresentation || request.representation;
        const report = {
            streamId,
            mediaType: request.mediaType,
            representation,
            start: position * representation.segmentDuration,
            duration: representation.segmentDuration
        };
        bufferDirectiveListeners.forEach(listener => listener(report));
    }

    // Whether the buffer controller has credited the trailing index a trailing buffer directive releases.
    function _isTrailingIndexCredited(streamId, request) {
        const controller = getBufferController(request.mediaType, streamId);
        return !!(controller && controller.isTrailingIndexCredited &&
            controller.isTrailingIndexCredited(request.trailingIndex));
    }

    /**
     * Hear of every data buffer directive of a defended stream.
     *
     * @param {function(Object)} listener - Called with { streamId, mediaType, representation, start, duration }.
     */
    function addBufferDirectiveListener(listener) {
        bufferDirectiveListeners.add(listener);
    }

    function removeBufferDirectiveListener(listener) {
        bufferDirectiveListeners.delete(listener);
    }

    /**
     * A response to a request of the plan (`isCycleRequest`), ahead of FragmentController, which never sees it: what
     * dash.js would do with it is all done here. In order:
     *  1. A failed download is requested again from the plan (_requestFailedCycleAgain), and a response whose length
     *     is not the one its range asks for stalls the stream (_stallOnUnexpectedLength).
     *  2. The response's time and cycle position are recorded (_recordResponse), and the pieces of a refetched
     *     segment are collected for an upgrade (_collectUpgrade).
     *  3. A buffer directive takes what it releases out of the queues (_takeReleased); the response's own piece is
     *     collected, and a segment it completes is released or queued (_routeResponse).
     *  4. The releases are sorted into segment order, ABR's rules are told of the directive
     *     (_reportBufferDirective), and the releases are fired (_fireReleases).
     *  5. The stream's schedule timer is re-armed from this response, or the response's own event is fired.
     * @param {Object} e - FRAGMENT_LOADING_COMPLETED's payload.
     * @private
     */
    function _onFragmentLoadingCompleted(e) {
        // Event propagation may have been stopped.
        if (!e.sender) {
            return;
        }

        const request = e.request;
        const bytes = e.response;
        const isInit = request.isInitializationRequest();
        const strInfo = request.representation.mediaInfo.streamInfo;

        // If no Dodge-specific fields are set, this is a vanilla request.
        // Let FragmentController handle it normally.
        if (!isCycleRequest(request)) {
            return;
        }

        if (e.error) {
            _requestFailedCycleAgain(e, strInfo.id);
            return;
        }

        // Stop propagation; this request will be handled entirely by Dodge.
        e.sender = null;

        if (!bytes || !strInfo) {
            logger.warn('No ' + request.mediaType + ' bytes to push or stream is inactive.');
            return;
        }

        if (_stallOnUnexpectedLength(request, bytes, strInfo.id)) {
            return;
        }

        const state = _getOrCreateStreamState(strInfo.id);
        _recordResponse(state, request, isInit);

        // A demoted request: part of a segment the player already has, refetched
        // after a switch (handled as padding). Its bytes are collected and may
        // replace the buffered copy.
        if (request.demoted && !isInit && !request.homeRepresentationId) {
            _collectUpgrade(state, request, bytes, strInfo.id);
        }

        const releases = _takeReleased(state, request);

        // Accumulate partial responses (skip padding).
        if (!request.padding) {
            state.partialSegments.push({
                request: request,
                response: new Uint8Array(bytes)
            });
        }

        const responseEvent = _routeResponse(state, request, isInit, strInfo.id);

        const hasDataRelease = releases.some(release => release.event === events.MEDIA_FRAGMENT_LOADED);
        // ABR may check quality at every buffer (a response carrying a buffer
        // directive that releases media), never on an init response.
        const isQualityCheckDue = !isInit && isBufferActive(request.buffer);

        // Release order is segment order, not download order. A defense may
        // download segment 3 before segment 2, but the SourceBuffer must still
        // see indices ascending, so the whole set is sorted before it is fired.
        //
        // One release is left unsuppressed, and it is fired last, because
        // it is what re-arms the ScheduleController through the vanilla
        // _onBytesAppended path. After sorting that is the highest index in the
        // set, which is not necessarily the cycle that carried the buffer flag.
        const isResponseReleased = responseEvent.event === events.INIT_FRAGMENT_LOADED ||
            responseEvent.event === events.MEDIA_FRAGMENT_LOADED;
        if (isResponseReleased) {
            releases.push({
                chunk: responseEvent.chunk,
                event: responseEvent.event,
                index: responseEvent.index,
                request: request
            });
        }
        releases.sort(releaseOrder);

        if (isQualityCheckDue) {
            _reportBufferDirective(strInfo.id, request, releases);
        }

        _fireReleases(releases, request, strInfo.id, isResponseReleased);

        if (isResponseReleased) {
            // The wait before the next request runs from this response,
            // so the timer is re-armed here, as for a partial or padding response,
            // and not when the released segments finish appending: that takes each
            // member of a set its own time, and a defended stream's append does not
            // re-arm it (StreamProcessor._onBytesAppended). An alternate
            // representation's init segment is cached and never appended
            // at all.
            _schedule(isQualityCheckDue, request.mediaType, strInfo.id);
        } else {
            eventBus.trigger(responseEvent.event,
                {
                    index: responseEvent.index,
                    representation: request.representation,
                    quality: request.quality,
                    byteLength: bytes.byteLength,
                    trail: request.trail,
                    buffer: request.buffer === true && !hasDataRelease,
                    // Init padding names none.
                    trailingIndex: request.trailingIndex === undefined ? -1 : request.trailingIndex,
                    bufferFlag: isQualityCheckDue,
                    suppress: false
                },
                { streamId: strInfo.id, mediaType: request.mediaType }
            );
        }
    }

    /**
     * A download HTTPLoader has given up on, after its retries. The cycle is requested again
     * after dash.js's retry interval for its type, built from the plan at
     * the same place (the DashHandler override hears of the failure from
     * this same event), as dash.js requests a failed segment again, and the
     * stream does not move on without it: an outage longer than the
     * retries then costs the time it lasts, not the session. Every member
     * of a set under the same network sends the same requests through it.
     *
     * dash.js must not handle the failure itself: it would request whatever
     * it wanted next. Nulling the sender stops FragmentController, but not
     * everything reads that field. StreamProcessor._onFragmentLoadingCompleted
     * does not, and it gates _handleFragmentLoadingError on
     * `e.error && e.request.serviceLocation`. So the service location goes too.
     * @param {Object} e - FRAGMENT_LOADING_COMPLETED's payload.
     * @param {string} streamId
     * @private
     */
    function _requestFailedCycleAgain(e, streamId) {
        const request = e.request;
        e.sender = null;
        e.request.serviceLocation = null;
        const retryIntervalInMs = settings.get().streaming.retryIntervals[request.type];
        logger.warn(request.mediaType + ' download failed after all retries; requesting the same cycle again in ' +
            retryIntervalInMs + ' ms. URL: ' + request.url);
        const sp = _getStreamProcessor(request.mediaType, streamId);
        const sc = sp ? sp.getScheduleController() : null;
        if (sc) {
            sc.startScheduleTimer(retryIntervalInMs);
        }
    }

    /**
     * Stall the stream where a response is not the length its range asks for, and say whether it did.
     *
     * An origin that ignores the Range header answers a range request with
     * the whole resource and a 200, which HTTPLoader accepts as success (it
     * tests for 2xx, never for 206, and reads no Content-Range). Every cycle
     * then fetches its whole segment, so the defense is not running, and
     * assembling from that body would overrun the buffer sized from the
     * declared range and throw out of this handler, which EventBus does not
     * guard. A defense that cannot run correctly must not run at all.
     *
     * A shorter response is the same failure from the other side: a range
     * past the end of the resource, or a file changed since its sizes were
     * measured. Its size on the wire is not the one the plan sent for it,
     * and every other member of the set sends the plan's.
     *
     * The stall is recorded, as for a download that fails for good: returning
     * stops this response, but not the next request. StreamProcessor restarts
     * the schedule timer for text on every fragment completion, before it
     * reads the error or the sender, and a seek or PLAYBACK_STARTED restarts it
     * for any media type.
     * @param {Object} request
     * @param {ArrayBuffer} bytes - The response.
     * @param {string} streamId
     * @returns {boolean} True when the stream is stalled.
     * @private
     */
    function _stallOnUnexpectedLength(request, bytes, streamId) {
        const requested = parseRequestRange(request);
        const requestedLength = requested.end - requested.start + 1;
        if (!(requested.end >= requested.start && bytes.byteLength !== requestedLength)) {
            return false;
        }
        _getOrCreateStreamState(streamId).stalled.add(request.mediaType);
        const cause = bytes.byteLength > requestedLength
            ? 'the origin ignored the Range header, so cycles are fetching whole segments'
            : 'the origin answered the Range header with fewer bytes than the plan measured';
        logger.error(request.mediaType + ' response is ' + bytes.byteLength + ' bytes for a ' +
            requestedLength + '-byte range request; ' + cause + ', and the defense is not running. ' +
            'Stalling. URL: ' + request.url);
        return true;
    }

    // When the response came, which the wait before the next request runs from (getResponseTimeInMs), not from
    // whenever its segments finish appending; and the cycle position a data response completes (the DashHandler
    // override sets cyclePosition).
    function _recordResponse(state, request, isInit) {
        state.responseTimesInMs.set(request.mediaType, Date.now());
        latestResponseTimeInMs = Date.now();
        if (!isInit && request.cyclePosition !== undefined) {
            const homeRepresentationId = request.homeRepresentationId || request.representation.id;
            state.lastCompleted.set(request.mediaType + ':' + homeRepresentationId, request.cyclePosition);
        }
    }

    /**
     * Take what a response's buffer directive releases out of the stream's queues, in completion order, inits first:
     * every queued segment of the media type for a directive of `true`, and the queued media segments whose indices
     * it names for an array of indices, which releases no init segment.
     * @param {Object} state - The stream's state.
     * @param {Object} request - The request whose response carries the directive.
     * @returns {Object[]} The releases taken; none without an active directive.
     * @private
     */
    function _takeReleased(state, request) {
        if (!isBufferActive(request.buffer)) {
            return [];
        }
        const selectiveIndices = Array.isArray(request.buffer) ? new Set(request.buffer) : null;

        // Matched by the home representation: with quality overrides, consecutive cycles carry different
        // representations, all of one defended stream, released together. A switch drains the queue as it happens
        // (_onRepresentationSwitched), so a segment queued by another representation is a response that was in flight
        // when the representation changed. It cannot join this flush: the SourceBuffer parses against the incoming
        // representation's init segment by now, so appending it would need a changeType. It goes, and its segment is
        // fetched again.
        const homeRepId = request.homeRepresentationId || request.representation.id;
        _spliceOut(state.pendingMedia, (event) => {
            const eventHomeRepId = event.homeRepresentationId || event.representationId;
            if (event.mediaType != request.mediaType || eventHomeRepId == homeRepId) {
                return false;
            }
            logger.debug('Discarding ' + request.mediaType + ' segment ' + event.index +
                ' queued by representation ' + eventHomeRepId + ' after the switch to ' + homeRepId);
            return true;
        });
        const media = _spliceOut(state.pendingMedia, (event) => event.mediaType == request.mediaType &&
            (!selectiveIndices || selectiveIndices.has(event.index)));
        const inits = selectiveIndices ? [] :
            _spliceOut(state.pendingInit, (event) => event.mediaType == request.mediaType);
        return inits.concat(media);
    }

    /**
     * Take the entries `isTaken` picks out of a queue, and give them back in queue order. The queue is walked from its
     * end, so that entries are spliced out as they are found.
     * @param {Array} queue
     * @param {function(Object): boolean} isTaken
     * @returns {Array}
     * @private
     */
    function _spliceOut(queue, isTaken) {
        const taken = [];
        for (let i = queue.length - 1; i >= 0; i--) {
            if (isTaken(queue[i])) {
                taken.push(queue[i]);
                queue.splice(i, 1);
            }
        }
        return taken.reverse();
    }

    /**
     * What a response is, once its piece has been collected: a segment it completes and its buffer directive
     * releases, a segment it completes that is queued for a later directive (a partial event), a piece of a segment
     * (a partial event), or padding. A response that completes a segment completes it whatever else it is.
     * @param {Object} state - The stream's state.
     * @param {Object} request
     * @param {boolean} isInit
     * @param {string} streamId
     * @returns {{event: string, index: number, chunk: (Object|undefined)}}
     * @private
     */
    function _routeResponse(state, request, isInit, streamId) {
        const partialEvent = {
            event: isInit ? events.INIT_FRAGMENT_PARTIAL : events.MEDIA_FRAGMENT_PARTIAL,
            index: isInit ? NaN : request.index
        };
        if (!request.full) {
            return request.padding ? { event: events.PADDING_LOADED, index: request.index } : partialEvent;
        }
        const response = concatPartialSegments(state.partialSegments, request.index, request.representation.id,
            request.mediaType, logger);
        const chunk = createDataChunk(response, request, streamId);

        // Released now where the directive is true, or an array that names this segment's index.
        const isReleased = request.buffer === true
            || (Array.isArray(request.buffer) && request.buffer.indexOf(request.index) !== -1);
        if (isReleased) {
            return {
                chunk: chunk,
                event: isInit ? events.INIT_FRAGMENT_LOADED : events.MEDIA_FRAGMENT_LOADED,
                index: isInit ? NaN : request.index
            };
        }
        if (isInit) {
            state.pendingInit.push({
                chunk: chunk,
                mediaType: request.mediaType,
                event: events.INIT_FRAGMENT_LOADED,
                index: NaN,
                request: request
            });
        } else {
            state.pendingMedia.push({
                chunk: chunk,
                mediaType: request.mediaType,
                representationId: request.representation.id,
                homeRepresentationId: request.homeRepresentationId || null,
                event: events.MEDIA_FRAGMENT_LOADED,
                index: request.index,
                request: request
            });
        }
        return partialEvent;
    }

    /**
     * Fire the releases, in segment order, every one but the last suppressed: the last re-arms the schedule
     * timer through dash.js's own path, unless the response's own release is not among them.
     * @param {Object[]} releases
     * @param {Object} request - The request whose response carried the buffer directive.
     * @param {string} streamId
     * @param {boolean} isResponseReleased - The response's own segment is the last release.
     * @private
     */
    function _fireReleases(releases, request, streamId, isResponseReleased) {
        for (let i = 0; i < releases.length; i++) {
            const event = releases[i];
            const isLast = isResponseReleased && i === releases.length - 1;

            // Every segment in the set enters the playback buffer, so every one
            // needs its duration variance absorbed. BufferController._onAppended
            // gates that on e.request, so each release carries the request that
            // fetched it.
            if (event.request) {
                event.request.buffer = request.buffer;
                event.request.trail = request.trail && event.event !== events.MEDIA_FRAGMENT_LOADED;
            }

            // The tick this response arms can come before a released init segment
            // has finished appending. Recorded now, its representation is not taken
            // for one still needing its init segment, whose init cycles would then
            // be replayed on the wire. The append records it again.
            if (event.event === events.INIT_FRAGMENT_LOADED && event.chunk && event.chunk.representation &&
                    !event.chunk.homeRepresentationId) {
                setLastInitializedRepresentation(request.mediaType, event.chunk.representation.id, streamId);
            }

            eventBus.trigger(event.event,
                {
                    chunk: event.chunk,
                    request: event.request,
                    suppress: !isLast
                },
                { streamId: streamId, mediaType: request.mediaType }
            );
        }
    }

    /**
     * A segment the player already has, fetched again after a resume (its
     * cycles are demoted to padding, since the plan's later cycles do not need
     * it). Its pieces are kept aside, and once the cycle that completes it has
     * arrived and they cover it from its first byte, the whole segment goes to
     * the buffer controller, which appends it if it is a better copy than the
     * buffered one. Nothing else changes: the responses are padding
     * in every event, so scheduling and the mock buffer go on as before.
     *
     * @param {Object} state - The stream's state.
     * @param {Object} request - The demoted request that just completed.
     * @param {ArrayBuffer} bytes - Its response.
     * @param {string} streamId
     */
    function _collectUpgrade(state, request, bytes, streamId) {
        state.upgradePieces.push({ request, response: new Uint8Array(bytes) });
        if (!request.demotedFull) {
            return;
        }
        // Pieces of this same segment (index, media type, representation),
        // as byte spans [start, end] sorted by start.
        const isSameSegment = (piece) => piece.request.index === request.index &&
            piece.request.mediaType === request.mediaType &&
            piece.request.representation.id === request.representation.id;
        const spans = state.upgradePieces.filter(isSameSegment).map((piece) => {
            const range = parseRequestRange(piece.request);
            return [range.start, range.end < 0 ? range.start + piece.response.byteLength - 1 : range.end];
        }).sort((a, b) => a[0] - b[0]);
        // Walk the spans from the segment's first byte: any uncovered bytes
        // means the copy is incomplete (not offered).
        let nextByte = request.originalRange ? parseRequestRange({ originalRange: request.originalRange }).start : 0;
        let isWhole = true;
        for (const [start, end] of spans) {
            if (start > nextByte) {
                isWhole = false;
                break;
            }
            nextByte = Math.max(nextByte, end + 1);
        }
        // Same assembler as for normal pieces (it also removes the used
        // pieces from the list).
        const assembled = concatPartialSegments(state.upgradePieces, request.index, request.representation.id,
            request.mediaType, logger);
        if (!isWhole) {
            logger.debug('Refetched ' + request.mediaType + ' segment ' + request.index + ' is not whole, not offered as an upgrade');
            return;
        }
        const sp = _getStreamProcessor(request.mediaType, streamId);
        const bc = sp ? sp.getBufferController() : null;
        if (bc && bc.appendUpgrade) {
            // DodgeBufferControllerOverride.appendUpgrade decides whether it
            // goes in (better copy, safe to replace).
            bc.appendUpgrade(createDataChunk(assembled, request, streamId));
        }
    }

    instance = {
        registerExtensions,
        registerEvents,
        addBufferDirectiveListener,
        removeBufferDirectiveListener,
        tryProcessExtendedManifest,
        rejectParsedManifest,
        getBufferController,
        refreshBufferLevel,
        rejectIfFilteredRepresentations,
        rejectManifestObject,
        refuseManifestReload,
        refuseUnpaddedRequest,
        rejectIfDynamic,
        rejectIfTitleShapesTraffic,
        rejectIfRangeDiscovery,
        rejectIfUnshapedTracks,
        rejectIfSideChannels,
        rejectIfManifestMismatch,
        rejectIfSameOriginMedia,
        getStreamStats,
        dropQueued,
        isDodgeActive,
        isDodgeTrailing,
        holdsPlaybackEnd,
        holdsGapJump,
        getElementBufferedRanges,
        isSeekingBeforeHole,
        markPlaybackAtPlanEnd,
        isPlaybackAtPlanEnd,
        shouldPadRequest,
        isCycleRequest,
        isStalled,
        getLastCompletedCycle,
        getLowestQueuedIndex,
        getResponseTimeInMs,
        getLatestResponseTimeInMs,
        clearResponseTime,
        getPlayheadClock,
        getClockStartInSeconds,
        getViewerSeekFrom,
        isDefendedRepresentation,
        applySwitchGuard,
        shouldHoldSwitch,
        recordStall,
        setLastInitializedRepresentation,
        appendDataCycles,
        finalizeStream,
        reset,
    };

    setup();

    return instance;
}

DodgeHandler.__dashjs_factory_name = 'DodgeHandler';
const factory = FactoryMaker.getClassFactory(DodgeHandler);
factory.events = DodgeEvents;
factory.errors = DodgeErrors;
export default factory;
