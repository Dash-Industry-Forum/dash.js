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

import DataChunk from '../streaming/vo/DataChunk.js';
import DashJSError from '../streaming/vo/DashJSError.js';
import DefenseRegistry, { getReleaseCycleIndex, getReleasedFloor } from './DefenseRegistry.js';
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
import DashConstants from '../dash/constants/DashConstants.js';
import DashManifestModel from '../dash/models/DashManifestModel.js';
import { getDodgeDebug, setDodgeDebug } from './utils/DodgeDebug.js';
import { setDodgeSettings } from './utils/DodgeSettings.js';
import { createStrictModeReader, resolveNumericSetting } from './utils/StrictMode.js';
import { getMediaOrigins, isOnPageOrigin } from './utils/MediaOrigins.js';
import { createPlayheadClock } from './utils/PlayheadClock.js';
import { getSwitchDryTimeInSeconds } from './utils/SwitchCost.js';
import { areBufferRangesReadable } from './utils/BufferRanges.js';
import FactoryMaker from '../core/FactoryMaker.js';
import EventBus from '../core/EventBus.js';
import { HTTPRequest } from '../streaming/vo/metrics/HTTPRequest.js';

// ABR rules that are compatible with Dodge's cycle-based download model.
// All built-in rules not in these sets are off while an extended manifest is in force.
// droppedFramesRule reads the decoder's dropped frames, which follow
// each title's resolution, frame, rate and codec.
const SUPPORTED_QUALITY_SWITCH_RULES = new Set(['bolaRule', 'throughputRule', 'insufficientBufferRule', 'switchHistoryRule']);
const SUPPORTED_ABANDON_FRAGMENT_RULES = new Set();

// How long dash.js's own end of playback stays off once the element has been put at the end of the plan, for the
// element's own `ended` to come; past it, dash.js's end may act, as for an element that never ends.
const PLAN_END_ENDED_WAIT_IN_MS = 1000;

// How often the playhead clock is looked at while a period's end waits for it, at most; the last look is set
// for when the clock is due at the end.
const PERIOD_END_CHECK_IN_MS = 250;

// How close to a period's edge a gap controller's jump counts as going to it.
const PERIOD_EDGE_TOLERANCE_IN_SECONDS = 0.001;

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
 * DodgeHandler has the following responsibilities:
 *  1. Register controller and loader overrides.
 *  2. Intercept manifest loading to detect extended manifests (JSON), add them
 *     to the registry, and extract the embedded MPD + base URI.
 *  3. Intercept FRAGMENT_LOADING_COMPLETED and handle Dodge-specific events
 *     to implement partial segment combination and padding requests.
 *  4. Control random walk scheduling after partial segments/padding cycles.
 *  5. Route onPaddingLoaded to buffer controllers for mock buffer updates.
 */
function DodgeHandler(config) {

    config = config || {};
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
    // See utils/DodgeDebug.js.
    if (mediaPlayer && mediaPlayer.getDebug) {
        setDodgeDebug(context, mediaPlayer.getDebug());
    }
    
    setDodgeSettings(context, settings);
    const debug = getDodgeDebug(context);
    let logger,
        defenseRegistry,
        dashManifestModel,
        getStrictMode,
        playheadClock,
        // When the element was put at the end of its media where the playhead clock got to the end of the plan
        // (markPlaybackAtPlanEnd), wall-clock ms; NaN before then and after a seek of the viewer's.
        planEndAtInMs = NaN,
        // Playback has ended since then (PLAYBACK_ENDED, which the element's `ended` raises).
        isEndedSincePlanEnd = false,
        // The timer that looks again whether the playhead clock has got to the end of the period.
        periodEndTimer = null,
        // The period ended where the clock got to its end, until a seek of the viewer's.
        endedPeriodId = null,
        // Where the playhead clock stood when the latest seek of the viewer's moved it (getViewerSeekFrom); NaN before
        // one, or where playback had not started.
        viewerSeekFromInSeconds = NaN,
        // Where dash.js starts the presentation (INITIAL_STREAM_SWITCH), or a seek of the viewer's before playback
        // moved it to, where the clock starts; NaN where dash.js has not said.
        presentationStartInSeconds = NaN,
        // No play since the source was attached: where the clock starts, and what a stream's level is measured from
        // until then, is presentationStartInSeconds.
        isBeforeFirstPlay = true,
        // When the latest response to a cycle of any stream arrived (getLatestResponseTimeInMs).
        latestResponseTimeInMs = NaN,
        isSettingAbrRules = false,
        // While an extended manifest is in force, the application's own values of the ABR rules Dodge does not
        // support, by rule, and whether Dodge turned synthetic stall events on for it: both go back
        // when the source is torn down. Null and false with none in force.
        heldAbrRules = null,
        isHoldingSyntheticStalls = false,
        // The application's fragmentRequestProgressTimeout while a defended source holds it off, or null.
        heldProgressTimeoutInMs = null,
        // Classes whose Dodge override registerExtensions could not register: an application extended them first.
        displacedOverrides = [],
        // Told of every data buffer directive (BolaRule's override).
        bufferDirectiveListeners = new Set(),
        // Per period, each representation's siblings in MPD order, as the post-parse gate read them.
        parsedSiblingsByPeriod = null,
        // The base URI the extended manifest names for its MPD, as it names it.
        startBaseUri = null,
        instance;

    // Per-stream state, keeps track of partial segments and pending events.
    // Key: streamId & Value: { partialSegments, pendingInit, pendingMedia }
    let streamState;

    function setup() {
        logger = debug.getLogger(instance);
        defenseRegistry = DefenseRegistry(context).getInstance();
        dashManifestModel = DashManifestModel(context).getInstance();
        getStrictMode = createStrictModeReader(settings, logger, () => defenseRegistry.getStrictModeAtLoad());
        streamState = new Map();
        // One clock per player instance, shared by the buffer controllers. dash.js stops reporting the text level
        // once text is switched off, and the player plays on without it, so the clock waits for text only while
        // text is enabled.
        playheadClock = createPlayheadClock({
            isWaitedFor: (type) => type !== Constants.TEXT || !mediaPlayer || !mediaPlayer.isTextEnabled ||
                mediaPlayer.isTextEnabled()
        });
    }

    // ************************************************************************
    // PUBLIC API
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
     * Register event listeners.
     *  - FRAGMENT_LOADING_COMPLETED (before FragmentController)
     *  - INIT_FRAGMENT_PARTIAL / MEDIA_FRAGMENT_PARTIAL for scheduling
     *  - PADDING_LOADED for scheduling + buffer controller update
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
        eventBus.on(events.INITIAL_STREAM_SWITCH, _onInitialStreamSwitch, instance);
        eventBus.on(events.PLAYBACK_STARTED, _onPlaybackStarted, instance);
        eventBus.on(events.PLAYBACK_PLAYING, _onPlaybackPlaying, instance);
        eventBus.on(events.PLAYBACK_PAUSED, _onPlaybackPaused, instance);
        // Before dash.js's own handlers: a seek into the buffer can complete a stream's buffering again within them,
        // and Stream then asks where the playhead clock is.
        eventBus.on(events.PLAYBACK_SEEKING, _onPlaybackSeeking, instance, { priority: EventBus.EVENT_PRIORITY_HIGH });
        eventBus.on(events.PLAYBACK_RATE_CHANGED, _onPlaybackRateChanged, instance);
        eventBus.on(events.PLAYBACK_ENDED, _onPlaybackEnded, instance);
        if (events.PERIOD_SWITCH_COMPLETED) {
            eventBus.on(events.PERIOD_SWITCH_COMPLETED, _onPeriodSwitchCompleted, instance);
        }
        // Before StreamController, which ends the media source there.
        if (events.STREAM_BUFFERING_COMPLETED) {
            eventBus.on(events.STREAM_BUFFERING_COMPLETED, _onStreamBufferingCompleted, instance,
                { priority: EventBus.EVENT_PRIORITY_HIGH });
        }
        eventBus.on(events.SETTING_UPDATED_ABR_ACTIVE_RULES, _keepUnsupportedAbrRulesOff, instance);
        // NEED_KEY is observed for diagnostics only.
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
        defenseRegistry.reset();
        parsedSiblingsByPeriod = null;
        startBaseUri = null;
        streamState.clear();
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

        // Off for this source, and only for it: a page that also plays MPDs of its own plays them with dash.js's
        // rules.
        _holdUnsupportedAbrRules();

        // A defended stream fetches in the defended streams's order, never by time.
        // A playhead that runs on past its video, as some browsers (e.g., Chrome) let
        // the sound carry it once the video runs out, would leave the video behind
        // for good: what the defended stream fetches next lies behind the playhead,
        // and dash.js prunes it. dash.js's synthetic stall events hold the playhead
        // while a stream's buffer is at the stall threshold. Unlike the settings
        // below, this one is needed for playback, so it is turned on.
        if (!settings.get().streaming.buffer.syntheticStallEvents.enabled) {
            isHoldingSyntheticStalls = true;
            settings.update({ streaming: { buffer: { syntheticStallEvents: { enabled: true } } } });
            logger.warn('streaming.buffer.syntheticStallEvents turned on: a defended stream fetches in the defended stream\'s order and ' +
                'cannot catch up with a playhead that runs on past its video');
        }

        // dash.js abandons a download that makes no progress for fragmentRequestProgressTimeout (off by default) and
        // resumes the stream at that request's own segment (StreamProcessor._onFragmentLoadingAbandoned), which a
        // padding cycle names differently in each member. Off while the source is in force, as the abandon rule is: a
        // stuck download fails after fragmentRequestTimeout and is requested again from the plan (STALL-3).
        const progressTimeoutInMs = settings.get().streaming.fragmentRequestProgressTimeout;
        if (progressTimeoutInMs > 0) {
            if (heldProgressTimeoutInMs === null) {
                heldProgressTimeoutInMs = progressTimeoutInMs;
            }
            settings.update({ streaming: { fragmentRequestProgressTimeout: -1 } });
            logger.warn('streaming.fragmentRequestProgressTimeout turned off while this extended manifest is in ' +
                'force: an abandoned download would resume the defended stream at a segment of the member\'s own');
        }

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
        startBaseUri = extended['start']['base_uri'];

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

    /**
     * Reject a parsed manifest that turned out to be dynamic (live).
     *
     * Called by ManifestLoader once DashParser has run, rather than scanned
     * out of the MPD string during validation. `@type` is an XML attribute,
     * and `type='dynamic'` and `type = "dynamic"` are both well formed, so
     * any substring scan has false negatives. Reading the parsed value is
     * also the only way Dodge and dash.js cannot disagree about whether
     * the stream is live.
     *
     * Live content keeps adding segments that have no cycle in the fixed
     * cycle array, so the module has nothing to run and nothing to partially
     * degrade to. This is fatal regardless of `dodge.strictMode`, the same
     * way an unresolvable quality override is.
     *
     * @param {Object} manifest - Manifest as parsed by DashParser.
     * @param {string} [url] - Original request URL, for the error message.
     * @returns {boolean} True when rejected and manifest loading must stop.
     */
    function rejectIfDynamic(manifest, url) {
        if (!manifest || manifest.type !== DashConstants.DYNAMIC) {
            return false;
        }

        logger.error('Extended manifest at ' + (url || '(unknown URL)') +
            ' embeds a dynamic (live) MPD, which has no cycles for the segments it will add; blocking playback');

        // Drop what was registered before the parse, so a later load cannot
        // pick up a defense belonging to a manifest that was refused.
        defenseRegistry.reset();
        parsedSiblingsByPeriod = null;
        startBaseUri = null;

        const error = new DashJSError(
            DodgeErrors.DODGE_DYNAMIC_MANIFEST_ERROR_CODE,
            DodgeErrors.DODGE_DYNAMIC_MANIFEST_ERROR_MESSAGE + (url || '')
        );
        eventBus.trigger(events.INTERNAL_MANIFEST_LOADED, {
            manifest: null,
            error: error
        });
        // Reported to the application as every other refusal is (_triggerStrictModeError).
        eventBus.trigger(events.ERROR, { error: error });
        return true;
    }

    /**
     * Whether a representation's segments are addressed by byte range
     * (SegmentBase, or a BaseURL alone), and the reason its byte ranges have to
     * be discovered at runtime, or null when the MPD pins them.
     *
     * Mirrors `DashManifestModel._deriveSegmentInfo` plus the two guards that
     * decide whether `SegmentBaseLoader` runs: `Representation.hasInitialization()`
     * and `hasSegments()`. ObjectIron has already pushed an AdaptationSet- or
     * Period-level `SegmentBase` down onto each representation by this point,
     * so reading the representation alone is correct.
     *
     * @param {Object} representation - Parsed Representation node.
     * @returns {{isByteRange: boolean, reason: (string|null)}}
     */
    function _rangeDiscovery(representation) {
        let segmentInfo = null;
        let isByteRange = false;

        if (representation.hasOwnProperty(DashConstants.SEGMENT_BASE)) {
            segmentInfo = representation[DashConstants.SEGMENT_BASE];
            isByteRange = true;
        } else if (representation.hasOwnProperty(DashConstants.SEGMENT_LIST)) {
            segmentInfo = representation[DashConstants.SEGMENT_LIST];
        } else if (representation.hasOwnProperty(DashConstants.SEGMENT_TEMPLATE)) {
            segmentInfo = representation[DashConstants.SEGMENT_TEMPLATE];
        } else {
            // No segment info at all: the BaseURL is a single file and both the
            // init range and the index are probed for.
            isByteRange = true;
        }

        const initialization = segmentInfo ? segmentInfo[DashConstants.INITIALIZATION] : null;
        const hasInitialization = !!segmentInfo && (
            segmentInfo.hasOwnProperty(DashConstants.INITIALIZATION_MINUS) ||
            (!!initialization && (initialization.hasOwnProperty(DashConstants.SOURCE_URL) ||
                initialization.hasOwnProperty(DashConstants.RANGE))));

        const reasons = [];
        if (!hasInitialization) {
            reasons.push('no initialization range');
        }
        if (isByteRange && !(segmentInfo && segmentInfo.hasOwnProperty(DashConstants.INDEX_RANGE))) {
            reasons.push('no index range');
        }

        return {
            isByteRange: isByteRange,
            reason: reasons.length > 0 ? reasons.join(' and ') : null
        };
    }

    /**
     * Whether dash.js sets an adaptation set's representations up through
     * SegmentsController, where SegmentBaseLoader probes for ranges the MPD does
     * not pin. Stream gives a StreamProcessor to video, audio and text alone (an
     * image adaptation set goes to its thumbnail controller, a muxed one is
     * refused, one of another type is not played), and
     * `RepresentationController.updateData` sets text up only where it is
     * fragmented. A thumbnail track is told apart first, as dash.js does.
     *
     * @param {Object} adaptation - Parsed AdaptationSet node.
     * @returns {boolean}
     */
    function _isSetUpBySegmentsController(adaptation) {
        if (dashManifestModel.getIsTypeOf(adaptation, Constants.IMAGE)) {
            return false;
        }
        return dashManifestModel.getIsTypeOf(adaptation, Constants.VIDEO) ||
            dashManifestModel.getIsTypeOf(adaptation, Constants.AUDIO) ||
            (dashManifestModel.getIsTypeOf(adaptation, Constants.TEXT) && dashManifestModel.getIsFragmented(adaptation));
    }

    function _asArray(value) {
        if (value === undefined || value === null) {
            return [];
        }
        return Array.isArray(value) ? value : [value];
    }

    function _isFalse(value) {
        return value === false || value === 'false';
    }

    /**
     * Why a timeline's segments are not one duration, or null when they are: every
     * entry has one `@d`, but the last, when it is a single segment, may be shorter.
     */
    function _unevenTimelineReason(timeline) {
        const entries = timeline ? _asArray(timeline[DashConstants.S]) : [];
        if (entries.length === 0) {
            return null;
        }
        const nominal = entries[0].d;
        for (let i = 0; i < entries.length; i++) {
            const isLastSegment = i === entries.length - 1 && !(entries[i].r > 0);
            if (entries[i].d !== nominal && !(isLastSegment && entries[i].d < nominal)) {
                return 'segments of ' + nominal + ' and ' + entries[i].d + ' (timescale units)';
            }
        }
        return null;
    }

    /**
     * Findings for one representation: what would keep it in low-latency mode, and
     * a timeline that is not one duration. A DVB low-latency property is not among
     * them: dash.js turns the mode on when it initializes a track carrying one and
     * recomputes it from these attributes alone when it selects that track's first
     * representation, before any request. On a text track, which initializes last
     * and whose switches recompute nothing, the mode lasts until the first quality
     * switch, alike in every member that declares the property.
     */
    function _titleShapedFindings(mpd, period, adaptation, representation) {
        const findings = [];
        const segmentElements = [DashConstants.SEGMENT_TEMPLATE, DashConstants.SEGMENT_LIST, DashConstants.SEGMENT_BASE]
            .map(key => _inheritedSegmentElement(period, adaptation, representation, key))
            .filter(element => !!element);
        const baseUrls = [mpd, period, adaptation, representation]
            .reduce((all, element) => all.concat(_asArray(element[DashConstants.BASE_URL])), []);

        if (segmentElements.concat(baseUrls).some(e => _isFalse(e[DashConstants.AVAILABILITY_TIME_COMPLETE]))) {
            findings.push('segments declared incomplete (availabilityTimeComplete)');
        }
        if (segmentElements.some(e => Number(e[DashConstants.K]) > 1 ||
                _asArray(e[DashConstants.SEGMENT_TIMELINE] && e[DashConstants.SEGMENT_TIMELINE][DashConstants.S])
                    .some(s => Number(s[DashConstants.K]) > 1))) {
            findings.push('segments split into parts (@k)');
        }
        for (let e = 0; e < segmentElements.length; e++) {
            const reason = _unevenTimelineReason(segmentElements[e][DashConstants.SEGMENT_TIMELINE]);
            if (reason) {
                findings.push('a SegmentTimeline with ' + reason);
                break;
            }
        }
        return findings;
    }

    /**
     * Refuse an MPD whose own features would make the plan's requests, or when
     * they go out, depend on the title, in every mode that enforces anything.
     *
     * The plan fixes what a defended stream sends. dash.js still decides from the
     * MPD when to send it and through which loader, and these features make that
     * a property of one title rather than of its set:
     * - Low-latency mode, which dash.js keeps on for a static MPD too when a
     *   representation's segments are declared incomplete (`availabilityTimeComplete`
     *   false) or split into parts (`@k` above 1): the scheduler then polls without
     *   waiting, leaves the segment duration out of its buffer test, and media goes
     *   through the Fetch API. A DVB low-latency property is accepted (see
     *   `_titleShapedFindings`).
     * - Manifest refresh (`MPD@minimumUpdatePeriod`), which dash.js runs for a
     *   static MPD too: requests at an interval the title chooses, and a refreshed
     *   extended manifest would replace the defense in the middle of playback. A
     *   `Location` or `PatchLocation` is accepted: dash.js reads them only when
     *   it refreshes, to choose where the refresh fetches from.
     * - A ServiceDescription entry that acts on a static presentation under the
     *   settings in force when the MPD is parsed: `ClientDataReporting` turns CMCD
     *   on with `streaming.cmcd.applyParametersFromMpd` (the default) and chooses
     *   the requests that carry it while `streaming.cmcd.enabled`, and
     *   `ContentSteering` names a steering server with
     *   `streaming.applyContentSteering` (the default). Neither acts with
     *   `streaming.applyServiceDescription` off. `OperatingBandwidth`, which sets
     *   ABR's bounds and start, is accepted: every member of a set can declare the
     *   same one.
     * - The MPD's own `ContentSteering` element, which dash.js prefers to a
     *   ServiceDescription's, while `streaming.applyContentSteering` is on:
     *   `streaming.applyServiceDescription` does not reach it.
     * - A SegmentTimeline whose segments are not one duration: the scheduler's
     *   buffer test, the mock buffer and the switch guard read a representation's
     *   segment duration as nominal, and a timeline's changes with each segment.
     *
     * Thumbnail tracks are left to rejectIfUnshapedTracks, and sidecar text tracks
     * to rejectIfManifestMismatch.
     *
     * @param {Object} manifest - Manifest as parsed by DashParser.
     * @param {string} [url] - Original request URL, for the error message.
     * @returns {boolean} True when rejected and manifest loading must stop.
     */
    function rejectIfTitleShapesTraffic(manifest, url) {
        if (!manifest || getStrictMode() === DodgeConstants.STRICT_MODE.NONE) {
            return false;
        }

        const findings = [];
        if (manifest[DashConstants.MINIMUM_UPDATE_PERIOD] !== undefined) {
            findings.push('MPD@minimumUpdatePeriod');
        }
        // Refused only while dash.js's settings let them act, since a page can make
        // them inert.
        const streamingSettings = settings.get().streaming;
        const descriptionFields = [];
        if (streamingSettings.applyServiceDescription) {
            if (streamingSettings.cmcd.applyParametersFromMpd || streamingSettings.cmcd.enabled) {
                descriptionFields.push(DashConstants.CLIENT_DATA_REPORTING);
            }
            if (streamingSettings.applyContentSteering) {
                descriptionFields.push(DashConstants.CONTENT_STEERING);
            }
        }
        _asArray(manifest[DashConstants.SERVICE_DESCRIPTION]).forEach((description) => {
            descriptionFields.forEach((field) => {
                if (_asArray(description[field]).length > 0) {
                    findings.push('a ServiceDescription ' + field);
                }
            });
        });
        // dash.js prefers the MPD's own element to a ServiceDescription's, and
        // streaming.applyServiceDescription does not reach it.
        if (streamingSettings.applyContentSteering && _hasContentSteering(manifest)) {
            findings.push('a ContentSteering element');
        }

        const periods = _asArray(manifest[DashConstants.PERIOD]);
        for (let p = 0; p < periods.length; p++) {
            const adaptations = _asArray(periods[p][DashConstants.ADAPTATION_SET]);
            for (let a = 0; a < adaptations.length; a++) {
                if (dashManifestModel.getIsTypeOf(adaptations[a], Constants.IMAGE)) {
                    continue;
                }
                const representations = _asArray(adaptations[a][DashConstants.REPRESENTATION]);
                for (let r = 0; r < representations.length; r++) {
                    _titleShapedFindings(manifest, periods[p], adaptations[a], representations[r])
                        .forEach((finding) => {
                            findings.push((representations[r].id || '(no id)') + ': ' + finding);
                        });
                }
            }
        }

        if (findings.length === 0) {
            return false;
        }

        logger.error('Extended manifest\'s MPD has features that make the defended traffic depend on the title - ' +
            findings.join(', ') + ' - blocking playback');
        _triggerStrictModeError(url);
        return true;
    }

    /**
     * Refuse representations whose byte ranges dash.js has to discover by
     * probing the media file, in every strict mode, and SegmentBase representations
     * whose index it fetches at setup, under 'manifest' and 'max' (a warning under
     * 'representation').
     *
     * When an MPD does not pin `Initialization@range`, `SegmentBaseLoader`
     * fetches bytes 0-1500, then 0-3000, then 0-4500, and so on until it finds
     * `moov`. When it does not pin `SegmentBase@indexRange`, a comparable walk
     * runs for `sidx`, this time with start offsets taken from the file's own
     * box layout. Either way, the request sequence is a function of where
     * those boxes sit in that particular file.
     *
     * The requests themselves are padded, since SegmentBaseLoader builds its
     * loader through FactoryMaker and so inherits the Dodge loader overrides.
     * What leaks is their number, and for the sidx walk their byte ranges. None
     * of it is under cycle control.
     *
     * Only the representations dash.js sets up are read: RepresentationController
     * updates those of video, audio and fragmented text alone, so a thumbnail
     * track and a sidecar text file are never probed, whatever their segment
     * information says (_isSetUpBySegmentsController).
     *
     * Called by ManifestLoader after DashParser has run, because these are
     * nested XML elements and attributes that no substring scan reads reliably.
     *
     * @param {Object} manifest - Manifest as parsed by DashParser.
     * @param {string} [url] - Original request URL, for the error message.
     * @returns {boolean} True when rejected and manifest loading must stop.
     */
    function rejectIfRangeDiscovery(manifest, url) {
        const strictMode = getStrictMode();
        if (strictMode === DodgeConstants.STRICT_MODE.NONE) {
            return false;
        }

        const probed = [];
        const indexed = [];
        const periods = (manifest && manifest[DashConstants.PERIOD]) || [];
        for (let p = 0; p < periods.length; p++) {
            const adaptations = periods[p][DashConstants.ADAPTATION_SET] || [];
            for (let a = 0; a < adaptations.length; a++) {
                if (!_isSetUpBySegmentsController(adaptations[a])) {
                    continue;
                }
                const representations = adaptations[a][DashConstants.REPRESENTATION] || [];
                for (let r = 0; r < representations.length; r++) {
                    const id = representations[r].id || '(no id)';
                    const discovery = _rangeDiscovery(representations[r]);
                    if (discovery.reason) {
                        probed.push(id + ': ' + discovery.reason);
                    } else if (discovery.isByteRange) {
                        indexed.push(id);
                    }
                }
            }
        }

        if (probed.length > 0) {
            logger.error('Extended manifest contains representations whose byte ranges dash.js must discover by ' +
                'probing the media file - ' + probed.join(', ') + ' - producing a request sequence that follows ' +
                'the file layout and is outside cycle control, blocking playback');
            _triggerStrictModeError(url);
            return true;
        }

        if (indexed.length === 0) {
            return false;
        }

        const detail = 'SegmentBase representations - ' + indexed.join(', ') + ' - whose segment index dash.js ' +
            'fetches at setup, outside cycle control, in a response whose size follows the number of segments';

        if (strictMode === DodgeConstants.STRICT_MODE.MANIFEST || strictMode === DodgeConstants.STRICT_MODE.MAX) {
            logger.error('Extended manifest contains ' + detail + ', rejected by strict mode ' + strictMode);
            _triggerStrictModeError(url);
            return true;
        }

        logger.warn('Extended manifest contains ' + detail + ', address segments by template or list to remove it!');
        return false;
    }

    /**
     * The segment addressing element that applies to a representation, honoring
     * the Representation over AdaptationSet over Period inheritance the DASH
     * spec defines.
     */
    function _inheritedSegmentElement(period, adaptation, representation, key) {
        return representation[key] || adaptation[key] || period[key] || null;
    }

    /**
     * How many media segments a representation declares, or null when the MPD
     * does not say.
     *
     * The counts mirror the ones dash.js computes for itself
     * (`TemplateSegmentsGetter` and `ListSegmentsGetter` report exactly these),
     * so the verdict here is the same one the segment getters will reach at
     * request time rather than a second opinion about the same MPD.
     *
     * Null for anything the MPD leaves open: a SegmentBase representation whose
     * indices come from a `sidx` the client has not fetched, a timeline with a
     * negative `@r` that runs to the period end, or a template with neither a
     * duration nor a timeline. The check that uses this skips those, so it
     * never refuses a manifest it cannot actually fault.
     *
     * @param {Object} period - Parsed Period element.
     * @param {Object} adaptation - Parsed AdaptationSet element.
     * @param {Object} representation - Parsed Representation element.
     * @param {number} periodDuration - Period duration in seconds.
     * @returns {number|null} Segment count, or null when undetermined.
     */
    function _declaredSegmentCount(period, adaptation, representation, periodDuration) {
        const list = _inheritedSegmentElement(period, adaptation, representation, DashConstants.SEGMENT_LIST);
        if (list && Array.isArray(list[DashConstants.SEGMENT_URL])) {
            return list[DashConstants.SEGMENT_URL].length;
        }

        const template = _inheritedSegmentElement(period, adaptation, representation, DashConstants.SEGMENT_TEMPLATE);
        if (!template) {
            return null;
        }

        const timeline = template[DashConstants.SEGMENT_TIMELINE];
        if (timeline && Array.isArray(timeline[DashConstants.S])) {
            let count = 0;
            for (let i = 0; i < timeline[DashConstants.S].length; i++) {
                const repeat = timeline[DashConstants.S][i].r;
                if (repeat < 0) {
                    // Runs to the end of the period; the entry count alone does
                    // not say how many segments that is.
                    return null;
                }
                count += 1 + (repeat > 0 ? repeat : 0);
            }
            return count;
        }

        const duration = template[DashConstants.DURATION];
        if (!(duration > 0) || !(periodDuration > 0)) {
            return null;
        }
        const timescale = template[DashConstants.TIMESCALE] > 0 ? template[DashConstants.TIMESCALE] : 1;

        return Math.ceil(periodDuration / (duration / timescale));
    }

    /**
     * Verify that the extended manifest's references into the MPD resolve.
     *
     * Only *references* are checkable. Cycle byte ranges are built from measured
     * segment sizes, which the MPD does not carry, so nothing here can confirm
     * them; they remain the defense designer's responsibility.
     *
     * Unlike the side channel gates, a mismatch is a playback failure rather than
     * a leak, so it is fatal in every mode that enforces anything. Under
     * strictMode false, a defended representation still plays its plan, so a
     * mismatch would still stall it partway through: the check runs and warns.
     *
     * The representation lists read here are the ones DashParser produced.
     * CapabilitiesFilter later removes representations this device cannot decode,
     * mutating the same manifest, but it runs from StreamController well after
     * this gate. Checking before it is deliberate: the verdict is a property
     * of the manifest rather than of the device it was opened on.
     *
     * @param {Object} manifest - Manifest as parsed by DashParser.
     * @param {string} [url] - Original request URL, for the error message.
     * @returns {boolean} True when rejected and manifest loading must stop.
     */
    function rejectIfManifestMismatch(manifest, url) {
        const periods = (manifest && manifest[DashConstants.PERIOD]) || [];
        const problems = [];

        // Representation id -> its sibling ids, per period, for the label and
        // quality checks. Thumbnail tracks never reach DashHandler and carry
        // no cycles by design. A sidecar text track does reach it, as an init
        // request its stream's init cycles shape, so it needs an entry like any
        // other: without one it would be blocked at request time, a subtitle
        // missing with no error.
        let voPeriods = [];
        try {
            voPeriods = dashManifestModel.getRegularPeriods(dashManifestModel.getMpd(manifest)) || [];
        } catch (e) {
            voPeriods = [];
        }

        const byPeriod = [];
        for (let p = 0; p < periods.length; p++) {
            const siblingsById = {};
            const segmentCountById = {};
            const shaped = [];
            const adaptations = periods[p][DashConstants.ADAPTATION_SET] || [];
            const periodDuration = voPeriods[p] ? voPeriods[p].duration : NaN;

            for (let a = 0; a < adaptations.length; a++) {
                const adaptation = adaptations[a];
                const reps = adaptation[DashConstants.REPRESENTATION] || [];
                const ids = reps.map(r => r.id);
                const bypassesDashHandler = dashManifestModel.getIsTypeOf(adaptation, Constants.IMAGE);

                for (let r = 0; r < reps.length; r++) {
                    siblingsById[reps[r].id] = ids;
                    segmentCountById[reps[r].id] = _declaredSegmentCount(
                        periods[p], adaptation, reps[r], periodDuration);
                    if (!bypassesDashHandler) {
                        shaped.push(reps[r].id);
                    }
                }
            }
            byPeriod.push({
                siblingsById: siblingsById,
                segmentCountById: segmentCountById,
                shaped: shaped
            });
        }

        parsedSiblingsByPeriod = byPeriod.map(entry => entry.siblingsById);

        // Every stream entry resolves, and its cycle qualities resolve
        // against the siblings of the representation it names.
        const streams = defenseRegistry.getAllStreams();
        for (let s = 0; s < streams.length; s++) {
            const stream = streams[s];
            const scoped = stream['period'];

            // An entry with no period matches its label in every period: in an MPD of more than one,
            // it would serve its one plan to each of them.
            if ((scoped === undefined || scoped === null) && periods.length > 1) {
                problems.push('stream "' + stream['label'] + '" names no period, and the MPD has ' + periods.length);
                continue;
            }

            if (scoped !== undefined && scoped !== null && scoped >= periods.length) {
                problems.push('stream "' + stream['label'] + '" is scoped to period ' + scoped +
                    ' but the MPD has ' + periods.length);
                continue;
            }

            const candidates = (scoped === undefined || scoped === null)
                ? byPeriod
                : [byPeriod[scoped]];
            const match = candidates.find(entry => entry && entry.siblingsById[stream['label']]);

            if (!match) {
                problems.push('stream "' + stream['label'] + '" names no representation' +
                    ((scoped === undefined || scoped === null) ? '' : ' in period ' + scoped));
                continue;
            }

            // Cycle segment indices have to be ones the representation can
            // actually supply. A cycle naming an index past the end resolves to
            // no segment, so no request is ever built for it: the scheduler asks
            // again on every tick and nothing reaches the wire.
            const segmentCount = match.segmentCountById[stream['label']];
            if (segmentCount !== null && segmentCount !== undefined) {
                const beyond = (stream['data'] || [])
                    .map(cycle => cycle.index)
                    .filter(index => typeof index === 'number' && index >= segmentCount);
                if (beyond.length > 0) {
                    const shown = beyond.slice(0, 5).join(', ') + (beyond.length > 5 ? ', ...' : '');
                    problems.push('stream "' + stream['label'] + '" has ' + beyond.length +
                        ' cycle(s) naming segment index ' + shown + ' but the representation declares only ' +
                        segmentCount + ' segment(s)');
                }
            }

            const siblings = match.siblingsById[stream['label']];
            const cycles = (stream['init'] || []).concat(stream['data'] || []);
            for (let c = 0; c < cycles.length; c++) {
                const quality = cycles[c].quality;
                if (quality === undefined || quality === null) {
                    continue;
                }
                const resolves = typeof quality === 'number'
                    ? quality < siblings.length
                    : siblings.indexOf(quality) !== -1;
                if (!resolves) {
                    problems.push('stream "' + stream['label'] + '" has a cycle quality override ' +
                        JSON.stringify(quality) + ' that resolves to no representation in its adaptation set');
                }
            }
        }

        // The converse: every representation that goes through DashHandler
        // needs an entry, or it is blocked at request time.
        for (let p = 0; p < byPeriod.length; p++) {
            const shaped = byPeriod[p].shaped;
            for (let r = 0; r < shaped.length; r++) {
                if (!defenseRegistry.getDefendedStreamInfo(shaped[r], p)) {
                    problems.push('representation "' + shaped[r] + '" in period ' + p +
                        ' has no defended stream info');
                }
            }
        }

        if (problems.length === 0) {
            return false;
        }

        if (getStrictMode() === DodgeConstants.STRICT_MODE.NONE) {
            logger.warn('Extended manifest does not match the MPD it embeds - ' + problems.join('; ') +
                ', so the defended streams it names will stall where they reach it');
            return false;
        }

        logger.error('Extended manifest does not match the MPD it embeds - ' + problems.join('; ') +
            ', blocking playback');
        _triggerStrictModeError(url);
        return true;
    }

    /**
     * Refuse a defended source once the device's capability check has removed a
     * representation its plan defends or fetches from.
     *
     * CapabilitiesFilter removes what this device cannot decode, by codec,
     * resolution, frame rate, and HDR, after the post-parse gates have run
     * (rejectIfManifestMismatch reads the MPD as parsed). A title's codec
     * and resolution are its own, so on some devices one member of a set
     * loses a rung its set-mates keep: ABR then plays another ladder, and a
     * quality override naming the removed representation, or an index the
     * removal moved to another one, fetches what the plan did not measure.
     * StreamController calls this once the filter has run and composes no
     * streams when it refuses.
     *
     * @param {Object} manifest - The manifest as CapabilitiesFilter left it.
     * @returns {boolean} True when refused.
     */
    function rejectIfFilteredRepresentations(manifest) {
        if (getStrictMode() === DodgeConstants.STRICT_MODE.NONE || !defenseRegistry.hasContent() ||
                !parsedSiblingsByPeriod) {
            return false;
        }

        const periods = _asArray(manifest && manifest[DashConstants.PERIOD]);
        const filteredByPeriod = periods.map((period) => {
            const siblingsById = {};
            _asArray(period[DashConstants.ADAPTATION_SET]).forEach((adaptation) => {
                const ids = _asArray(adaptation[DashConstants.REPRESENTATION]).map(r => r.id);
                ids.forEach((id) => {
                    siblingsById[id] = ids;
                });
            });
            return siblingsById;
        });

        const problems = [];
        defenseRegistry.getAllStreams().forEach((stream) => {
            const label = stream['label'];
            const scoped = stream['period'];
            const indices = (scoped === undefined || scoped === null)
                ? parsedSiblingsByPeriod.map((_, p) => p)
                : [scoped];
            const p = indices.find(i => parsedSiblingsByPeriod[i] && parsedSiblingsByPeriod[i][label]);
            if (p === undefined) {
                return;
            }
            const parsed = parsedSiblingsByPeriod[p][label];
            const filtered = filteredByPeriod[p] ? filteredByPeriod[p][label] : undefined;
            if (!filtered) {
                problems.push('representation "' + label + '" was removed');
                return;
            }
            const qualities = new Set();
            (stream['init'] || []).concat(stream['data'] || []).forEach((cycle) => {
                if (cycle.quality !== undefined && cycle.quality !== null) {
                    qualities.add(cycle.quality);
                }
            });
            qualities.forEach((quality) => {
                if (typeof quality === 'number') {
                    if (filtered[quality] !== parsed[quality]) {
                        problems.push('stream "' + label + '" quality ' + quality + ' named ' +
                            JSON.stringify(parsed[quality]) + ' and now names ' + JSON.stringify(filtered[quality]));
                    }
                } else if (filtered.indexOf(quality) === -1) {
                    problems.push('stream "' + label + '" quality ' + JSON.stringify(quality) + ' was removed');
                }
            });
        });

        if (problems.length === 0) {
            return false;
        }

        logger.error('This device cannot decode representations the extended manifest defends - ' +
            problems.join('; ') + ' - so its traffic would not be its set\'s; blocking playback');
        const error = new DashJSError(
            DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE,
            DodgeErrors.DODGE_STRICT_MODE_ERROR_MESSAGE + 'representations removed by the capability check'
        );
        eventBus.trigger(events.ERROR, { error: error });
        return true;
    }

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
            const stalled = _getStreamState(streamInfo.id).stalled;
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

    /**
     * A source handed to the player as a parsed manifest object, not a URL,
     * reaches neither tryProcessExtendedManifest nor the gates that run on the
     * parsed manifest, so to Dodge it is a plain MPD. Under 'manifest' and
     * 'max', which play nothing but extended manifests (SRC-2), it is refused.
     *
     * @returns {boolean} True when refused and the source must not be loaded.
     */
    function rejectManifestObject() {
        const strictMode = getStrictMode();
        if (strictMode !== DodgeConstants.STRICT_MODE.MANIFEST && strictMode !== DodgeConstants.STRICT_MODE.MAX) {
            return false;
        }
        _triggerStrictModeError('(a manifest object)');
        return true;
    }

    /**
     * Every gate that has to run on the parsed manifest in one call.
     *
     * `ManifestLoader` invokes this immediately after `parser.parse(data)` and
     * aborts the load when it returns true.
     *
     * @param {Object} manifest - Manifest as parsed by DashParser.
     * @param {string} [url] - Original request URL, for the error message.
     * @returns {boolean} True when a gate rejected it and loading must stop.
     */
    function rejectParsedManifest(manifest, url) {
        // The side channels run first, so below 'max', where they only warn, they
        // are reported even when a gate below rejects the manifest.
        return rejectIfSideChannels(manifest, url) ||
            rejectIfDynamic(manifest, url) ||
            rejectIfTitleShapesTraffic(manifest, url) ||
            rejectIfRangeDiscovery(manifest, url) ||
            rejectIfUnshapedTracks(manifest, url) ||
            rejectIfManifestMismatch(manifest, url) ||
            rejectIfSameOriginMedia(manifest, url);
    }

    /**
     * Refuse a defended source whose media is on the page's own origin under
     * 'max', and warn under the other strict modes.
     *
     * The browser adds headers of its own to a request after the padding has
     * measured it. To a request on the page's origin it adds the
     * page's whole URL as Referer, under the default referrer policy
     * (strict-origin-when-cross-origin), and the page's cookies, so a page whose
     * URL or cookies name the title puts that on every request, at its own length.
     * A cross-origin request made through XHR carries the page's origin alone
     * and no cookie. The gate runs last, so a source the gates above
     * refuse is refused for their reason.
     *
     * Where the media requests go is read as dash.js resolves them
     * (getMediaOrigins), and only a page served over HTTP or HTTPS is checked
     * (isOnPageOrigin).
     *
     * @param {Object} manifest - Manifest as parsed by DashParser.
     * @param {string} [url] - The extended manifest's URL, for its base URI and the message.
     * @returns {boolean} True when rejected and manifest loading must stop.
     */
    function rejectIfSameOriginMedia(manifest, url) {
        const strictMode = getStrictMode();
        if (strictMode === DodgeConstants.STRICT_MODE.NONE) {
            return false;
        }

        const pageOrigin = window.location.origin;
        if (!isOnPageOrigin(getMediaOrigins(manifest, _mediaBaseUri(url)), window.location)) {
            return false;
        }

        const detail = 'media on the page\'s own origin (' + pageOrigin + '), whose requests carry the page\'s URL ' +
            'as Referer and its cookies, which the padding does not measure';
        if (strictMode === DodgeConstants.STRICT_MODE.MAX) {
            logger.error('Extended manifest names ' + detail + ', rejected by strict mode max');
            _triggerStrictModeError(url);
            return true;
        }
        logger.warn('Extended manifest names ' + detail + ', serve the media from another origin, or send no ' +
            'referrer and no cookies with it!');
        return false;
    }

    /**
     * The URL dash.js resolves a defended source's MPD against: the extended
     * manifest's base URI (ManifestLoader), resolved against the extended
     * manifest's own URL where it is relative.
     *
     * @param {string} [url] - The extended manifest's URL.
     * @returns {string|null}
     */
    function _mediaBaseUri(url) {
        try {
            const manifestUrl = new URL(url || '', window.location.href);
            return new URL(startBaseUri || manifestUrl.href, manifestUrl).href;
        } catch (e) {
            return null;
        }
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

    // Elements DASH allows an xlink:href on that dash.js actually resolves.
    // XlinkController walks exactly these three; anything else in the document
    // is never fetched, so flagging it would be a false positive.
    const XLINK_HOSTS = [DashConstants.PERIOD, DashConstants.ADAPTATION_SET, DashConstants.EVENT_STREAM];
    const XLINK_HREF = 'xlink:href';

    /**
     * Walk every AdaptationSet of a parsed manifest.
     *
     * @param {Object} manifest - Manifest as parsed by DashParser.
     * @param {function(Object, Object, number): void} fn - Receives the
     *        adaptation, its period, and the period index.
     */
    function _forEachAdaptation(manifest, fn) {
        const periods = (manifest && manifest[DashConstants.PERIOD]) || [];
        for (let p = 0; p < periods.length; p++) {
            const adaptations = periods[p][DashConstants.ADAPTATION_SET] || [];
            for (let a = 0; a < adaptations.length; a++) {
                fn(adaptations[a], periods[p], p);
            }
        }
    }

    function _describeAdaptation(adaptation, periodIndex) {
        const reps = adaptation[DashConstants.REPRESENTATION] || [];
        const ids = reps.map(r => r.id || '(no id)').join('/');
        return 'period ' + periodIndex + (ids ? ' representation ' + ids : '');
    }

    /**
     * Thumbnail tracks, which ThumbnailTracks fetches through its own loader,
     * outside DashHandler and outside the cycle plan.
     *
     * Uses dash.js's own image classification rather than scanning for the
     * scheme URI, so what is flagged is exactly what the player would treat as
     * a thumbnail track.
     */
    function _findThumbnailTracks(manifest) {
        const found = [];
        _forEachAdaptation(manifest, (adaptation, period, index) => {
            if (dashManifestModel.getIsTypeOf(adaptation, Constants.IMAGE)) {
                found.push(_describeAdaptation(adaptation, index));
            }
        });
        return found;
    }

    /**
     * XLink references, which are resolved by fetching external XML before
     * playback starts.
     */
    function _findXlinkReferences(manifest) {
        const found = [];
        const periods = (manifest && manifest[DashConstants.PERIOD]) || [];
        for (let p = 0; p < periods.length; p++) {
            if (periods[p].hasOwnProperty(XLINK_HREF)) {
                found.push('period ' + p);
            }
            for (let h = 1; h < XLINK_HOSTS.length; h++) {
                const children = periods[p][XLINK_HOSTS[h]] || [];
                for (let c = 0; c < children.length; c++) {
                    if (children[c].hasOwnProperty(XLINK_HREF)) {
                        found.push('period ' + p + ' ' + XLINK_HOSTS[h]);
                    }
                }
            }
        }
        return found;
    }

    /**
     * Text tracks whose font dash.js hands to the browser to download (DVB font
     * download), which the browser fetches unpadded.
     */
    function _findFontDownloads(manifest) {
        const found = [];
        const periods = (manifest && manifest[DashConstants.PERIOD]) || [];
        for (let p = 0; p < periods.length; p++) {
            const adaptations = periods[p][DashConstants.ADAPTATION_SET] || [];
            for (let a = 0; a < adaptations.length; a++) {
                const hosts = [adaptations[a]].concat(adaptations[a][DashConstants.REPRESENTATION] || []);
                const downloads = hosts.some(host => _asArray(host[DashConstants.SUPPLEMENTAL_PROPERTY])
                    .concat(_asArray(host[DashConstants.ESSENTIAL_PROPERTY]))
                    .some(prop => prop.schemeIdUri === Constants.FONT_DOWNLOAD_DVB_SCHEME));
                if (downloads) {
                    found.push('period ' + p + ' adaptation ' + a);
                }
            }
        }
        return found;
    }

    // MPD event schemes that make dash.js issue a request. EventController fires
    // a GET to a URL carried in the event payload for the callback scheme, and
    // refetches the manifest for the reload scheme, both only at value 1; any
    // other value falls through to a plain event bus dispatch with no request.
    const NETWORK_EVENT_SCHEMES = ['urn:mpeg:dash:event:callback:2015', 'urn:mpeg:dash:event:2012'];
    const NETWORK_EVENT_VALUE = 1;

    function _isNetworkEventStream(stream) {
        return NETWORK_EVENT_SCHEMES.indexOf(stream.schemeIdUri) !== -1 &&
            stream.value == NETWORK_EVENT_VALUE; // jshint ignore:line
    }

    /**
     * Event streams that make dash.js fetch something at a content-relative
     * time the cycle plan does not describe. The request is padded, since
     * EventController builds its loader in the same context, but its existence,
     * timing, and destination are not covered, and a callback URL is per-title
     * by construction.
     *
     * @param {Object} manifest - Manifest as parsed by DashParser.
     * @returns {Array<string>} Descriptions of what was found.
     */
    function _findNetworkEventStreams(manifest) {
        const found = [];
        const periods = (manifest && manifest[DashConstants.PERIOD]) || [];

        for (let p = 0; p < periods.length; p++) {
            const streams = periods[p][DashConstants.EVENT_STREAM] || [];
            for (let s = 0; s < streams.length; s++) {
                if (_isNetworkEventStream(streams[s])) {
                    found.push('period ' + p + ' EventStream ' + streams[s].schemeIdUri);
                }
            }

            const adaptations = periods[p][DashConstants.ADAPTATION_SET] || [];
            for (let a = 0; a < adaptations.length; a++) {
                const hosts = [adaptations[a]].concat(adaptations[a][DashConstants.REPRESENTATION] || []);
                for (let h = 0; h < hosts.length; h++) {
                    const inband = hosts[h][DashConstants.INBAND_EVENT_STREAM] || [];
                    for (let i = 0; i < inband.length; i++) {
                        if (_isNetworkEventStream(inband[i])) {
                            found.push('period ' + p + ' InbandEventStream ' + inband[i].schemeIdUri);
                        }
                    }
                }
            }
        }

        return found;
    }

    /**
     * ContentProtection anywhere in the manifest: license and certificate
     * requests the cycle plan does not cover.
     */
    function _hasContentProtection(manifest) {
        if (!manifest) {
            return false;
        }
        const periods = manifest[DashConstants.PERIOD] || [];
        for (let p = 0; p < periods.length; p++) {
            if ((periods[p][DashConstants.CONTENT_PROTECTION] || []).length > 0) {
                return true;
            }
            const adaptations = periods[p][DashConstants.ADAPTATION_SET] || [];
            for (let a = 0; a < adaptations.length; a++) {
                if ((adaptations[a][DashConstants.CONTENT_PROTECTION] || []).length > 0) {
                    return true;
                }
                const reps = adaptations[a][DashConstants.REPRESENTATION] || [];
                for (let r = 0; r < reps.length; r++) {
                    if ((reps[r][DashConstants.CONTENT_PROTECTION] || []).length > 0) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    function _hasContentSteering(manifest) {
        return !!manifest && _asArray(manifest[DashConstants.CONTENT_STEERING]).length > 0;
    }

    function _hasDvbReporting(manifest) {
        const metrics = (manifest && manifest[DashConstants.METRICS]) || [];
        return metrics.some(metric => (metric[DashConstants.REPORTING] || []).length > 0);
    }

    /**
     * Channels that emit their own requests to platform endpoints: DRM license
     * and certificate requests, and DVB reports. They go out as raw requests the
     * padding does not reach, and their count, timing and payloads follow the
     * title (a report carries per-request metrics). Refused under 'max',
     * warned under the other strict modes.
     *
     * @param {Object} manifest - Manifest as parsed by DashParser.
     * @param {string} [url] - Original request URL, for the error message.
     * @returns {boolean} True when rejected and manifest loading must stop.
     */
    function rejectIfSideChannels(manifest, url) {
        const strictMode = getStrictMode();
        if (strictMode === DodgeConstants.STRICT_MODE.NONE) {
            return false;
        }

        const findings = [];
        if (_hasContentProtection(manifest)) {
            findings.push('DRM-protected content (license requests)');
        }
        if (_hasDvbReporting(manifest)) {
            findings.push('DVB Reporting (reporting requests)');
        }
        if (findings.length === 0) {
            return false;
        }

        const detail = findings.join(' and ') + ', whose requests bypass the padding and follow the title';
        if (strictMode === DodgeConstants.STRICT_MODE.MAX) {
            logger.error('Extended manifest contains ' + detail + ', rejected by strict mode max');
            _triggerStrictModeError(url);
            return true;
        }

        logger.warn('Extended manifest contains ' + detail + ', verify that they do not undermine the defense');
        return false;
    }

    /**
     * Report tracks and references that fetch bytes outside the cycle plan, and
     * reject them under strict mode 'manifest' and 'max'.
     *
     * Thumbnail tracks are fetched by ThumbnailTracks through its own loader,
     * XLink resolution fetches external XML before playback starts, callback or
     * reload event streams fire a request at a content-relative time chosen by
     * the manifest author, and a DVB font is fetched by the browser. None of
     * them passes through DashHandler, so no cycle describes them, and their
     * existence and timing are the title's.
     *
     * Called after DashParser has run. These are nested elements and namespaced
     * attributes; reading the parsed tree is the only way to tell an xlink:href
     * attribute from the same characters sitting in an element's text.
     *
     * Detecting XLink here is still early enough to stop the fetch. ManifestLoader
     * parses, then runs this gate, and only afterwards calls
     * xlinkController.resolveManifestOnLoad() - the one entry point to xlink
     * fetching, with a single call site. A rejection returns before it, so
     * no external XML is requested.
     *
     * @param {Object} manifest - Manifest as parsed by DashParser.
     * @param {string} [url] - Original request URL, for the error message.
     * @returns {boolean} True when rejected and manifest loading must stop.
     */
    function rejectIfUnshapedTracks(manifest, url) {
        const strictMode = getStrictMode();
        if (strictMode === DodgeConstants.STRICT_MODE.NONE) {
            return false;
        }

        const findings = [];
        const thumbnails = _findThumbnailTracks(manifest);
        if (thumbnails.length > 0) {
            findings.push('thumbnail tracks (' + thumbnails.join(', ') + ')');
        }
        const xlink = _findXlinkReferences(manifest);
        if (xlink.length > 0) {
            findings.push('XLink references (' + xlink.join(', ') + ')');
        }
        const events = _findNetworkEventStreams(manifest);
        if (events.length > 0) {
            findings.push('event streams with network side effects (' + events.join(', ') + ')');
        }
        const fonts = _findFontDownloads(manifest);
        if (fonts.length > 0) {
            findings.push('downloaded DVB fonts (' + fonts.join(', ') + ')');
        }

        if (findings.length === 0) {
            return false;
        }

        const detail = findings.join(' and ') + ' that bypass Dodge defense';
        if (strictMode === DodgeConstants.STRICT_MODE.MANIFEST || strictMode === DodgeConstants.STRICT_MODE.MAX) {
            logger.error('Extended manifest contains ' + detail + ', rejected by strict mode ' + strictMode);
            _triggerStrictModeError(url);
            return true;
        }

        logger.warn('Extended manifest contains ' + detail +
            ', verify that their sizes do not create a distinguishing traffic pattern!');
        return false;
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

    /**
     * Get the number of partial responses, pending init events, and pending
     * media events for a stream.
     */
    function getStreamStats(streamId) {
        const state = _getStreamState(streamId);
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
        const dashHandler = sp && sp.getDashHandler ? sp.getDashHandler() : null;
        const switchFloor = dashHandler && dashHandler.getSwitchFloor ? dashHandler.getSwitchFloor() : -Infinity;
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
        const state = _getStreamState(streamId);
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
        if (!streamController) { return false; }
        return streamController.getActiveStreamProcessors()
            .some(sp => sp.getDashHandler() && sp.getDashHandler().getIsDefended());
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

    /**
     * True when Dodge playback is in the trailing padding phase: at least one
     * active stream processor's handler is trailing, or its buffer controller
     * still holds the phase open, from the first trailing cycle until the
     * stream has left the phase (see DodgeBufferControllerOverride
     * .isTrailingPhaseOpen). The gap controller reads this to suppress the
     * jump to the declared end, so it has to cover the whole phase: the last
     * response's flight, and the hand-off from the released completion to the
     * media source's end-of-stream. dash.js leaves the stream's finished
     * buffering standing through a seek back once it has finished, while the
     * seek has every buffer controller buffer again, so the phase is over only
     * where each stream processor's own buffering has completed as well
     * (_isEveryTypeCompleted).
     * @returns {boolean}
     */
    function isDodgeTrailing() {
        if (!streamController) { return false; }
        const stream = streamController.getActiveStream && streamController.getActiveStream();
        if (stream && stream.getHasFinishedBuffering && stream.getHasFinishedBuffering() && _isEveryTypeCompleted()) {
            return false;
        }
        return streamController.getActiveStreamProcessors().some((sp) => {
            const dashHandler = sp.getDashHandler && sp.getDashHandler();
            if (dashHandler && dashHandler.getIsTrailing && dashHandler.getIsTrailing()) { return true; }
            const bc = sp.getBufferController && sp.getBufferController();
            return !!(bc && bc.isTrailingPhaseOpen && bc.isTrailingPhaseOpen());
        });
    }

    /**
     * True while playback must not end yet: a defended stream is in its
     * trailing phase (isDodgeTrailing), or a stream's end waits for the playhead
     * clock to get to the end of the plan (DodgeBufferControllerOverride
     * .holdsStreamEnd), with or without trailing padding. StreamController
     * does not end playback itself while it is, and the gap controller does not
     * jump to the stream's end. The buffer controllers answer for
     * the end, and the active stream's finished buffering does not: dash.js leaves
     * that set through a seek back once playback has ended, and the end waits again.
     * Once the element has been put at the end of the plan, it stays true until the
     * element's `ended`, for a second at most: between the two, dash.js's own end of
     * playback would seek an element at or past the period's end to the period's end
     * as a seek of the viewer's.
     *
     * In a defended period other than the last, once it has finished buffering and
     * playback has started, it is true: the period ends where the playhead clock gets
     * to its end. Asked with the clock there, it ends the period once the
     * task that asked is over, and asked before, it has the clock looked at again
     * until it gets there. A period ends so once, until a seek of the viewer's.
     * @returns {boolean}
     */
    function holdsPlaybackEnd() {
        const periodInfo = _getEndingPeriodInfo();
        if (periodInfo && periodInfo.id === endedPeriodId) {
            return true;
        }
        const secondsToPeriodEnd = periodInfo ? _getSecondsToPeriodEnd(periodInfo) : NaN;
        if (!isNaN(secondsToPeriodEnd)) {
            _watchPeriodEnd(secondsToPeriodEnd);
            return true;
        }
        if (isDodgeTrailing()) { return true; }
        if (isPlaybackAtPlanEnd() && !isEndedSincePlanEnd && Date.now() - planEndAtInMs < PLAN_END_ENDED_WAIT_IN_MS) {
            return true;
        }
        if (!streamController) { return false; }
        return streamController.getActiveStreamProcessors().some((sp) => {
            const bc = sp.getBufferController && sp.getBufferController();
            return !!(bc && bc.holdsStreamEnd && bc.holdsStreamEnd());
        });
    }

    /**
     * The active period's stream info where it is a defended period other than the
     * last whose buffering has finished, whose end waits for the playhead clock;
     * null otherwise. dash.js leaves the stream's finished buffering standing
     * through a seek of the viewer's within the period (only a deactivation and a
     * track change reset it), while the seek has every buffer controller buffer
     * again (BufferController.prepareForPlaybackSeek): until they have, the clock
     * stands at the end of what is buffered wherever the rate falls short, which
     * is not the end of the period's media, so each stream processor's own
     * completion counts too, the audio's and the video's as the stream counts them.
     * @returns {Object|null}
     * @private
     */
    function _getEndingPeriodInfo() {
        const stream = streamController && streamController.getActiveStream ? streamController.getActiveStream() : null;
        const streamInfo = stream && stream.getStreamInfo ? stream.getStreamInfo() : null;
        const isFinished = !!(stream && stream.getHasFinishedBuffering && stream.getHasFinishedBuffering());
        if (!streamInfo || streamInfo.isLast !== false || !isFinished || !isDodgeActive()) {
            return null;
        }
        return _isEveryTypeCompleted() ? streamInfo : null;
    }

    // Whether the active stream's audio and video stream processors have each completed their buffering, as the stream
    // counts them.
    function _isEveryTypeCompleted() {
        return streamController.getActiveStreamProcessors()
            .filter((sp) => sp.getType() === Constants.AUDIO || sp.getType() === Constants.VIDEO)
            .every((sp) => sp.isBufferingCompleted());
    }

    /**
     * Wall-clock seconds until the playhead clock gets to the end of the period
     * `streamInfo` describes, once playback has started; NaN before. 0 once the
     * clock is at the period's end, or stands short of it at the end of the
     * period's media.
     *
     * dash.js ends a period where its 200 ms check finds the real playhead past the
     * period's end (StreamController._isPlaybackEndReached). A member's real
     * playhead runs behind the clock by what its seeks across holes and its stalls
     * cost it, so each member's period ended at a moment its own media set, and a
     * check could find one member's playhead there and the next member's only 200 ms
     * later. The switch's work on the main thread, and the next period's first
     * requests where its buffers are not kept, came then. Its finished buffering
     * comes at a moment the plan sets, and with it the clock stands at the end of
     * the period's media, where every member's clock is at the same moment: past it
     * only where the next period's media is in already.
     * @param {Object} streamInfo
     * @returns {number}
     * @private
     */
    function _getSecondsToPeriodEnd(streamInfo) {
        const nowInSeconds = Date.now() / 1000;
        if (isNaN(playheadClock.getTime(nowInSeconds))) {
            return NaN;
        }
        return playheadClock.getSecondsToStop(streamInfo.start + streamInfo.duration, nowInSeconds);
    }

    /**
     * Whether a jump of the gap controller waits for Dodge: a jump to the
     * end of a defended period or past it while that end waits for the playhead
     * clock, which would show the next period's media before the period ends;
     * and a jump from before the start of the active period, a defended one after
     * the first, into it, which the buffer controller makes once the element gets
     * there (DodgeBufferControllerOverride.playFromPeriodStart). The element of a
     * member whose earlier period is shorter than its set's, declared at the set's
     * length, stands at the end of its media while the clock plays through its
     * trailing padding: the gap controller would jump the hole up to the next
     * period's media once that is in, at a moment of the member's own, and,
     * from a real playhead behind the clock, wait the whole hole again first.
     * @param {Object} jump - `{ isToNextRange, toInSeconds, fromInSeconds }`, as the gap controller asks.
     * @returns {boolean}
     */
    function holdsGapJump(jump) {
        if (!jump || isNaN(jump.toInSeconds) || !streamController || !isDodgeActive()) {
            return false;
        }
        const periodInfo = _getEndingPeriodInfo();
        const periodEndInSeconds = periodInfo ? periodInfo.start + periodInfo.duration : NaN;
        if (jump.toInSeconds >= periodEndInSeconds - PERIOD_EDGE_TOLERANCE_IN_SECONDS) {
            return true;
        }
        const stream = streamController.getActiveStream ? streamController.getActiveStream() : null;
        const streamInfo = stream && stream.getStreamInfo ? stream.getStreamInfo() : null;
        return !!streamInfo && streamInfo.index > 0 &&
            jump.fromInSeconds < streamInfo.start - PERIOD_EDGE_TOLERANCE_IN_SECONDS &&
            jump.toInSeconds >= streamInfo.start - PERIOD_EDGE_TOLERANCE_IN_SECONDS;
    }

    /**
     * The element's buffered ranges: where every media type has media, so where
     * the element can play (DodgeBufferControllerOverride.playFromPeriodStart).
     * @returns {TimeRanges|null}
     */
    function getElementBufferedRanges() {
        return mediaPlayer && mediaPlayer.getVideoElement ? mediaPlayer.getVideoElement().buffered : null;
    }

    /**
     * Whether the element stands right before a hole in what it can play: in a hole, or where its media ends within
     * `gaps.threshold` with more after it (DodgeGapControllerOverride._shouldIgnoreSeekingState).
     * @returns {boolean}
     */
    function isSeekingBeforeHole() {
        const element = mediaPlayer && mediaPlayer.getVideoElement ? mediaPlayer.getVideoElement() : null;
        const ranges = element ? element.buffered : null;
        if (!ranges) {
            return false;
        }
        const timeInSeconds = element.currentTime;
        for (let i = 0; i < ranges.length; i++) {
            if (ranges.end(i) <= timeInSeconds) {
                continue;
            }
            if (ranges.start(i) > timeInSeconds) {
                return true;
            }
            return ranges.end(i) - timeInSeconds <= settings.get().streaming.gaps.threshold && i + 1 < ranges.length;
        }
        return false;
    }

    // A period has begun to play. Its streams tell the playhead clock where their media ends at once: until then the
    // clock knows the ends the period before reported, which reach into this period's media only where the two are
    // contiguous, and would wait there. Where the element still stands short of the period, a defended stream's buffer
    // controller puts it at the period's start, at once from a hole, or once the media before it has played.
    // A period that was not loaded ahead (a seek of the viewer's cancels the loading) begins to play before its streams'
    // first requests, when their handlers learn that they are defended, so the representation each stream processor
    // selected is looked up, as the buffer controller looks it up for its level.
    function _onPeriodSwitchCompleted() {
        if (!streamController) {
            return;
        }
        const bufferControllers = streamController.getActiveStreamProcessors()
            .filter(_isDefendedStreamProcessor)
            .map((p) => (p.getBufferController ? p.getBufferController() : null))
            .filter((bc) => !!bc);
        bufferControllers.forEach((bc) => {
            if (bc.updateBufferLevel) {
                bc.updateBufferLevel();
            }
        });
        const mover = bufferControllers.find((bc) => !!bc.playFromPeriodStart);
        if (mover) {
            mover.playFromPeriodStart();
        }
    }

    function _isDefendedStreamProcessor(streamProcessor) {
        const dashHandler = streamProcessor.getDashHandler ? streamProcessor.getDashHandler() : null;
        if (dashHandler && dashHandler.getIsDefended && dashHandler.getIsDefended()) {
            return true;
        }
        return isDefendedRepresentation(streamProcessor.getRepresentation ? streamProcessor.getRepresentation() : null);
    }

    function _watchPeriodEnd(secondsToEnd) {
        if (periodEndTimer !== null) {
            return;
        }
        periodEndTimer = setTimeout(_onPeriodEndTimer, Math.min(secondsToEnd * 1000, PERIOD_END_CHECK_IN_MS));
    }

    // dash.js takes PLAYBACK_ENDED for a period other than the last as that period's end and goes on to the next
    // (StreamController._onPlaybackEnded), as when its own check finds the real playhead past the period's end, which
    // holdsPlaybackEnd keeps it from doing first. A seek of the viewer's or a pause has the clock looked at again.
    function _onPeriodEndTimer() {
        periodEndTimer = null;
        const periodInfo = _getEndingPeriodInfo();
        if (!periodInfo || periodInfo.id === endedPeriodId) {
            return;
        }
        const secondsToEnd = _getSecondsToPeriodEnd(periodInfo);
        if (secondsToEnd > 0) {
            _watchPeriodEnd(secondsToEnd);
        } else if (secondsToEnd === 0 &&
                !(streamController.getIsStreamSwitchInProgress && streamController.getIsStreamSwitchInProgress())) {
            logger.debug(`The playhead clock got to the end of period ${periodInfo.id}, ending it`);
            endedPeriodId = periodInfo.id;
            eventBus.trigger(events.PLAYBACK_ENDED, { isLast: false });
        }
    }

    /**
     * The last period has finished buffering, and StreamController ends the media
     * source once this returns, in the same task. Where the playhead clock has got to
     * the end of the plan, the buffer controllers put the element at the end of its
     * media first (DodgeBufferControllerOverride.playToTheEnd).
     * @param {object} e
     * @private
     */
    function _onStreamBufferingCompleted(e) {
        if (!e || !e.streamInfo || !e.streamInfo.isLast || !streamController) {
            return;
        }
        streamController.getActiveStreamProcessors().forEach((sp) => {
            const bc = sp.getBufferController && sp.getBufferController();
            if (bc && bc.playToTheEnd) {
                bc.playToTheEnd();
            }
        });
    }

    /**
     * Notes that the element has been put at the end of its media where the
     * playhead clock got to the end of the plan (DodgeBufferControllerOverride),
     * until a seek of the viewer's: nothing is left to play then.
     */
    function markPlaybackAtPlanEnd() {
        if (!isPlaybackAtPlanEnd()) {
            planEndAtInMs = Date.now();
            isEndedSincePlanEnd = false;
        }
    }

    /**
     * Whether the element has been put at the end of the plan, and no seek of the
     * viewer's has come since. The gap controller jumps no gap then.
     * @returns {boolean}
     */
    function isPlaybackAtPlanEnd() {
        return !isNaN(planEndAtInMs);
    }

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
        _releaseSourceSettings();
        playheadClock.forget();
        planEndAtInMs = NaN;
        isEndedSincePlanEnd = false;
        viewerSeekFromInSeconds = NaN;
        presentationStartInSeconds = NaN;
        isBeforeFirstPlay = true;
        clearTimeout(periodEndTimer);
        periodEndTimer = null;
        endedPeriodId = null;
        latestResponseTimeInMs = NaN;
        if (!defenseRegistry.hasContent() && streamState.size === 0) {
            return;
        }
        logger.debug('Source torn down, dropping the defense set it was loaded with');
        defenseRegistry.reset();
        parsedSiblingsByPeriod = null;
        startBaseUri = null;
        streamState.clear();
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
        eventBus.off(events.INITIAL_STREAM_SWITCH, _onInitialStreamSwitch, instance);
        eventBus.off(events.PLAYBACK_STARTED, _onPlaybackStarted, instance);
        eventBus.off(events.PLAYBACK_PLAYING, _onPlaybackPlaying, instance);
        eventBus.off(events.PLAYBACK_PAUSED, _onPlaybackPaused, instance);
        eventBus.off(events.PLAYBACK_SEEKING, _onPlaybackSeeking, instance);
        eventBus.off(events.PLAYBACK_RATE_CHANGED, _onPlaybackRateChanged, instance);
        eventBus.off(events.PLAYBACK_ENDED, _onPlaybackEnded, instance);
        if (events.PERIOD_SWITCH_COMPLETED) {
            eventBus.off(events.PERIOD_SWITCH_COMPLETED, _onPeriodSwitchCompleted, instance);
        }
        if (events.STREAM_BUFFERING_COMPLETED) {
            eventBus.off(events.STREAM_BUFFERING_COMPLETED, _onStreamBufferingCompleted, instance);
        }
        eventBus.off(events.SETTING_UPDATED_ABR_ACTIVE_RULES, _keepUnsupportedAbrRulesOff, instance);
        _releaseSourceSettings();
        if (events.NEED_KEY) {
            eventBus.off(events.NEED_KEY, _onNeedKey, instance);
        }
        if (events.KEY_SESSION_CREATED) {
            eventBus.off(events.KEY_SESSION_CREATED, _onKeySessionCreated, instance);
        }
        defenseRegistry.reset();
        parsedSiblingsByPeriod = null;
        startBaseUri = null;
        streamState.clear();
        playheadClock.forget();
        planEndAtInMs = NaN;
        viewerSeekFromInSeconds = NaN;
        presentationStartInSeconds = NaN;
        isBeforeFirstPlay = true;
        isEndedSincePlanEnd = false;
        clearTimeout(periodEndTimer);
        periodEndTimer = null;
        endedPeriodId = null;
        latestResponseTimeInMs = NaN;
    }

    // ************************************************************************
    // THE PLAYHEAD CLOCK
    // ************************************************************************

    /**
     * The playhead a player without holes would have, which a defended stream's
     * buffer controller measures its level against (utils/PlayheadClock.js).
     * One per player, since the media types share the playhead.
     * @returns {Object}
     */
    // Read by DodgeBufferControllerOverride and by shouldHoldSwitch.
    function getPlayheadClock() {
        return playheadClock;
    }

    /**
     * Where the playhead clock stood when the latest seek of the viewer's moved
     * it, in seconds; NaN before one, and where playback had not started. A
     * member's real playhead is behind the clock, so dash.js has pruned no
     * member's media within `bufferToKeep` of it; further back, a member that
     * still pruned has lost media that one whose buffering had completed keeps
     * (DodgeBufferControllerOverride.hasBufferAtTime).
     * @returns {number}
     */
    function getViewerSeekFrom() {
        return viewerSeekFromInSeconds;
    }

    /**
     * Whether the extended manifest defends `representation`, by the lookup a
     * stream's handler makes at the stream's first request
     * (DashHandler.updateDefendedStreamInfo). A stream that starts during
     * playback, the next period's, can report a buffer level before that
     * request, and that level is measured against the playhead clock as its
     * later ones are, or it would follow the real playhead, and with it each
     * member's own holes.
     * @param {Object} representation
     * @returns {boolean}
     */
    // Read by DodgeBufferControllerOverride.
    function isDefendedRepresentation(representation) {
        return !!(representation && representation.adaptation && representation.adaptation.period &&
            defenseRegistry.getDefendedStreamInfo(representation.id, representation.adaptation.period.index));
    }

    // Where dash.js starts the presentation, from the MPD and the application's start time, the same in every
    // member. Where a member's first frame lies past it, dash.js moves the element there before playback.
    function _onInitialStreamSwitch(e) {
        presentationStartInSeconds = e && !isNaN(e.startTime) ? e.startTime : NaN;
    }

    // Where the clock starts at the first play of a source: where dash.js starts the presentation, not where the
    // element stands. With a start level, playback is asked for once dash.js has moved the element to its first frame,
    // each member's own. Where the clock is forgotten later (a manifest refreshed during playback), it starts again at
    // the element.
    function _getClockStartInSeconds(elementTimeInSeconds) {
        return !isBeforeFirstPlay || isNaN(presentationStartInSeconds) ? elementTimeInSeconds : presentationStartInSeconds;
    }

    /**
     * Where the playhead clock will start at the first play: where dash.js starts the presentation, or the target of a
     * seek of the viewer's made before playback. A defended stream measures its level from here until playback
     * starts, as it measures it from the clock after: from the element, the member's own first frame, where dash.js
     * moves it before playback, would have decided when a start level is reached (DodgeBufferControllerOverride).
     * @returns {number} NaN where neither is known, and once the source has played
     */
    function getClockStartInSeconds() {
        return isBeforeFirstPlay ? presentationStartInSeconds : NaN;
    }

    // Playback has been asked for (dash.js's play(), the element's `play`): the clock
    // starts here, at a moment the plan sets in every member, since dash.js asks once
    // the level reaches the start level, and stands where the buffered media ends
    // until releases move that end. The element starts once its own appends are in,
    // later by what each member's segments take, which the clock does not follow.
    function _onPlaybackStarted(e) {
        playheadClock.play(Date.now() / 1000, _getClockStartInSeconds(e.startTime));
        isBeforeFirstPlay = false;
    }

    // dash.js playback events drive the clock; e.playingTime is the real playhead
    // when playback (re)starts. It anchors the clock only where `play` did not,
    // and otherwise resumes it.
    function _onPlaybackPlaying(e) {
        playheadClock.play(Date.now() / 1000, _getClockStartInSeconds(e.playingTime));
        isBeforeFirstPlay = false;
    }

    function _onPlaybackPaused() {
        playheadClock.pause(Date.now() / 1000);
    }

    // Not triggered for an internal seek, which is how the gap controller jumps
    // a hole, so only a seek of the viewer's moves the clock. It goes to the
    // target at once and waits there for the media released after the seek;
    // the element plays again once each member's own appends of it are in.
    function _onPlaybackSeeking(e) {
        viewerSeekFromInSeconds = playheadClock.getTime(Date.now() / 1000);
        playheadClock.seek(Date.now() / 1000, e ? e.seekTime : NaN);
        // Before playback the clock forgets, and starts at the next play where the seek goes.
        presentationStartInSeconds = e && !isNaN(e.seekTime) ? e.seekTime : NaN;
        planEndAtInMs = NaN;
        isEndedSincePlanEnd = false;
        endedPeriodId = null;
        // BOLA resets its state at the same event: a refetch's buffer directives must not take it back to where the
        // plan was before the seek.
        streamState.forEach(state => state.directivePositions.clear());
    }

    function _onPlaybackEnded() {
        isEndedSincePlanEnd = true;
    }

    // A synthetic stall halts the real playhead with a rate of 0 when a member's own media runs out;
    // the clock stops where a player without holes would, at the buffer's nominal end, so it runs on.
    function _onPlaybackRateChanged(e) {
        if (e.playbackRate > 0) {
            playheadClock.setRate(Date.now() / 1000, e.playbackRate);
        }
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
        if (!streamController || !mediaType) {
            return null;
        }
        let processors = streamController.getActiveStreamProcessors();
        if (streamId && streamController.getStreamById) {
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
        return sp && sp.getBufferController ? sp.getBufferController() : null;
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
        const drop = (queue, typeOf) => {
            for (let i = queue.length - 1; i >= 0; i--) {
                if (mediaType === undefined || typeOf(queue[i]) === mediaType) {
                    queue.splice(i, 1);
                }
            }
        };
        drop(state.pendingInit, (entry) => entry.mediaType);
        drop(state.pendingMedia, (entry) => entry.mediaType);
        drop(state.partialSegments, (piece) => piece.request.mediaType);
        drop(state.upgradePieces, (piece) => piece.request.mediaType);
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
     * it raised the first member's level a segment, and its later requests
     * went with it.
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

        // Walked backwards so entries can be spliced out, then restored to
        // completion order for the sort below.
        function take(queue) {
            const taken = [];
            for (let i = queue.length - 1; i >= 0; i--) {
                if (queue[i].mediaType !== e.mediaType) {
                    continue;
                }
                taken.push(queue[i]);
                queue.splice(i, 1);
            }
            return taken.reverse();
        }

        // Pieces of a refetch that the switch cut short would never complete.
        // On a representation switch of this media type: drop collected refetch
        // pieces (see _collectUpgrade); their segment's refetch was cut short by
        // the switch and would never complete.
        state.upgradePieces = state.upgradePieces.filter((p) => p.request.mediaType !== e.mediaType);

        // What the outgoing representation queued, a segment whole but not yet released, goes: the new
        // representation's plan fetches every segment not yet released again (the resume counts what is queued as
        // needed, getLowestQueuedIndex). A member whose plan brought a segment whole ahead of its buffer directive
        // has it queued where a set-mate's pieces of it are still to come; released here, it raised that member's
        // level a segment, and its later requests went with it (SW-5).
        const stale = take(state.pendingInit).concat(take(state.pendingMedia));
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
    // PARTIAL SEGMENT COMBINATION
    // ************************************************************************

    function _getStreamState(streamId) {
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
        const positions = _getStreamState(streamId).directivePositions;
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

    function _isBufferActive(buffer) {
        if (Array.isArray(buffer)) {
            return buffer.length > 0;
        }
        return !!buffer;
    }

    // Orders a flush set for release. Init events carry index NaN and always
    // lead, since the SourceBuffer needs the init segment before any media that
    // depends on it. Array.prototype.sort is stable, so entries that tie keep
    // completion order.
    function _releaseOrder(a, b) {
        const aInit = isNaN(a.index);
        const bInit = isNaN(b.index);
        if (aInit !== bInit) {
            return aInit ? -1 : 1;
        }
        return aInit ? 0 : a.index - b.index;
    }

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
            // HTTPLoader has exhausted its retries. The cycle is requested again
            // after dash.js's retry interval for its type, built from the plan at
            // the same place (the DashHandler override hears of the failure from
            // this same event), as dash.js requests a failed segment again, and the
            // stream does not move on without it: an outage longer than the
            // retries then costs the time it lasts, not the session. Every member
            // of a set under the same network sends the same requests through it.
            //
            // dash.js must not handle the failure itself: it would request whatever
            // it wanted next. Nulling the sender stops FragmentController, but not
            // everything reads that field. StreamProcessor._onFragmentLoadingCompleted
            // does not, and it gates _handleFragmentLoadingError on
            // `e.error && e.request.serviceLocation`. So drop the service location too.
            e.sender = null;
            e.request.serviceLocation = null;
            const retryIntervalInMs = settings.get().streaming.retryIntervals[request.type];
            logger.warn(request.mediaType + ' download failed after all retries; requesting the same cycle again in ' +
                retryIntervalInMs + ' ms. URL: ' + request.url);
            const sp = _getStreamProcessor(request.mediaType, strInfo.id);
            const sc = sp ? sp.getScheduleController() : null;
            if (sc) {
                sc.startScheduleTimer(retryIntervalInMs);
            }
            return;
        }

        // Stop propagation; this request will be handled entirely by Dodge.
        e.sender = null;

        if (!bytes || !strInfo) {
            logger.warn('No ' + request.mediaType + ' bytes to push or stream is inactive.');
            return;
        }

        // An origin that ignores the Range header answers a range request with
        // the whole resource and a 200, which HTTPLoader accepts as success (it
        // tests for 2xx, never for 206, and reads no Content-Range). Assembling
        // from that body overruns the buffer sized from the declared range and
        // throws out of this handler, which EventBus does not guard.
        //
        // The crash is the smaller half. If ranges are not being served, every
        // cycle fetches the whole segment, so the defense is broken. Stall rather
        // than play on: a defense that cannot run correctly must not run at all.
        //
        // A shorter response is the same failure from the other side: a range
        // past the end of the resource, or a file changed since its sizes were
        // measured. Its size on the wire is not the one the plan sent for it,
        // and every other member of the set sends the plan's.
        const requested = _parseRequestRange(request);
        const requestedLength = requested.end - requested.start + 1;
        if (requested.end >= requested.start && bytes.byteLength !== requestedLength) {
            // Record the stall, for the same reason the download failure above
            // records it: returning here stops this response, but not the next
            // request. StreamProcessor restarts the schedule timer for text on
            // every fragment completion, before it reads the error or the sender,
            // and a seek or PLAYBACK_STARTED restarts it for any media type.
            _getStreamState(strInfo.id).stalled.add(request.mediaType);
            const cause = bytes.byteLength > requestedLength
                ? 'the origin ignored the Range header, so cycles are fetching whole segments'
                : 'the origin answered the Range header with fewer bytes than the plan measured';
            logger.error(request.mediaType + ' response is ' + bytes.byteLength + ' bytes for a ' +
                requestedLength + '-byte range request; ' + cause + ', and the defense is not running. ' +
                'Stalling. URL: ' + request.url);
            return;
        }

        const state = _getStreamState(strInfo.id);
        const { partialSegments, pendingInit, pendingMedia } = state;
        // The wait before the next request runs from here, not from whenever this
        // response's segments finish appending (getResponseTimeInMs).
        state.responseTimesInMs.set(request.mediaType, Date.now());
        latestResponseTimeInMs = Date.now();
        // Record the position this response completes (cyclePosition is set by
        // the DashHandler override).
        if (!isInit && request.cyclePosition !== undefined) {
            state.lastCompleted.set(request.mediaType + ':' + (request.homeRepresentationId || request.representation.id),
                request.cyclePosition);
        }

        // A demoted request: part of a segment the player already has, refetched
        // after a switch (handled as padding). Its bytes are collected and may
        // replace the buffered copy.
        if (request.demoted && !isInit && !request.homeRepresentationId) {
            _collectUpgrade(state, request, bytes, strInfo.id);
        }

        // Check if any pending events should be fired first.
        // Pending events are stored in reverse chronological order.
        let primaryEvent = null;
        let secondaryEvents = [];

        // If the buffer flag is active, flush pendingMedia and pendingInit and
        // populate secondaryEvents with the pending events.
        // When buffer is an array of segment indices (selective buffer), only
        // pending media events whose index is in the array are flushed; others
        // stay queued. Pending init events are only flushed for boolean true.
        if (_isBufferActive(request.buffer)) {
            const selectiveIndices = Array.isArray(request.buffer) ? new Set(request.buffer) : null;

            // [data segments] Flush pending media events for same
            // stream and mediaType. Use the home representation ID for
            // matching: with quality overrides, consecutive cycles may
            // carry different representation IDs, but all belong to the
            // same defended stream and should be flushed together.
            const homeRepId = request.homeRepresentationId || request.representation.id;
            for (let i = pendingMedia.length - 1; i >= 0; i--) {
                const event = pendingMedia[i];
                if (event.streamId == strInfo.id && event.mediaType == request.mediaType) {
                    const eventHomeRepId = event.homeRepresentationId || event.representationId;
                    if (eventHomeRepId == homeRepId) {
                        if (!selectiveIndices || selectiveIndices.has(event.index)) {
                            secondaryEvents.push(event);
                            pendingMedia.splice(i, 1);
                        }
                    } else {
                        // A switch drains the queue as it happens
                        // (_onRepresentationSwitched), so what reaches here is
                        // a response that was already in flight when the
                        // representation changed and was queued afterwards. It
                        // cannot join this flush: the SourceBuffer is parsing
                        // against the incoming representation's init segment by
                        // now, so appending it would need a changeType. Drop it
                        // and let its segment index be refetched.
                        logger.debug('Discarding ' + request.mediaType + ' segment ' + event.index +
                            ' queued by representation ' + eventHomeRepId + ' after the switch to ' + homeRepId);
                        pendingMedia.splice(i, 1);
                    }
                }
            }

            // [init segments] Flush pending init events for same
            // stream and mediaType (boolean buffer only)
            if (!selectiveIndices) {
                for (let i = pendingInit.length - 1; i >= 0; i--) {
                    const event = pendingInit[i];
                    if (event.streamId == strInfo.id && event.mediaType == request.mediaType) {
                        secondaryEvents.push(event);
                        pendingInit.splice(i, 1);
                    }
                }
            }
        }

        // Accumulate partial responses (skip padding).
        if (!request.padding) {
            partialSegments.push({
                request: request,
                response: new Uint8Array(bytes)
            });
        }

        // If this is a full segment or completes a sequence of partial
        // segment downloads, combine partial responses and route. If the
        // buffer flag is set, a fragment loaded event is set as the primary
        // event. Otherwise, queue a loaded event + propagate a partial event.
        // 
        // If this is a partial segment download that does not complete a
        // sequence, just propagate a partial event. If it's a padding
        // download, propagate a padding loaded event.
        if (request.full) {
            const response = _concatPartialSegments(partialSegments, request.index, request.representation.id,
                request.mediaType);
            const chunk = _createDataChunk(response, request, strInfo.id, true);

            // Buffer the current segment when buffer is boolean true, or when
            // buffer is an array that includes this segment's index.
            const bufferCurrent = request.buffer === true
                || (Array.isArray(request.buffer) && request.buffer.indexOf(request.index) !== -1);
            if (bufferCurrent) {
                primaryEvent = {
                    chunk: chunk,
                    event: isInit ? events.INIT_FRAGMENT_LOADED : events.MEDIA_FRAGMENT_LOADED,
                    index: isInit ? NaN : request.index
                };
            } else {
                if (isInit) {
                    pendingInit.push({
                        chunk: chunk,
                        streamId: strInfo.id,
                        mediaType: request.mediaType,
                        representationId: request.representation.id,
                        event: events.INIT_FRAGMENT_LOADED,
                        index: NaN,
                        request: request
                    });
                } else {
                    pendingMedia.push({
                        chunk: chunk,
                        streamId: strInfo.id,
                        mediaType: request.mediaType,
                        representationId: request.representation.id,
                        homeRepresentationId: request.homeRepresentationId || null,
                        event: events.MEDIA_FRAGMENT_LOADED,
                        index: request.index,
                        request: request
                    });
                }
                primaryEvent = {
                    event: isInit ? events.INIT_FRAGMENT_PARTIAL : events.MEDIA_FRAGMENT_PARTIAL,
                    index: isInit ? NaN : request.index
                };
            }
        } else if (!request.padding) {
            primaryEvent = {
                event: isInit ? events.INIT_FRAGMENT_PARTIAL : events.MEDIA_FRAGMENT_PARTIAL,
                index: isInit ? NaN : request.index
            };
        } else {
            primaryEvent = {
                event: events.PADDING_LOADED,
                index: request.index
            };
        }

        const hasDataSecondary = secondaryEvents.some(
            ev => ev.event === events.MEDIA_FRAGMENT_LOADED
        );
        // ABR may check quality at every buffer (a response carrying a buffer
        // directive that releases media), never on an init response.
        const enableQualityCheck = !isInit && _isBufferActive(request.buffer);

        // Release order is segment order, not download order. A defense may
        // download segment 3 before segment 2, but the SourceBuffer must still
        // see indices ascending, so the whole flush set is sorted before it is
        // fired. secondaryEvents was built by walking the pending queues
        // backwards, so reverse it to keep completion order for ties.
        //
        // One event is left unsuppressed, and it is fired last, because
        // it is what re-arms the ScheduleController through the vanilla
        // _onBytesAppended path. After sorting that is the highest index in the
        // set, which is not necessarily the cycle that carried the buffer flag.
        secondaryEvents.reverse();

        const primaryIsAppend = primaryEvent.event === events.INIT_FRAGMENT_LOADED
            || primaryEvent.event === events.MEDIA_FRAGMENT_LOADED;

        if (primaryIsAppend) {
            secondaryEvents.push({
                chunk: primaryEvent.chunk,
                event: primaryEvent.event,
                index: primaryEvent.index,
                request: request
            });
        }
        secondaryEvents.sort(_releaseOrder);

        if (enableQualityCheck) {
            _reportBufferDirective(strInfo.id, request, secondaryEvents);
        }

        for (let i = 0; i < secondaryEvents.length; i++) {
            const event = secondaryEvents[i];
            const isLast = primaryIsAppend && i === secondaryEvents.length - 1;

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
            // be replayed on the wire (SW-6). The append records it again.
            if (event.event === events.INIT_FRAGMENT_LOADED && event.chunk && event.chunk.representation &&
                    !event.chunk.homeRepresentationId) {
                setLastInitializedRepresentation(request.mediaType, event.chunk.representation.id, strInfo.id);
            }

            eventBus.trigger(event.event,
                {
                    chunk: event.chunk,
                    request: event.request,
                    suppress: !isLast
                },
                { streamId: strInfo.id, mediaType: request.mediaType }
            );
        }

        if (primaryIsAppend) {
            // The wait before the next request runs from this response (PACE-13),
            // so the timer is re-armed here, as for a partial or padding response,
            // and not when the released segments finish appending: that takes each
            // member of a set its own time, and a defended stream's append does not
            // re-arm it (StreamProcessor._onBytesAppended). An alternate
            // representation's init segment is cached and never appended
            // at all.
            _schedule(enableQualityCheck, request.mediaType, strInfo.id);
        } else {
            eventBus.trigger(primaryEvent.event,
                {
                    index: primaryEvent.index,
                    representation: request.representation,
                    quality: request.quality,
                    byteLength: bytes.byteLength,
                    trail: request.trail,
                    buffer: request.buffer === true && !hasDataSecondary,
                    // Init padding names none.
                    trailingIndex: request.trailingIndex === undefined ? -1 : request.trailingIndex,
                    bufferFlag: enableQualityCheck,
                    suppress: false
                },
                { streamId: strInfo.id, mediaType: request.mediaType }
            );
        }
    }

    /**
     * A segment the player already has, fetched again after a resume (its
     * cycles are demoted to padding, since the plan's later cycles do not need
     * it). Its pieces are kept aside, and once the cycle that completes it has
     * arrived and they cover it from its first byte, the whole segment goes to
     * the buffer controller, which appends it if it is a better copy than the
     * buffered one (SW-7). Nothing else changes: the responses are padding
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
            const range = _parseRequestRange(piece.request);
            return [range.start, range.end < 0 ? range.start + piece.response.byteLength - 1 : range.end];
        }).sort((a, b) => a[0] - b[0]);
        // Walk the spans from the segment's first byte: any uncovered bytes
        // means the copy is incomplete (not offered).
        let nextByte = request.originalRange ? _parseRequestRange({ originalRange: request.originalRange }).start : 0;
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
        const assembled = _concatPartialSegments(state.upgradePieces, request.index, request.representation.id,
            request.mediaType);
        if (!isWhole) {
            logger.debug('Refetched ' + request.mediaType + ' segment ' + request.index + ' is not whole, not offered as an upgrade');
            return;
        }
        const sp = _getStreamProcessor(request.mediaType, streamId);
        const bc = sp && sp.getBufferController ? sp.getBufferController() : null;
        if (bc && bc.appendUpgrade) {
            // DodgeBufferControllerOverride.appendUpgrade decides whether it
            // goes in (better copy, safe to replace).
            bc.appendUpgrade(_createDataChunk(assembled, request, streamId, true));
        }
    }

    /**
     * Byte range a request asked for, using the same precedence the assembler
     * uses: `originalRange` from the MPD first, then the cycle's `range`,
     * which overrides it. An omitted start bound means 0 and an omitted end
     * bound means "not pinned", matching the range semantics DefenseRegistry
     * documents ("-855" is 0 through 855, "44-" runs to the end).
     *
     * @param {Object} request - The FragmentRequest to read.
     * @returns {{start: number, end: number}} Bounds, with `end` of -1 when
     *          the request did not pin one.
     */
    function _parseRequestRange(request) {
        let start = 0;
        let end = -1;

        const sources = [request.originalRange, request.range];
        for (let i = 0; i < sources.length; i++) {
            if (!sources[i]) {
                continue;
            }
            const tokens = String(sources[i]).split('-');
            const s = parseInt(tokens[0], 10);
            const e = parseInt(tokens[1], 10);
            if (!isNaN(s)) { start = s; }
            if (!isNaN(e)) { end = e; }
        }

        return { start, end };
    }

    // Combine partial responses for a given segment index / representation and
    // remove them from the partialSegments array.
    function _concatPartialSegments(partialSegments, index, representationId, mediaType) {
        logger.debug('Concat partial responses for segment with index ' + index + ', representation id ' + representationId);

        let pieces = [];
        let minRangeStart = Number.MAX_SAFE_INTEGER;
        let maxRangeEnd = 0;

        for (let i = partialSegments.length - 1; i >= 0; i--) {
            const piece = partialSegments[i];

            if ((index == piece.request.index || (isNaN(index) && isNaN(piece.request.index))) &&
                mediaType == piece.request.mediaType &&
                representationId == piece.request.representation.id) {

                const parsedRange = _parseRequestRange(piece.request);
                const rangeStart = parsedRange.start;
                let rangeEnd = parsedRange.end;

                if (rangeEnd < 0) {
                    rangeEnd = rangeStart + piece.response.byteLength - 1;
                }

                minRangeStart = Math.min(minRangeStart, rangeStart);
                maxRangeEnd = Math.max(maxRangeEnd, rangeEnd);
                pieces.push({ piece, rangeStart });

                partialSegments.splice(i, 1);
            }
        }

        const totalSize = maxRangeEnd - minRangeStart + 1;
        logger.debug('Found ' + pieces.length + ' partial responses (' + totalSize + ' bytes) for segment with index ' + index);

        const result = new Uint8Array(totalSize);
        for (let i = 0; i < pieces.length; i++) {
            const { piece, rangeStart } = pieces[i];
            result.set(piece.response, rangeStart - minRangeStart);
        }

        // Hand back the buffer, not the view. FragmentController sets chunk.bytes
        // to the loader's response, which is an ArrayBuffer, and TextSourceBuffer
        // and the ISOBoxer paths in StreamProcessor accept nothing else.
        return result.buffer;
    }

    function _createDataChunk(bytes, request, streamId, endFragment) {
        const chunk = new DataChunk();
        chunk.streamId = streamId;
        chunk.segmentType = request.type;
        chunk.start = request.startTime;
        chunk.duration = request.duration;
        chunk.end = chunk.start + chunk.duration;
        chunk.bytes = bytes;
        chunk.index = request.index;
        chunk.quality = request.quality;
        chunk.representation = request.representation;
        chunk.homeRepresentationId = request.homeRepresentationId || null;
        chunk.endFragment = endFragment;
        return chunk;
    }

    function _unsupportedAbrRules() {
        const rules = {};

        Object.values(Constants.QUALITY_SWITCH_RULES).forEach(name => {
            const key = name.charAt(0).toLowerCase() + name.slice(1);
            if (!SUPPORTED_QUALITY_SWITCH_RULES.has(key)) {
                rules[key] = { active: false };
            }
        });

        Object.values(Constants.ABANDON_FRAGMENT_RULES).forEach(name => {
            const key = name.charAt(0).toLowerCase() + name.slice(1);
            if (!SUPPORTED_ABANDON_FRAGMENT_RULES.has(key)) {
                rules[key] = { active: false };
            }
        });

        return rules;
    }

    // Only the rules that change: every change of the active rules has dash.js's ABRRulesCollection build its rules
    // again, and it adds the application's custom rules (addABRCustomRule) once more each time.
    function _setAbrRules(rules) {
        // Settings raises the event for each rule as it sets it, before the next.
        isSettingAbrRules = true;
        try {
            settings.update({ streaming: { abr: { rules } } });
        } finally {
            isSettingAbrRules = false;
        }
    }

    // An extended manifest accepted: the rules Dodge does not support are turned off, their values kept for when the
    // source is torn down. A second one before that keeps the first's record, which is the application's.
    function _holdUnsupportedAbrRules() {
        const rules = settings.get().streaming.abr.rules;
        const unsupported = _unsupportedAbrRules();
        if (!heldAbrRules) {
            heldAbrRules = {};
            Object.keys(unsupported).forEach(key => {
                heldAbrRules[key] = !!(rules[key] && rules[key].active);
            });
        }
        const active = Object.keys(unsupported).filter(key => rules[key] && rules[key].active);
        if (active.length > 0) {
            logger.info('ABR rules ' + active.join(', ') + ' turned off while this extended manifest is in force');
            _setAbrRules(_turnedOff(active));
        }
    }

    function _turnedOff(keys) {
        const rules = {};
        keys.forEach(key => {
            rules[key] = { active: false };
        });
        return rules;
    }

    /**
     * While an extended manifest is in force, an application can turn a rule
     * back on at any time: updateSettings, or resetSettings (which raises no
     * event) and a new source. The rules Dodge does not support stay off, and
     * the application's turning one on is kept for when the source is torn
     * down. Its turning one off is not seen: the rule reads off already,
     * and the event names no rule.
     */
    function _keepUnsupportedAbrRulesOff() {
        if (isSettingAbrRules || !heldAbrRules) {
            return;
        }
        const rules = settings.get().streaming.abr.rules;
        const unsupported = _unsupportedAbrRules();
        const active = Object.keys(unsupported).filter(key => rules[key] && rules[key].active);
        if (active.length === 0) {
            return;
        }
        active.forEach(key => {
            heldAbrRules[key] = true;
        });
        logger.warn('ABR rules ' + active.join(', ') + ' turned on, which Dodge does not support; turned off again');
        _setAbrRules(_turnedOff(active));
    }

    // The defended source torn down, or the module reset: what Dodge turned off or on for it goes back to the
    // application's values.
    function _releaseSourceSettings() {
        if (heldAbrRules) {
            const restored = {};
            Object.keys(heldAbrRules).forEach(key => {
                if (heldAbrRules[key]) {
                    restored[key] = { active: true };
                }
            });
            heldAbrRules = null;
            if (Object.keys(restored).length > 0) {
                _setAbrRules(restored);
            }
        }
        if (isHoldingSyntheticStalls) {
            isHoldingSyntheticStalls = false;
            settings.update({ streaming: { buffer: { syntheticStallEvents: { enabled: false } } } });
        }
        if (heldProgressTimeoutInMs !== null) {
            // Not where the application has set one since.
            if (settings.get().streaming.fragmentRequestProgressTimeout === -1) {
                settings.update({ streaming: { fragmentRequestProgressTimeout: heldProgressTimeoutInMs } });
            }
            heldProgressTimeoutInMs = null;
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
