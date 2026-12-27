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

/**
 * BeaconTracker - application-side handling of SVTA 2053-1 ad creative signaling (version 2) tracking events.
 *
 * Listens to the SVTA EventStream events dispatched by dash.js, parses the carriage envelope and requests the
 * tracking URLs in sync with playback. Remote fields ($remote, clause 5.2.2.2) are resolved when the containing
 * container becomes active; the response payload replaces the field, it is not merged. SVTA 2053-1 defines no base
 * URI for $remote, so an absolute URI is the normal case. For test purposes a URI relative to the MPD works as
 * well: it is resolved against the manifest URL.
 *
 * Basis: SVTA2053-1 Rev 1.0 (May 19, 2025), clauses 4.3.2, 4.4, 5.2 and 6.1.
 *
 * Usage:
 *   const tracker = createBeaconTracker({ player, dashjs, onBeacon, onSlotStart, onSlotEnd, onLog });
 *   tracker.attach();
 */

/** Normative scheme URI (SVTA2053-1 clause 5). */
export const SVTA_SCHEME_ID_URI = 'urn:svta:advertising-wg:ad-creative-signaling';

/** Scheme URI used in the DASH examples of SVTA2053-1 clause 6.1 (Code 7 and 8). Accepted with a warning. */
export const SVTA_EXAMPLE_SCHEME_ID_URI = 'urn:svta:advertising-wg:ad-id-signaling';

const ENVELOPE_TYPES = ['trackingEvent', 'verification', 'slot', 'pod'];

// Remote fields (SVTA2053-1 Table 16): which $remote key may appear on which container and which envelope type the
// referenced resource has to carry.
const REMOTE_TYPES = {
    slots: { type: 'slot', containers: ['pod'] },
    tracking: { type: 'trackingEvent', containers: ['pod', 'slot'] },
    verifications: { type: 'verification', containers: ['slot'] }
};
// Resolution is deferred until the container is about to become active (clause 5.2.2.2.2).
const REMOTE_LEAD_TIME = 2; // seconds before the container start

// Table 15 of SVTA2053-1 lists exactly one feature flag. An interpreter that supports it declares it here.
const SUPPORTED_FEATURES = ['remoteFields'];

// Tracking event types (SVTA2053-1 Table 3) and how this tracker triggers them when no offset is given.
// Fractions are relative to the duration of the containing Slot or Pod.
const TIME_TRIGGERS = {
    start: 0,
    impression: 0,
    podStart: 0,
    firstQuartile: 0.25,
    midpoint: 0.5,
    thirdQuartile: 0.75,
    complete: 1,
    podEnd: 1
};
const ACTION_TYPES = ['pause', 'resume', 'mute', 'unmute', 'error'];
const UNSUPPORTED_TYPES = ['clickTracking', 'skip', 'playerExpand', 'playerCollapse', 'loaded'];

const TIME_EPSILON = 0.1; // seconds of tolerance when comparing media times
const LATE_THRESHOLD = 1; // a beacon fired more than this many seconds after its scheduled time is "late"
const JOIN_TOLERANCE = 1; // onStart within this many seconds of the event start counts as playing from the start

/**
 * @param {object} config
 * @param {object} config.player - dash.js MediaPlayer instance
 * @param {object} config.dashjs - the dashjs namespace (for event constants)
 * @param {number} [config.requestTimeout=5000] - timeout in ms for beacon requests
 * @param {function} [config.onBeacon] - called with a beacon record; record.result resolves to the request outcome
 * @param {function} [config.onSlotStart] - called with slot metadata when a slot becomes active
 * @param {function} [config.onSlotEnd] - called with slot metadata when a slot ends
 * @param {function} [config.onLog] - called with (level, message)
 */
export function createBeaconTracker(config) {
    const player = config.player;
    const events = config.dashjs.MediaPlayer.events;
    const requestTimeout = config.requestTimeout || 5000;
    const onBeacon = config.onBeacon || function () {};
    const onSlotStart = config.onSlotStart || function () {};
    const onSlotEnd = config.onSlotEnd || function () {};
    const onLog = config.onLog || function (level, msg) {
        console[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log']('[BeaconTracker] ' + msg);
    };

    let entries = {};
    let lastTime = 0;
    let paused = false;
    let muted = false;
    // Incremented on every reset() so that responses for a previous source are dropped
    let generation = 0;

    // ---------------------------------------------------------------------------------------------------------------
    // Public API
    // ---------------------------------------------------------------------------------------------------------------

    // dash.js calls listeners without try/catch, so an exception here would also stop the player's own handlers
    // for the same dispatch. Every listener is therefore guarded.
    const listeners = [];
    [SVTA_SCHEME_ID_URI, SVTA_EXAMPLE_SCHEME_ID_URI].forEach(function (scheme) {
        listeners.push([scheme, _guard(_onEventReceived), { mode: events.EVENT_MODE_ON_RECEIVE }]);
        listeners.push([scheme, _guard(_onEventStarted), { mode: events.EVENT_MODE_ON_START }]);
    });
    listeners.push([events.PLAYBACK_TIME_UPDATED, _guard(_onTimeUpdated)]);
    listeners.push([events.PLAYBACK_SEEKING, _guard(_onSeeking)]);
    listeners.push([events.PLAYBACK_PAUSED, _guard(_onPaused)]);
    listeners.push([events.PLAYBACK_PLAYING, _guard(_onPlaying)]);
    listeners.push([events.PLAYBACK_ENDED, _guard(_onEnded)]);
    listeners.push([events.PLAYBACK_VOLUME_CHANGED, _guard(_onVolumeChanged)]);
    listeners.push([events.ERROR, _guard(_onError)]);

    function attach() {
        listeners.forEach(function (l) {
            player.on(l[0], l[1], null, l[2]);
        });
    }

    function detach() {
        listeners.forEach(function (l) {
            player.off(l[0], l[1]);
        });
        reset();
    }

    function _guard(handler) {
        return function (e) {
            try {
                handler(e);
            } catch (err) {
                onLog('error', `Unexpected error in ${handler.name}: ${err.message}`);
            }
        };
    }

    function reset() {
        generation++;
        entries = {};
        lastTime = 0;
        paused = false;
        muted = false;
    }

    function getEntries() {
        return Object.keys(entries).map(function (key) {
            return entries[key];
        });
    }

    // ---------------------------------------------------------------------------------------------------------------
    // dash.js event handlers
    // ---------------------------------------------------------------------------------------------------------------

    function _onEventReceived(e) {
        _getOrCreateEntry(e.event);
    }

    function _onEventStarted(e) {
        const entry = _getOrCreateEntry(e.event);
        if (!entry || entry.state !== 'pending') {
            return;
        }
        const now = _currentTime();
        entry.state = 'active';
        // Joining within the tolerance counts as playing from the start; otherwise only what is played from now on
        // is tracked (a seek into the middle of an ad does not fire the skipped beacons).
        entry.playedFrom = now - entry.start <= JOIN_TOLERANCE ? entry.start : now;
        onLog('info', `Event ${entry.label} started at ${now.toFixed(3)}s`);
        _process(now);
    }

    function _onTimeUpdated(e) {
        const now = typeof e.time === 'number' ? e.time : _currentTime();
        _process(now);
        lastTime = now;
    }

    function _onSeeking(e) {
        const target = typeof e.seekTime === 'number' ? e.seekTime : _currentTime();
        getEntries().forEach(function (entry) {
            if (entry.state !== 'active') {
                return;
            }
            entry.playedFrom = target;
            entry.containers.forEach(function (container) {
                container.schedule.forEach(function (item) {
                    if (!item.fired && !item.skipped && item.time !== null && item.time < target - TIME_EPSILON) {
                        item.skipped = true;
                        onLog('info', `Skipped ${item.type} beacon of ${container.label} (seek to ${target.toFixed(3)}s)`);
                    }
                });
                if (container.started && !container.ended && (target < container.start || target >= container.end)) {
                    _endContainer(container, 'seek');
                }
            });
        });
        lastTime = target;
    }

    function _onPaused(e) {
        // The browser fires pause before ended when playback reaches the end; that is not a user pause.
        if (e && e.ended) {
            return;
        }
        paused = true;
        _fireAction('pause');
    }

    function _onPlaying() {
        if (paused) {
            paused = false;
            _fireAction('resume');
        }
    }

    function _onEnded() {
        _process(_currentTime() + TIME_EPSILON);
    }

    function _onVolumeChanged() {
        const isMuted = player.isMuted();
        if (isMuted !== muted) {
            muted = isMuted;
            _fireAction(isMuted ? 'mute' : 'unmute');
        }
    }

    function _onError() {
        _fireAction('error');
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Parsing (SVTA2053-1 clause 5 and 6.1)
    // ---------------------------------------------------------------------------------------------------------------

    function _getOrCreateEntry(event) {
        const key = _eventKey(event);
        if (entries[key]) {
            return entries[key];
        }
        const entry = _parseEvent(event, key);
        if (entry) {
            entries[key] = entry;
            onLog('info', `Registered ${entry.label}: ${entry.containers.length} container(s), ` +
                `start ${entry.start.toFixed(3)}s, duration ${entry.duration.toFixed(3)}s`);
        } else {
            // Remember invalid events so they are reported only once
            entries[key] = { key, state: 'invalid', containers: [] };
        }
        return entries[key].state === 'invalid' ? null : entries[key];
    }

    function _eventKey(event) {
        const stream = event.eventStream || {};
        const periodId = stream.period ? stream.period.id : '';
        const id = event.id !== null && event.id !== undefined && !isNaN(event.id) ? event.id : 't' + event.presentationTime;
        return `${stream.schemeIdUri}|${periodId}|${id}`;
    }

    function _parseEvent(event, key) {
        const stream = event.eventStream || {};
        const periodId = stream.period ? stream.period.id : undefined;
        const label = `event ${event.id} (period ${periodId})`;

        if (stream.schemeIdUri === SVTA_EXAMPLE_SCHEME_ID_URI) {
            onLog('warn', `${label} uses the example scheme URI ${SVTA_EXAMPLE_SCHEME_ID_URI}; ` +
                `the normative URI is ${SVTA_SCHEME_ID_URI}`);
        }

        const envelope = _parseEnvelope(event.messageData, label);
        if (!envelope) {
            return null;
        }
        // Table 15: a flag set to true for a feature the interpreter does not support means the payload is ignored.
        // features.remoteFields is supported, so it only has to be remembered for the validation of $remote.
        if (!_checkFeatureFlags(envelope, label)) {
            return null;
        }
        const remoteFields = _isObject(envelope.features) && envelope.features.remoteFields === true;

        const start = event.calculatedPresentationTime;
        const duration = isNaN(event.duration) ? 0 : event.duration;
        const entry = {
            key,
            label,
            eventId: event.id,
            periodId,
            schemeIdUri: stream.schemeIdUri,
            start,
            duration,
            end: start + duration,
            version: envelope.version,
            envelopeType: null,
            remoteFields,
            state: 'pending',
            playedFrom: start,
            containers: []
        };

        if (envelope.version === 1) {
            // Version 1 carries identifiers only (clause 5.1), there is nothing to track.
            entry.envelopeType = 'v1';
            entry.containers.push(_createContainer(entry, 'slot', {
                type: 'linear',
                start: 0,
                duration,
                identifiers: envelope.identifiers || []
            }, start, duration, 0, 1));
            return entry;
        }

        if (envelope.version !== 2) {
            onLog('error', `${label}: unsupported payload version ${envelope.version}`);
            return null;
        }
        if (ENVELOPE_TYPES.indexOf(envelope.type) === -1 || !Array.isArray(envelope.payload) ||
            envelope.payload.length === 0) {
            onLog('error', `${label}: invalid carriage envelope (type ${envelope.type})`);
            return null;
        }
        entry.envelopeType = envelope.type;

        if (envelope.type === 'slot') {
            _objects(envelope.payload, `${label}: payload`).forEach(function (slot, i, slots) {
                const slotStart = start + _num(slot.start, 0);
                entry.containers.push(_createContainer(entry, 'slot', slot, slotStart, _num(slot.duration, duration), i,
                    slots.length));
            });
        } else if (envelope.type === 'pod') {
            if (envelope.payload.length > 1) {
                onLog('warn', `${label}: ${envelope.payload.length} pods in one event, only the first is used`);
            }
            const pod = envelope.payload[0];
            if (!_isObject(pod)) {
                onLog('error', `${label}: pod is not an object`);
                return null;
            }
            // In DASH carriage the Event@presentationTime anchors the creative asset (Table 18); Pod.start is ignored.
            const podDuration = _num(pod.duration, duration);
            entry.containers.push(_createContainer(entry, 'pod', pod, start, podDuration, 0, 1));
            const slots = _objects(pod.slots, `${label}: pod slots`);
            slots.forEach(function (slot, i) {
                entry.containers.push(_createContainer(entry, 'slot', slot, start + _num(slot.start, 0),
                    _num(slot.duration, 0), i, slots.length));
            });
        } else if (envelope.type === 'trackingEvent') {
            // Tracking events directly in the envelope are relative to the event start.
            entry.containers.push(_createContainer(entry, 'event', { tracking: envelope.payload }, start, duration, 0, 1));
        } else {
            onLog('info', `${label}: verification envelopes are not handled`);
        }
        return entry;
    }

    function _createContainer(entry, kind, data, start, duration, index, count) {
        const container = {
            kind,
            label: `${kind} ${index + 1}/${count} of ${entry.label}`,
            entry,
            data,
            index,
            count,
            start,
            duration,
            end: start + duration,
            started: false,
            ended: false,
            // $remote key/uri pairs still to be fetched (clause 5.2.2.2.2)
            remote: {},
            remoteRequested: false,
            schedule: []
        };
        const remote = _remoteFields(data, kind, container.label);
        if (remote) {
            if (entry.remoteFields !== false) {
                container.remote = remote;
            } else {
                onLog('warn', `${container.label}: $remote given without features.remoteFields = true, ignored`);
            }
        }
        _buildSchedule(container, Array.isArray(data.tracking) ? data.tracking : []);
        return container;
    }

    /**
     * Table 16: only the declared keys may be resolved remotely, and only on the declared container types.
     * Returns null if there is nothing to resolve.
     */
    function _remoteFields(data, kind, label) {
        const source = data.$remote;
        if (!_isObject(source)) {
            return null;
        }
        const result = {};
        Object.keys(source).forEach(function (key) {
            const spec = REMOTE_TYPES[key];
            if (!spec) {
                onLog('warn', `${label}: $remote.${key} is not a defined remote field, ignored`);
                return;
            }
            if (spec.containers.indexOf(kind) === -1) {
                onLog('warn', `${label}: $remote.${key} is not allowed on a ${kind}, ignored`);
                return;
            }
            if (typeof source[key] !== 'string' || !source[key]) {
                onLog('error', `${label}: $remote.${key} is not a URI, ignored`);
                return;
            }
            result[key] = _resolveUri(source[key]);
        });
        return Object.keys(result).length ? result : null;
    }

    /**
     * A relative $remote URI is resolved against the manifest URL. SVTA 2053-1 does not define a base URI, so
     * absolute URIs are the safe choice for real deployments; the sample uses a relative one to stay portable.
     */
    function _resolveUri(uri) {
        let manifestUrl;
        try {
            manifestUrl = player.getSource();
        } catch (e) {
            manifestUrl = null;
        }
        if (typeof manifestUrl !== 'string' || !manifestUrl) {
            return uri;
        }
        let base;
        try {
            // getSource() returns the URL as passed to initialize(), so it may be relative to the page itself
            base = new URL(manifestUrl, document.baseURI).href;
        } catch (e) {
            onLog('warn', `Manifest URL ${manifestUrl} is not resolvable, $remote URI ${uri} used as given`);
            return uri;
        }
        try {
            return new URL(uri, base).href;
        } catch (e) {
            onLog('warn', `$remote URI ${uri} cannot be resolved against ${base}, used as given`);
            return uri;
        }
    }

    /**
     * Resolves the $remote fields of a container (clause 5.2.2.2.2). Each response replaces the value of the key,
     * it is not merged. A failed key/uri pair is discarded so that an inline value stays in place.
     */
    function _resolveRemote(container) {
        const remote = container.remote;
        if (!remote || Object.keys(remote).length === 0) {
            return;
        }
        const gen = generation;
        onLog('info', `${container.label}: resolving $remote ${Object.keys(remote).join(', ')}`);
        Object.keys(remote).forEach(function (key) {
            const uri = remote[key];
            const expectedType = REMOTE_TYPES[key].type;
            _fetchCarriageEnvelope(uri, expectedType, `${container.label}: $remote.${key}`)
                .then(function (payload) {
                    if (gen !== generation || container.ended) {
                        onLog('info', `${container.label}: $remote.${key} arrived after the slot ended, discarded`);
                        return;
                    }
                    delete container.remote[key];
                    if (key === 'tracking') {
                        _applyTracking(container, payload, uri);
                    } else {
                        // slots and verifications are only carried, the sample does not interpret them
                        container.data[key] = payload;
                        onLog('info', `${container.label}: ${key} resolved (${payload.length} entries)`);
                    }
                    _process(_currentTime());
                })
                .catch(function (e) {
                    if (gen !== generation) {
                        return;
                    }
                    delete container.remote[key];
                    onLog('error', `${container.label}: $remote.${key} could not be resolved (${e.message}), ` +
                        'key discarded');
                });
        });
    }

    function _fetchCarriageEnvelope(uri, expectedType, what) {
        return _fetchWithTimeout(uri, { mode: 'cors', credentials: 'omit', cache: 'no-store' })
            .then(function (response) {
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }
                return response.json();
            })
            .then(function (envelope) {
                const label = what;
                if (!_isObject(envelope)) {
                    throw new Error('response is not a JSON object');
                }
                if (envelope.version !== 2) {
                    throw new Error(`unsupported payload version ${envelope.version}`);
                }
                if (envelope.type !== expectedType) {
                    throw new Error(`expected a ${expectedType} envelope, got ${envelope.type}`);
                }
                if (!Array.isArray(envelope.payload) || envelope.payload.length === 0) {
                    throw new Error('payload is empty');
                }
                if (!_checkFeatureFlags(envelope, label)) {
                    throw new Error('unsupported feature requested');
                }
                return envelope.payload;
            });
    }

    /**
     * Replaces the inline tracking events of a container with the remotely resolved ones. Beacons whose time has
     * already passed are not moved: the next _process() call fires those played since entry.playedFrom (reported as
     * late) and skips those before it, e.g. after a seek into the middle of the slot.
     */
    function _applyTracking(container, payload, uri) {
        if (Array.isArray(container.data.tracking)) {
            onLog('info', `${container.label}: inline tracking events replaced by $remote.tracking`);
        }
        const previous = container.schedule;
        container.data.tracking = payload;
        _buildSchedule(container, payload);
        _carryOverFiredUrls(container, previous);
        onLog('info', `${container.label}: tracking resolved from ${uri} (${container.schedule.length} events)`);
    }

    /**
     * A time-based beacon of the inline schedule may have fired before the remote payload arrived. Its URLs are not
     * requested a second time for the same type and time; URLs only the remote payload carries are still requested.
     */
    function _carryOverFiredUrls(container, previous) {
        container.schedule.forEach(function (item) {
            if (item.trigger !== 'time') {
                return;
            }
            const sentUrls = [];
            previous.forEach(function (old) {
                if (old.fired && old.trigger === 'time' && old.type === item.type &&
                    Math.abs(old.time - item.time) <= TIME_EPSILON) {
                    Array.prototype.push.apply(sentUrls, old.urls);
                }
            });
            if (sentUrls.length === 0) {
                return;
            }
            item.urls = item.urls.filter(function (url) {
                return sentUrls.indexOf(url) === -1;
            });
            if (item.urls.length === 0) {
                item.fired = true;
            }
            onLog('info', `${container.label}: ${item.type} already sent from the inline tracking events, ` +
                `${item.urls.length ? 'only new URLs are requested' : 'not sent again'}`);
        });
    }

    function _buildSchedule(container, tracking) {
        container.schedule = [];
        _objects(tracking, `${container.label}: tracking`).forEach(function (trackingEvent) {
            const type = trackingEvent.type;
            const urls = (Array.isArray(trackingEvent.urls) ? trackingEvent.urls : []).filter(function (url) {
                if (typeof url !== 'string') {
                    onLog('warn', `${container.label}: ${type} tracking URL ${JSON.stringify(url)} is not a string, ignored`);
                    return false;
                }
                return true;
            });
            // Table 8 names the field "offset", Table 11 "start"; both are accepted, "offset" wins.
            const offset = _num(trackingEvent.offset, _num(trackingEvent.start, null));
            const item = { type, urls, time: null, trigger: null, fired: false, skipped: false };

            if (offset !== null) {
                item.time = container.start + offset;
                item.trigger = 'time';
            } else if (TIME_TRIGGERS.hasOwnProperty(type)) {
                item.time = container.start + TIME_TRIGGERS[type] * container.duration;
                item.trigger = 'time';
            } else if (ACTION_TYPES.indexOf(type) !== -1) {
                item.trigger = 'action';
            } else if (type === 'progress') {
                onLog('warn', `${container.label}: progress tracking event without offset, ignored`);
                return;
            } else if (UNSUPPORTED_TYPES.some(function (t) {
                return t.toLowerCase() === String(type).toLowerCase();
            })) {
                onLog('info', `${container.label}: ${type} tracking events are not supported yet, ignored`);
                return;
            } else {
                onLog('warn', `${container.label}: unknown tracking event type ${type}, ignored`);
                return;
            }
            container.schedule.push(item);
        });
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Scheduling and dispatch
    // ---------------------------------------------------------------------------------------------------------------

    function _process(now) {
        // Resolution starts before the container is active, i.e. also for events that are still pending. A container
        // the playback position is already past is not resolved; a later seek back into it resolves it then.
        getEntries().forEach(function (entry) {
            if (entry.state !== 'active' && entry.state !== 'pending') {
                return;
            }
            entry.containers.forEach(function (container) {
                if (!container.remoteRequested && !container.ended && now < container.end &&
                    container.start - now <= REMOTE_LEAD_TIME) {
                    container.remoteRequested = true;
                    _resolveRemote(container);
                }
            });
        });
        getEntries().forEach(function (entry) {
            if (entry.state !== 'active') {
                return;
            }
            entry.containers.forEach(function (container) {
                if (container.ended) {
                    return;
                }
                if (!container.started && now >= container.start - TIME_EPSILON && now < container.end) {
                    container.started = true;
                    onSlotStart(_metadata(container));
                }
                container.schedule.forEach(function (item) {
                    if (item.trigger !== 'time' || item.fired || item.skipped) {
                        return;
                    }
                    if (item.time < entry.playedFrom - TIME_EPSILON) {
                        item.skipped = true;
                        return;
                    }
                    if (now >= item.time - TIME_EPSILON) {
                        _fire(container, item, now);
                    }
                });
                if (container.started && now >= container.end - TIME_EPSILON) {
                    _endContainer(container, 'complete');
                }
            });
            if (now >= entry.end - TIME_EPSILON && entry.containers.every(function (c) {
                return c.ended || !c.started;
            })) {
                entry.state = 'ended';
                onLog('info', `Event ${entry.label} ended`);
            }
        });
    }

    function _endContainer(container, reason) {
        container.ended = true;
        const meta = _metadata(container);
        meta.reason = reason;
        onSlotEnd(meta);
    }

    function _fireAction(type) {
        const now = _currentTime();
        getEntries().forEach(function (entry) {
            if (entry.state !== 'active') {
                return;
            }
            entry.containers.forEach(function (container) {
                if (!container.started || container.ended) {
                    return;
                }
                container.schedule.forEach(function (item) {
                    // Unlike the time-based events, user actions are reported each time they occur
                    if (item.trigger === 'action' && item.type === type) {
                        _fire(container, item, now);
                    }
                });
            });
        });
    }

    function _fire(container, item, now) {
        item.fired = true;
        const scheduledTime = item.time;
        const late = scheduledTime !== null && now - scheduledTime > LATE_THRESHOLD;
        item.urls.forEach(function (rawUrl) {
            const url = _replaceMacros(rawUrl, container, now);
            const record = {
                type: item.type,
                url,
                rawUrl,
                eventId: container.entry.eventId,
                periodId: container.entry.periodId,
                container: container.kind,
                containerIndex: container.index,
                scheduledTime,
                firedAt: now,
                late,
                result: _sendBeacon(url)
            };
            onLog(late ? 'warn' : 'info', `Beacon ${item.type}${late ? ' (late)' : ''} for ${container.label}: ${url}`);
            onBeacon(record);
        });
    }

    /**
     * ISO/IEC 23009-1 clause 5.10.4.5 and VAST: a GET request whose response is ignored. Failures are only logged
     * and never interrupt playback.
     */
    function _sendBeacon(url) {
        return _fetchWithTimeout(url, {
            method: 'GET',
            mode: 'no-cors',
            keepalive: true,
            credentials: 'omit',
            cache: 'no-store'
        })
            .then(function () {
                return 'sent';
            })
            .catch(function (e) {
                onLog('error', `Beacon request failed: ${url} (${e.message})`);
                return 'error: ' + e.message;
            });
    }

    function _fetchWithTimeout(url, options) {
        const opts = Object.assign({}, options);
        if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
            opts.signal = AbortSignal.timeout(requestTimeout);
        }
        return fetch(url, opts);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // VAST macros (SVTA2053-1 clause 5.2.3); limited subset, unknown macros stay untouched
    // ---------------------------------------------------------------------------------------------------------------

    function _replaceMacros(url, container, now) {
        const values = {
            TIMESTAMP: new Date().toISOString(),
            CACHEBUSTING: String(Math.floor(10000000 + Math.random() * 90000000)),
            ADPLAYHEAD: _formatPlayhead(Math.max(0, now - container.start)),
            MEDIAPLAYHEAD: _formatPlayhead(Math.max(0, now))
        };
        return url.replace(/\[([A-Z_]+)\]/g, function (match, name) {
            return values.hasOwnProperty(name) ? encodeURIComponent(values[name]) : match;
        });
    }

    function _formatPlayhead(seconds) {
        const ms = Math.round(seconds * 1000);
        const h = Math.floor(ms / 3600000);
        const m = Math.floor((ms % 3600000) / 60000);
        const s = Math.floor((ms % 60000) / 1000);
        const pad = function (n, l) {
            return String(n).padStart(l, '0');
        };
        return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}.${pad(ms % 1000, 3)}`;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------------------------------

    function _metadata(container) {
        const data = container.data || {};
        return {
            kind: container.kind,
            eventId: container.entry.eventId,
            periodId: container.entry.periodId,
            envelopeVersion: container.entry.version,
            envelopeType: container.entry.envelopeType,
            index: container.index,
            count: container.count,
            start: container.start,
            duration: container.duration,
            type: data.type,
            identifiers: data.identifiers || [],
            skipOffset: data.skipOffset,
            clickThrough: data.clickThrough
        };
    }

    function _currentTime() {
        try {
            return player.time();
        } catch (e) {
            return lastTime;
        }
    }

    function _isObject(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    /** Parses the JSON carried in the Event node text. Returns null if it is not a JSON object. */
    function _parseEnvelope(messageData, label) {
        let envelope;
        try {
            let data = messageData;
            if (data instanceof Uint8Array) {
                data = new TextDecoder().decode(data);
            }
            envelope = JSON.parse(String(data).trim());
        } catch (e) {
            onLog('error', `${label}: payload is not valid JSON (${e.message})`);
            return null;
        }
        if (!_isObject(envelope)) {
            onLog('error', `${label}: payload is not a JSON object`);
            return null;
        }
        return envelope;
    }

    /**
     * Table 15: the flags in features declare which interpretation features the payload needs. An unknown flag set
     * to true means the payload cannot be interpreted and has to be ignored.
     */
    function _checkFeatureFlags(envelope, label) {
        if (envelope.features === undefined || envelope.features === null) {
            return true;
        }
        if (!_isObject(envelope.features)) {
            onLog('error', `${label}: features is not an object, payload ignored`);
            return false;
        }
        const unsupported = Object.keys(envelope.features).filter(function (flag) {
            return envelope.features[flag] === true && SUPPORTED_FEATURES.indexOf(flag) === -1;
        });
        if (unsupported.length) {
            onLog('error', `${label}: unsupported feature(s) ${unsupported.join(', ')}, payload ignored`);
            return false;
        }
        return true;
    }

    // Returns the object entries of an array; other entries are reported and dropped
    function _objects(list, what) {
        if (!Array.isArray(list)) {
            return [];
        }
        return list.filter(function (item, i) {
            if (!_isObject(item)) {
                onLog('warn', `${what}[${i}] is not an object, ignored`);
                return false;
            }
            return true;
        });
    }

    function _num(value, fallback) {
        return typeof value === 'number' && isFinite(value) ? value : fallback;
    }

    return {
        attach,
        detach,
        reset,
        getEntries
    };
}
