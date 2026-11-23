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
import DodgeBufferControllerOverride from './overrides/DodgeBufferControllerOverride.js';
import DodgeDashHandlerOverride from './overrides/DodgeDashHandlerOverride.js';
import DodgeErrors from './errors/DodgeErrors.js';
import DodgeEvents from './events/DodgeEvents.js';
import DodgeFetchLoaderOverride from './overrides/DodgeFetchLoaderOverride.js';
import DodgeGapControllerOverride from './overrides/DodgeGapControllerOverride.js';
import DodgeScheduleControllerOverride from './overrides/DodgeScheduleControllerOverride.js';
import DodgeXHRLoaderOverride from './overrides/DodgeXHRLoaderOverride.js';
import Constants from '../streaming/constants/Constants.js';
import DodgeConstants from './constants/DodgeConstants.js';
import DashConstants from '../dash/constants/DashConstants.js';
import DashManifestModel from '../dash/models/DashManifestModel.js';
import { getDodgeDebug, setDodgeDebug } from './utils/DodgeDebug.js';
import { setDodgeSettings } from './utils/DodgeSettings.js';
import { createStrictModeReader, resolveNumericSetting } from './utils/StrictMode.js';
import { createPlayheadClock } from './utils/PlayheadClock.js';
import { getSwitchDryTimeInSeconds } from './utils/SwitchCost.js';
import FactoryMaker from '../core/FactoryMaker.js';
import EventBus from '../core/EventBus.js';
import { HTTPRequest } from '../streaming/vo/metrics/HTTPRequest.js';

// ABR rules that are compatible with Dodge's cycle-based download model.
// All built-in rules not in these sets are disabled at module load time.
// droppedFramesRule reads the decoder's dropped frames, which follow
// each title's resolution, frame, rate and codec.
const SUPPORTED_QUALITY_SWITCH_RULES = new Set(['bolaRule', 'throughputRule', 'insufficientBufferRule', 'switchHistoryRule']);
const SUPPORTED_ABANDON_FRAGMENT_RULES = new Set();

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
        isTurningAbrRulesOff = false,
        // Classes whose Dodge override registerExtensions could not register: an application extended them first.
        displacedOverrides = [],
        // Per period, each representation's siblings in MPD order, as the post-parse gate read them.
        parsedSiblingsByPeriod = null,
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
        // One clock per player instance, shared by the video and audio buffer controllers.
        playheadClock = createPlayheadClock();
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
        _applyAbrRules();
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
        eventBus.on(events.STREAM_TEARDOWN_COMPLETE, _onStreamTeardownComplete, instance);
        // The playhead clock follows playback.
        eventBus.on(events.PLAYBACK_STARTED, _onPlaybackStarted, instance);
        eventBus.on(events.PLAYBACK_PLAYING, _onPlaybackPlaying, instance);
        eventBus.on(events.PLAYBACK_PAUSED, _onPlaybackPaused, instance);
        eventBus.on(events.PLAYBACK_SEEKING, _onPlaybackSeeking, instance);
        eventBus.on(events.PLAYBACK_RATE_CHANGED, _onPlaybackRateChanged, instance);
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
        // after DashParser has run, by rejectIfUnshapedTracks(), rejectIfTitleShapesTraffic(),
        // and _warnAboutSideChannels(). The checks below need only the settings.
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
        if (resolveNumericSetting(settings, 'paddingLengthBase').value <= 0) {
            if (strictMode === DodgeConstants.STRICT_MODE.MAX) {
                logger.error('dodge.paddingLengthBase is not set to a positive number, request wire sizes are not normalized, rejected by strict mode max');
                _triggerStrictModeError(url);
                return false;
            } else if (strictMode !== DodgeConstants.STRICT_MODE.NONE) {
                logger.warn('dodge.paddingLengthBase is not set to a positive number, request wire sizes are not normalized, request lengths vary with the content being requested!');
            }
        }

        if (strictMode !== DodgeConstants.STRICT_MODE.NONE && settings.get().streaming.cmcd.enabled) {
            logger.warn('CMCD is enabled during Dodge playback - CMCD data is encrypted and is unlikely to aid passive fingerprinting; nor/nrr fields are suppressed');
        }

        // Rules reset to dash.js's defaults since the module loaded (resetSettings raises
        // no event) are turned off again for this source.
        _keepUnsupportedAbrRulesOff();

        // A defended stream fetches in the defended streams's order, never by time.
        // A playhead that runs on past its video, as some browsers (e.g., Chrome) let
        // the sound carry it once the video runs out, would leave the video behind
        // for good: what the defended stream fetches next lies behind the playhead,
        // and dash.js prunes it. dash.js's synthetic stall events hold the playhead
        // while a stream's buffer is at the stall threshold. Unlike the settings
        // below, this one is needed for playback, so it is turned on.
        if (!settings.get().streaming.buffer.syntheticStallEvents.enabled) {
            settings.update({ streaming: { buffer: { syntheticStallEvents: { enabled: true } } } });
            logger.warn('streaming.buffer.syntheticStallEvents turned on: a defended stream fetches in the defended stream\'s order and ' +
                'cannot catch up with a playhead that runs on past its video');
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

        return {
            mpd: extended['start']['mpd'],
            baseUri: extended['start']['base_uri'],
        };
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
     * Reason a representation's byte ranges have to be discovered at runtime,
     * or null when the MPD pins them.
     *
     * Mirrors `DashManifestModel._deriveSegmentInfo` plus the two guards that
     * decide whether `SegmentBaseLoader` runs: `Representation.hasInitialization()`
     * and `hasSegments()`. ObjectIron has already pushed an AdaptationSet- or
     * Period-level `SegmentBase` down onto each representation by this point,
     * so reading the representation alone is correct.
     *
     * @param {Object} representation - Parsed Representation node.
     * @returns {string|null} Human-readable reason, or null.
     */
    function _rangeDiscoveryReason(representation) {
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

        return reasons.length > 0 ? reasons.join(' and ') : null;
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
     * Thumbnail and sidecar text tracks are left to rejectIfUnshapedTracks.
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
     * Report representations whose byte ranges dash.js has to discover by
     * probing the media file, and reject them under strict mode 'max'.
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
     * of it is under cycle control: Defense designers should publish explicit
     * ranges, which reduces this to one fetch per representation with a
     * range that is already part of the anonymity set.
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

        const affected = [];
        const periods = (manifest && manifest[DashConstants.PERIOD]) || [];
        for (let p = 0; p < periods.length; p++) {
            const adaptations = periods[p][DashConstants.ADAPTATION_SET] || [];
            for (let a = 0; a < adaptations.length; a++) {
                const representations = adaptations[a][DashConstants.REPRESENTATION] || [];
                for (let r = 0; r < representations.length; r++) {
                    const reason = _rangeDiscoveryReason(representations[r]);
                    if (reason) {
                        affected.push((representations[r].id || '(no id)') + ': ' + reason);
                    }
                }
            }
        }

        if (affected.length === 0) {
            return false;
        }

        const detail = 'representations whose byte ranges dash.js must discover by probing the media file - ' +
            affected.join(', ') + ' - producing a request sequence that follows the file layout and is outside cycle control';

        if (strictMode === DodgeConstants.STRICT_MODE.MAX) {
            logger.error('Extended manifest contains ' + detail + ', rejected by strict mode max');
            _triggerStrictModeError(url);
            return true;
        }

        logger.warn('Extended manifest contains ' + detail +
            ', publish explicit Initialization@range and SegmentBase@indexRange to remove it!');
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
     * strictMode false, the check does not run.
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
        if (getStrictMode() === DodgeConstants.STRICT_MODE.NONE) {
            return false;
        }

        const periods = (manifest && manifest[DashConstants.PERIOD]) || [];
        const problems = [];

        // Representation id -> its sibling ids, per period, for the label and
        // quality checks. Tracks that never reach DashHandler are recorded
        // separately: they carry no cycles by design.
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
                const bypassesDashHandler = dashManifestModel.getIsTypeOf(adaptation, Constants.IMAGE) ||
                    (dashManifestModel.getIsText(adaptation) && !dashManifestModel.getIsFragmented(adaptation));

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
     * Under 'max', a request the padding cannot bring to a length every draw
     * reaches is not sent (WIRE-2): its own URL and Range header would be on the
     * wire. A media or init request stalls its stream, as a failed download does
     * (STALL-3); a request of no stream, the manifest's, refuses the source.
     *
     * @param {Object} [request] - The FragmentRequest, absent for a manifest request.
     * @param {string} url - The request URL, for the error message.
     * @returns {boolean} True when the request must not be sent.
     */
    function refuseUnpaddedRequest(request, url) {
        if (getStrictMode() !== DodgeConstants.STRICT_MODE.MAX) {
            return false;
        }
        const streamInfo = request && request.representation && request.representation.mediaInfo
            ? request.representation.mediaInfo.streamInfo : null;
        if (streamInfo && request.mediaType) {
            _getStreamState(streamInfo.id).stalled.add(request.mediaType);
            logger.error(request.mediaType + ' request is longer than dodge.paddingLengthBase, so its own length ' +
                'would be on the wire; not sent, stalling to preserve defense pattern. URL: ' + url);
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
        // Warn-only inspections run first so they are reported even when a gate
        // below rejects the manifest.
        _warnAboutSideChannels(manifest);

        return rejectIfDynamic(manifest, url) ||
            rejectIfTitleShapesTraffic(manifest, url) ||
            rejectIfRangeDiscovery(manifest, url) ||
            rejectIfUnshapedTracks(manifest, url) ||
            rejectIfManifestMismatch(manifest, url);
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
     * Sidecar text tracks: a whole subtitle file fetched in one request that no
     * cycle describes.
     *
     * `getIsFragmented` is the same call dash.js uses to set
     * `mediaInfo.isFragmented`, so a fragmented TTML or WebVTT track - which is
     * segmented and therefore shaped like any other track - is not flagged.
     */
    function _findSidecarTextTracks(manifest) {
        const found = [];
        _forEachAdaptation(manifest, (adaptation, period, index) => {
            if (dashManifestModel.getIsText(adaptation) && !dashManifestModel.getIsFragmented(adaptation)) {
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
     * ContentProtection anywhere in the manifest. DRM is allowed in every mode;
     * license traffic is simply not something the cycle plan covers.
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
     * Channels that emit their own requests but go to platform-wide endpoints,
     * so they are unlikely to identify the content on their own. Warned in every
     * mode except none, never a rejection.
     *
     * @param {Object} manifest - Manifest as parsed by DashParser.
     */
    function _warnAboutSideChannels(manifest) {
        if (getStrictMode() === DodgeConstants.STRICT_MODE.NONE) {
            return;
        }

        if (_hasContentProtection(manifest)) {
            logger.warn('Extended manifest contains DRM-protected content, which has not been tested with defenses, verify that license request patterns do not undermine the defense');
        }
        if (_hasDvbReporting(manifest)) {
            logger.warn('Extended manifest contains DVB Reporting - reporting requests go to a platform-wide endpoint and are unlikely to aid passive fingerprinting, but verify');
        }
    }

    /**
     * Report tracks and references that fetch bytes outside the cycle plan, and
     * reject them under strict mode 'max'.
     *
     * Thumbnail tracks are fetched by ThumbnailTracks through its own loader,
     * sidecar text is one unshaped request for a whole subtitle file, XLink
     * resolution fetches external XML before playback starts, and callback or
     * reload event streams fire a request at a content-relative time chosen by
     * the manifest author. None of them passes through DashHandler, so no cycle
     * describes them.
     *
     * Called after DashParser has run. These are nested elements and namespaced
     * attributes; reading the parsed tree is the only way to tell a fragmented
     * text track from a sidecar one, or an xlink:href attribute from the same
     * characters sitting in an element's text.
     *
     * Detecting XLink here is still early enough to stop the fetch. ManifestLoader
     * parses, then runs this gate, and only afterwards calls
     * xlinkController.resolveManifestOnLoad() - the one entry point to xlink
     * fetching, with a single call site. A 'max' rejection returns before it, so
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
        const text = _findSidecarTextTracks(manifest);
        if (text.length > 0) {
            findings.push('non-fragmented text tracks (' + text.join(', ') + ')');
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
        if (strictMode === DodgeConstants.STRICT_MODE.MAX) {
            logger.error('Extended manifest contains ' + detail + ', rejected by strict mode max');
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
     * True when a download failure has permanently stalled this stream and
     * media type, so nothing further should be scheduled for it.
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
     * response, which depends on its own segments, does not move the \equest.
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
     * media source's end-of-stream.
     * @returns {boolean}
     */
    function isDodgeTrailing() {
        if (!streamController) { return false; }
        const stream = streamController.getActiveStream && streamController.getActiveStream();
        if (stream && stream.getHasFinishedBuffering && stream.getHasFinishedBuffering()) { return false; }
        return streamController.getActiveStreamProcessors().some((sp) => {
            const dashHandler = sp.getDashHandler && sp.getDashHandler();
            if (dashHandler && dashHandler.getIsTrailing && dashHandler.getIsTrailing()) { return true; }
            const bc = sp.getBufferController && sp.getBufferController();
            return !!(bc && bc.isTrailingPhaseOpen && bc.isTrailingPhaseOpen());
        });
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
    
    function _onStreamTeardownComplete() {
        playheadClock.forget();
        if (!defenseRegistry.hasContent() && streamState.size === 0) {
            return;
        }
        logger.debug('Source torn down, dropping the defense set it was loaded with');
        defenseRegistry.reset();
        parsedSiblingsByPeriod = null;
        streamState.clear();
    }

    function reset() {
        eventBus.off(events.FRAGMENT_LOADING_COMPLETED, _onFragmentLoadingCompleted, instance);
        eventBus.off(events.INIT_FRAGMENT_PARTIAL, _onPartialSegment, instance);
        eventBus.off(events.MEDIA_FRAGMENT_PARTIAL, _onPartialSegment, instance);
        eventBus.off(events.PADDING_LOADED, _onPaddingLoaded, instance);
        eventBus.off(events.REPRESENTATION_SWITCHED, _onRepresentationSwitched, instance);
        eventBus.off(events.STREAM_TEARDOWN_COMPLETE, _onStreamTeardownComplete, instance);
        eventBus.off(events.PLAYBACK_STARTED, _onPlaybackStarted, instance);
        eventBus.off(events.PLAYBACK_PLAYING, _onPlaybackPlaying, instance);
        eventBus.off(events.PLAYBACK_PAUSED, _onPlaybackPaused, instance);
        eventBus.off(events.PLAYBACK_SEEKING, _onPlaybackSeeking, instance);
        eventBus.off(events.PLAYBACK_RATE_CHANGED, _onPlaybackRateChanged, instance);
        eventBus.off(events.SETTING_UPDATED_ABR_ACTIVE_RULES, _keepUnsupportedAbrRulesOff, instance);
        if (events.NEED_KEY) {
            eventBus.off(events.NEED_KEY, _onNeedKey, instance);
        }
        if (events.KEY_SESSION_CREATED) {
            eventBus.off(events.KEY_SESSION_CREATED, _onKeySessionCreated, instance);
        }
        defenseRegistry.reset();
        parsedSiblingsByPeriod = null;
        streamState.clear();
        playheadClock.forget();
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

    // Playback has been asked for (dash.js's play(), the element's `play`): the clock
    // starts here, at a moment the plan sets in every member, since dash.js asks once
    // the level reaches the start level, and stands where the buffered media ends
    // until releases move that end. The element starts once its own appends are in,
    // later by what each member's segments take, which the clock does not follow.
    function _onPlaybackStarted(e) {
        playheadClock.play(Date.now() / 1000, e.startTime);
    }

    // dash.js playback events drive the clock; e.playingTime is the real playhead
    // when playback (re)starts. It anchors the clock only where `play` did not,
    // and otherwise resumes it.
    function _onPlaybackPlaying(e) {
        playheadClock.play(Date.now() / 1000, e.playingTime);
    }

    function _onPlaybackPaused() {
        playheadClock.pause(Date.now() / 1000);
    }

    // Not triggered for an internal seek, which is how the gap controller jumps
    // a hole, so only a seek of the viewer's moves the clock. It goes to the
    // target at once and waits there for the media released after the seek;
    // the element plays again once each member's own appends of it are in.
    function _onPlaybackSeeking(e) {
        playheadClock.seek(Date.now() / 1000, e ? e.seekTime : NaN);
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
     * A media type's stream processor in the stream `streamId`, or in the active stream when no stream is named or
     * the stream controller does not know it. dash.js loads a multi-period presentation's next period while the one
     * before it plays, so a response, and the switch its ABR check asks about, can belong to a stream that is not
     * the active one.
     * @param {string} mediaType
     * @param {string} [streamId]
     * @returns {Object|null}
     */
    function _getStreamProcessor(mediaType, streamId) {
        if (!streamController || !mediaType) {
            return null;
        }
        const stream = streamId && streamController.getStreamById ? streamController.getStreamById(streamId) : null;
        const processors = stream ? stream.getStreamProcessors() : streamController.getActiveStreamProcessors();
        return processors.find(sp => sp.getType() === mediaType) || null;
    }

    /**
     * A media type's active BufferController, or null.
     * @param {string} mediaType
     * @returns {Object|null}
     */
    function getBufferController(mediaType) {
        const sp = _getStreamProcessor(mediaType);
        return sp && sp.getBufferController ? sp.getBufferController() : null;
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
     * The home representation is about to change. Release what the outgoing one
     * left queued.
     *
     * A buffer window spanning several segment indices, or selective buffering
     * deferring an index past a flush point, can still be open at this moment.
     * Those segments are downloaded and assembled, but they belong to the
     * representation being left: its init segment is what the SourceBuffer
     * needs in order to parse them. Dropping them leaves a hole no later cycle
     * refetches, because the incoming representation resumes at the last segment
     * index requested rather than the lowest one still queued.
     *
     * The announcement comes from `updateDefendedStreamInfo`, which StreamProcessor
     * calls before every init and media request and before
     * `appendInitSegmentFromCache`. That ordering is what makes the release safe
     * without a changeType, and it does not depend on the incoming representation
     * fetching an init segment at all: a defense may stage a sibling's init
     * segment ahead of time through an init cycle carrying `quality`, in which
     * case the incoming representation's init is appended straight from cache
     * with no request of its own.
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

        const stale = take(state.pendingInit).concat(take(state.pendingMedia));
        if (stale.length === 0) {
            return;
        }

        stale.sort(_releaseOrder);

        for (let i = 0; i < stale.length; i++) {
            const event = stale[i];

            // These segments enter the playback buffer like any other, so their
            // duration variance has to be absorbed. They are not trailing: their
            // representation is being left, not finishing.
            if (event.request) {
                event.request.buffer = true;
                event.request.trail = false;
            }

            logger.debug('Releasing queued ' + e.mediaType + ' segment ' + event.index +
                ' before leaving representation ' + e.previousRepresentationId);

            eventBus.trigger(event.event,
                {
                    chunk: event.chunk,
                    request: event.request,
                    suppress: true
                },
                { streamId: e.streamId, mediaType: e.mediaType }
            );
        }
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
            });
        }
        return streamState.get(streamId);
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
        if (request.full === undefined && request.padding === undefined) {
            return;
        }

        if (e.error) {
            // Stall permanently: HTTPLoader already exhausted its retries, so the
            // segment is genuinely unavailable and rescheduling would just fail
            // again. The defense runs correctly or not at all.
            //
            // Nulling the sender stops FragmentController, but not everything reads
            // that field. StreamProcessor._onFragmentLoadingCompleted does not, and
            // it gates _handleFragmentLoadingError on
            // `e.error && e.request.serviceLocation`.
            // So drop the service location too.
            e.sender = null;
            e.request.serviceLocation = null;

            // Neither is enough for text. The same handler restarts the schedule
            // timer whenever `currentMediaInfo.isText`, before it reads the error
            // or the sender, so a fragmented text stream would carry on to the
            // next cycle. The cycle cursor advanced when this request was built,
            // so carrying on skips the failed cycle rather than retrying it.
            //
            // Record the stall so DodgeScheduleControllerOverride can decline to
            // schedule anything further for this stream and media type. The flag
            // lives with the rest of the per-stream state, so a teardown, a reset,
            // or a new extended manifest clears it along with everything else.
            _getStreamState(strInfo.id).stalled.add(request.mediaType);
            logger.error(request.mediaType + ' download failed after all retries; stalling to preserve defense pattern. URL: ' + request.url);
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
        const sp = _getStreamProcessor(request.mediaType);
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

    function _applyAbrRules() {
        mediaPlayer.updateSettings({ streaming: { abr: { rules: _unsupportedAbrRules() } } });
    }

    /**
     * An application can turn a rule back on at any time: updateSettings, or
     * resetSettings (which raises no event) and a new source. The rules Dodge
     * does not support stay off.
     */
    function _keepUnsupportedAbrRulesOff() {
        // Settings raises the event for each rule as it sets it, before the next.
        if (isTurningAbrRulesOff) {
            return;
        }
        const rules = settings.get().streaming.abr.rules;
        const unsupported = _unsupportedAbrRules();
        const active = Object.keys(unsupported).filter(key => rules[key] && rules[key].active);
        if (active.length === 0) {
            return;
        }
        logger.warn('ABR rules ' + active.join(', ') + ' turned on, which Dodge does not support; turned off again');
        isTurningAbrRulesOff = true;
        try {
            settings.update({ streaming: { abr: { rules: unsupported } } });
        } finally {
            isTurningAbrRulesOff = false;
        }
    }

    instance = {
        registerExtensions,
        registerEvents,
        tryProcessExtendedManifest,
        rejectParsedManifest,
        getBufferController,
        rejectIfFilteredRepresentations,
        rejectManifestObject,
        refuseManifestReload,
        refuseUnpaddedRequest,
        rejectIfDynamic,
        rejectIfTitleShapesTraffic,
        rejectIfRangeDiscovery,
        rejectIfUnshapedTracks,
        rejectIfManifestMismatch,
        getStreamStats,
        isDodgeActive,
        isDodgeTrailing,
        shouldPadRequest,
        isStalled,
        getLastCompletedCycle,
        getResponseTimeInMs,
        clearResponseTime,
        getPlayheadClock,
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
