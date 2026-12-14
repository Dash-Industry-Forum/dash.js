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

import DashJSError from '../../streaming/vo/DashJSError.js';
import Constants from '../../streaming/constants/Constants.js';
import DashConstants from '../../dash/constants/DashConstants.js';
import DodgeConstants from '../constants/DodgeConstants.js';
import DodgeErrors from '../errors/DodgeErrors.js';
import { asArray, getMediaOrigins, isOnPageOrigin } from './MediaOrigins.js';

// The checks a parsed MPD goes through before a defended source plays, and the one the device's capability check
// leaves for later: what dash.js would fetch or schedule outside the plan, what the plan names that the MPD does not
// hold, and what makes the traffic follow the title. Each check refuses the source, or warns, by the strict mode in
// force; DodgeHandler names them for ManifestLoader, StreamController and MediaPlayer.

// Elements DASH allows an xlink:href on that dash.js resolves: XlinkController walks a period and, within one,
// these two; anything else in the document is never fetched, so flagging it would be a false positive.
const XLINK_CHILD_HOSTS = [DashConstants.ADAPTATION_SET, DashConstants.EVENT_STREAM];
const XLINK_HREF = 'xlink:href';

// MPD event schemes that make dash.js issue a request. EventController fires
// a GET to a URL carried in the event payload for the callback scheme, and
// refetches the manifest for the reload scheme, both only at value 1; any
// other value falls through to a plain event bus dispatch with no request.
const NETWORK_EVENT_SCHEMES = ['urn:mpeg:dash:event:callback:2015', 'urn:mpeg:dash:event:2012'];
const NETWORK_EVENT_VALUE = 1;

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

function _isFalse(value) {
    return value === false || value === 'false';
}

/**
 * Why a timeline's segments are not one duration, or null when they are: every
 * entry has one `@d`, but the last, when it is a single segment, may be shorter.
 */
function _unevenTimelineReason(timeline) {
    const entries = timeline ? asArray(timeline[DashConstants.S]) : [];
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
        .reduce((all, element) => all.concat(asArray(element[DashConstants.BASE_URL])), []);

    if (segmentElements.concat(baseUrls).some(e => _isFalse(e[DashConstants.AVAILABILITY_TIME_COMPLETE]))) {
        findings.push('segments declared incomplete (availabilityTimeComplete)');
    }
    if (segmentElements.some(e => Number(e[DashConstants.K]) > 1 ||
            asArray(e[DashConstants.SEGMENT_TIMELINE] && e[DashConstants.SEGMENT_TIMELINE][DashConstants.S])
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
 * Walk every AdaptationSet of a parsed manifest.
 *
 * @param {Object} manifest - Manifest as parsed by DashParser.
 * @param {function(Object, Object, number, number): void} fn - Receives the
 *        adaptation, its period, the period index, and the adaptation's index in the period.
 */
function _forEachAdaptation(manifest, fn) {
    const periods = (manifest && manifest[DashConstants.PERIOD]) || [];
    for (let p = 0; p < periods.length; p++) {
        const adaptations = periods[p][DashConstants.ADAPTATION_SET] || [];
        for (let a = 0; a < adaptations.length; a++) {
            fn(adaptations[a], periods[p], p, a);
        }
    }
}

function _describeAdaptation(adaptation, periodIndex) {
    const reps = adaptation[DashConstants.REPRESENTATION] || [];
    const ids = reps.map(r => r.id || '(no id)').join('/');
    return 'period ' + periodIndex + (ids ? ' representation ' + ids : '');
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
        for (let h = 0; h < XLINK_CHILD_HOSTS.length; h++) {
            const children = periods[p][XLINK_CHILD_HOSTS[h]] || [];
            for (let c = 0; c < children.length; c++) {
                if (children[c].hasOwnProperty(XLINK_HREF)) {
                    found.push('period ' + p + ' ' + XLINK_CHILD_HOSTS[h]);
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
    _forEachAdaptation(manifest, (adaptation, period, periodIndex, adaptationIndex) => {
        const hosts = [adaptation].concat(adaptation[DashConstants.REPRESENTATION] || []);
        const downloads = hosts.some(host => asArray(host[DashConstants.SUPPLEMENTAL_PROPERTY])
            .concat(asArray(host[DashConstants.ESSENTIAL_PROPERTY]))
            .some(prop => prop.schemeIdUri === Constants.FONT_DOWNLOAD_DVB_SCHEME));
        if (downloads) {
            found.push('period ' + periodIndex + ' adaptation ' + adaptationIndex);
        }
    });
    return found;
}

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
    return !!manifest && asArray(manifest[DashConstants.CONTENT_STEERING]).length > 0;
}

function _hasDvbReporting(manifest) {
    const metrics = (manifest && manifest[DashConstants.METRICS]) || [];
    return metrics.some(metric => (metric[DashConstants.REPORTING] || []).length > 0);
}

/**
 * @param {Object} deps
 * @param {Object} deps.settings - The player's Settings.
 * @param {Object} deps.logger - DodgeHandler's logger.
 * @param {function(): string} deps.getStrictMode - The strict mode in force.
 * @param {Object} deps.dashManifestModel
 * @param {Object} deps.defenseRegistry
 * @param {Object} deps.eventBus
 * @param {Object} deps.events
 * @param {function(string): void} deps.triggerStrictModeError - Reports a refusal and ends the manifest's loading.
 * @returns {Object}
 */
function createManifestGates({ settings, logger, getStrictMode, dashManifestModel, defenseRegistry, eventBus, events,
    triggerStrictModeError }) {
    // Per period, each representation's siblings in MPD order, as rejectIfManifestMismatch read them.
    let parsedSiblingsByPeriod = null;
    // The base URI the extended manifest names for its MPD, as it names it.
    let startBaseUri = null;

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
            triggerStrictModeError(url);
            return true;
        }

        logger.warn('Extended manifest contains ' + detail + ', verify that they do not undermine the defense');
        return false;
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
        forget();

        const error = new DashJSError(
            DodgeErrors.DODGE_DYNAMIC_MANIFEST_ERROR_CODE,
            DodgeErrors.DODGE_DYNAMIC_MANIFEST_ERROR_MESSAGE + (url || '')
        );
        eventBus.trigger(events.INTERNAL_MANIFEST_LOADED, {
            manifest: null,
            error: error
        });
        // Reported to the application as every other refusal is (triggerStrictModeError).
        eventBus.trigger(events.ERROR, { error: error });
        return true;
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
        asArray(manifest[DashConstants.SERVICE_DESCRIPTION]).forEach((description) => {
            descriptionFields.forEach((field) => {
                if (asArray(description[field]).length > 0) {
                    findings.push('a ServiceDescription ' + field);
                }
            });
        });
        // dash.js prefers the MPD's own element to a ServiceDescription's, and
        // streaming.applyServiceDescription does not reach it.
        if (streamingSettings.applyContentSteering && _hasContentSteering(manifest)) {
            findings.push('a ContentSteering element');
        }

        const periods = asArray(manifest[DashConstants.PERIOD]);
        for (let p = 0; p < periods.length; p++) {
            const adaptations = asArray(periods[p][DashConstants.ADAPTATION_SET]);
            for (let a = 0; a < adaptations.length; a++) {
                if (dashManifestModel.getIsTypeOf(adaptations[a], Constants.IMAGE)) {
                    continue;
                }
                const representations = asArray(adaptations[a][DashConstants.REPRESENTATION]);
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
        triggerStrictModeError(url);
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
        _forEachAdaptation(manifest, (adaptation) => {
            if (!_isSetUpBySegmentsController(adaptation)) {
                return;
            }
            const representations = adaptation[DashConstants.REPRESENTATION] || [];
            for (let r = 0; r < representations.length; r++) {
                const id = representations[r].id || '(no id)';
                const discovery = _rangeDiscovery(representations[r]);
                if (discovery.reason) {
                    probed.push(id + ': ' + discovery.reason);
                } else if (discovery.isByteRange) {
                    indexed.push(id);
                }
            }
        });

        if (probed.length > 0) {
            logger.error('Extended manifest contains representations whose byte ranges dash.js must discover by ' +
                'probing the media file - ' + probed.join(', ') + ' - producing a request sequence that follows ' +
                'the file layout and is outside cycle control, blocking playback');
            triggerStrictModeError(url);
            return true;
        }

        if (indexed.length === 0) {
            return false;
        }

        const detail = 'SegmentBase representations - ' + indexed.join(', ') + ' - whose segment index dash.js ' +
            'fetches at setup, outside cycle control, in a response whose size follows the number of segments';

        if (strictMode === DodgeConstants.STRICT_MODE.MANIFEST || strictMode === DodgeConstants.STRICT_MODE.MAX) {
            logger.error('Extended manifest contains ' + detail + ', rejected by strict mode ' + strictMode);
            triggerStrictModeError(url);
            return true;
        }

        logger.warn('Extended manifest contains ' + detail + ', address segments by template or list to remove it!');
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
        const networkEventStreams = _findNetworkEventStreams(manifest);
        if (networkEventStreams.length > 0) {
            findings.push('event streams with network side effects (' + networkEventStreams.join(', ') + ')');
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
            triggerStrictModeError(url);
            return true;
        }

        logger.warn('Extended manifest contains ' + detail +
            ', verify that their sizes do not create a distinguishing traffic pattern!');
        return false;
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
                const beyond = stream['data']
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
            const cycles = stream['init'].concat(stream['data']);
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
        triggerStrictModeError(url);
        return true;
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
            triggerStrictModeError(url);
            return true;
        }
        logger.warn('Extended manifest names ' + detail + ', serve the media from another origin, or send no ' +
            'referrer and no cookies with it!');
        return false;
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

        const periods = asArray(manifest && manifest[DashConstants.PERIOD]);
        const filteredByPeriod = periods.map((period) => {
            const siblingsById = {};
            asArray(period[DashConstants.ADAPTATION_SET]).forEach((adaptation) => {
                const ids = asArray(adaptation[DashConstants.REPRESENTATION]).map(r => r.id);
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
            stream['init'].concat(stream['data']).forEach((cycle) => {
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
     * A source handed to the player as a parsed manifest object, not a URL,
     * reaches neither tryProcessExtendedManifest nor the gates that run on the
     * parsed manifest, so to Dodge it is a plain MPD. Under 'manifest' and
     * 'max', which play nothing but extended manifests, it is refused.
     *
     * @returns {boolean} True when refused and the source must not be loaded.
     */
    function rejectManifestObject() {
        const strictMode = getStrictMode();
        if (strictMode !== DodgeConstants.STRICT_MODE.MANIFEST && strictMode !== DodgeConstants.STRICT_MODE.MAX) {
            return false;
        }
        triggerStrictModeError('(a manifest object)');
        return true;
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
            (dashManifestModel.getIsTypeOf(adaptation, Constants.TEXT) &&
                dashManifestModel.getIsFragmented(adaptation));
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
     * Record the base URI an accepted extended manifest names for its MPD.
     * @param {string} baseUri
     */
    function setStartBaseUri(baseUri) {
        startBaseUri = baseUri;
    }

    // What the gates read of a source goes with it.
    function forget() {
        parsedSiblingsByPeriod = null;
        startBaseUri = null;
    }

    return {
        rejectParsedManifest,
        rejectIfSideChannels,
        rejectIfDynamic,
        rejectIfTitleShapesTraffic,
        rejectIfRangeDiscovery,
        rejectIfUnshapedTracks,
        rejectIfManifestMismatch,
        rejectIfSameOriginMedia,
        rejectIfFilteredRepresentations,
        rejectManifestObject,
        setStartBaseUri,
        forget
    };
}

export { createManifestGates };
