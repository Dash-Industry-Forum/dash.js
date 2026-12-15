import { initializeDashJsAdapterWithoutAttachSource } from './common.js';

/**
 * Sessions and comparisons for the defense-timing test (test/functional/test/dodge/defense-timing.js).
 *
 * A session plays one member of a set from the local origin (test/functional/lib/dodge-timing/origin.cjs)
 * and records, with performance.now(), when every request was opened, sent, and answered, what the player
 * did (playback events, the buffer level it reported, representation changes), and how many frames the
 * video element had shown. Two sessions of one set are then compared request by request.
 *
 * Comparisons are per media type. Video and audio requests that leave within a millisecond of each other
 * reach the wire in either order from one session to the next, so an order across media types is noise,
 * while within a media type every request has a fixed place in the defended stream.
 */

const PREFIX = '/dodge-timing/';

// How long after the presentation's end a session may run before it is cut off.
const END_GRACE_MS = 30000;

// Plateaus of the buffered end shorter than this are reports caught in the middle of an append.
const MIN_PLATEAU_MS = 20;

// Two sessions' plateaus are the same level reached when their values are within RELEASE_STEP_S and they
// start within this long of each other.
const SAME_PLATEAU_MS = 1000;

// A rise of the buffered end, from one level report to the next, that only a release explains.
const RELEASE_STEP_S = 0.25;

// A level report superseded by the next one within this long was never read by the scheduler.
const SUPERSEDED_MS = 2;

// A wait for media longer than this is a stall, not the playhead crossing a hole.
const STALL_MS = 500;

// The media types whose segment can end just past a seek's target, each a short wait as the element plays again.
const MEDIA_TYPES_RESUMED = 2;

// A defended source's duration stands this far past the end of its media until the end of the plan (END-14), and a
// member whose content has ended stands up to END_S short of the end of its media while its trailing padding goes out.
const DURATION_PAST_MEDIA_S = 0.25;
const END_S = 0.25;

// A seek or a pause of the viewer's goes in a quiet stretch: no media request open, and none sent for this long,
// longer than the wait between two requests of a burst.
const QUIET_MS = 150;

// The content's media segments, by file extension (test/functional/lib/dodge-timing/fixtures.cjs).
const MEDIA_TYPE_BY_EXTENSION = { m4v: 'video', m4a: 'audio' };

// Whether the session is in a quiet stretch (QUIET_MS), where every member's bursts put it at the same moment.
function _isQuiet(record) {
    const media = record.requests.filter((r) => _mediaType(r.path));
    return media.every((r) => r.loadendMs !== undefined && performance.now() - r.sendMs >= QUIET_MS);
}

function _sessionId(memberName) {
    return memberName + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 8);
}

/**
 * Wrap XMLHttpRequest so every request's open, send, and loadend are timed. Restored by the function returned.
 */
function _recordRequests(record) {
    const proto = XMLHttpRequest.prototype;
    const original = { open: proto.open, setRequestHeader: proto.setRequestHeader, send: proto.send };

    proto.open = function (method, url, ...rest) {
        this.dodgeTimingRecord = { url: String(url), openMs: performance.now(), range: null };
        return original.open.call(this, method, url, ...rest);
    };
    proto.setRequestHeader = function (key, value) {
        if (this.dodgeTimingRecord && String(key).toLowerCase() === 'range') {
            this.dodgeTimingRecord.range = String(value);
        }
        return original.setRequestHeader.call(this, key, value);
    };
    proto.send = function (...args) {
        const request = this.dodgeTimingRecord;
        if (request && request.url.indexOf(PREFIX) !== -1) {
            request.sendMs = performance.now();
            request.path = request.url.split('?')[0];
            record.requests.push(request);
            // When the response was complete, taken before dash.js handles it: its handlers run on load
            // and loadend, which come after this, and how long they take depends on what the response was
            // (a real piece is assembled and released, a decoy dropped), so the time taken on loadend
            // would move with the member.
            this.addEventListener('readystatechange', () => {
                if (this.readyState === XMLHttpRequest.DONE && request.doneMs === undefined) {
                    request.doneMs = performance.now();
                }
            });
            this.addEventListener('loadend', () => {
                request.loadendMs = performance.now();
                request.status = this.status;
                const body = this.response;
                // A request a seek aborts brings no body: Chrome gives its response as null and Firefox as an
                // empty buffer. Both are no bytes, so the members' sizes compare alike in either browser.
                if (body === null || body === undefined) {
                    request.bytes = 0;
                } else {
                    request.bytes = typeof body.byteLength === 'number' ? body.byteLength
                        : (typeof body === 'string' ? body.length : NaN);
                }
                // The plan the session played, to find its buffer directives afterwards.
                if (request.path.endsWith('manifest.json') && typeof body === 'string') {
                    try {
                        record.manifest = JSON.parse(body);
                    } catch (e) {
                        record.manifest = null;
                    }
                }
            });
        }
        return original.send.apply(this, args);
    };
    return () => {
        proto.open = original.open;
        proto.setRequestHeader = original.setRequestHeader;
        proto.send = original.send;
    };
}

/**
 * The rest of a progressive member's plan, by stream, in batches of `batchDirectives` buffer directives
 * after its seed's `seedDirectives`. Each batch is split where the member's content ends: a cycle group,
 * the cycles up to and including a buffer directive, whose cycles are all padding is trailing padding,
 * which goes to finalizeDodgeStream with every group after it, as a page does once the member's
 * content is done.
 */
function _batches(plan, seedDirectives, batchDirectives) {
    const byLabel = {};
    plan.streams.forEach((stream) => {
        const groups = [];
        let current = [];
        stream.data.forEach((cycle) => {
            current.push(cycle);
            if (cycle.buffer) {
                groups.push(current);
                current = [];
            }
        });
        const rest = groups.slice(seedDirectives);
        const firstTrailing = rest.findIndex((group) => group.every((cycle) => cycle.padding));
        const contentGroups = firstTrailing < 0 ? rest : rest.slice(0, firstTrailing);
        const trailing = firstTrailing < 0 ? [] : [].concat(...rest.slice(firstTrailing));
        const batches = [];
        for (let k = 0; k * batchDirectives < rest.length; k++) {
            const content = [].concat(...contentGroups.slice(k * batchDirectives, (k + 1) * batchDirectives));
            // The batch in which the content ends, or the plan does, also finalizes.
            const ends = (k + 1) * batchDirectives >= contentGroups.length;
            batches.push({ content, finalize: ends ? trailing : null });
            if (ends) {
                break;
            }
        }
        byLabel[stream.label] = batches;
    });
    return byLabel;
}

/**
 * Play one member and record it.
 *
 * @param {Object} item - The test vector.
 * @param {Object} options - `set`, `member`, `kind` ('defended' or 'plain'), `rate`, `settings`,
 *        `durationS` (the reference presentation's), `playS` (how long a session plays, the presentation
 *        and what seeks add; `durationS` if not given), `limitS` (stop after this much playback), `seeks` (each
 *        `{ afterS, toS }`, a seek of the viewer's to `toS`, `afterS` after the page had the session's manifest
 *        (_manifestMs), or `{ afterS, byS }`, to the middle of the segment `byS` past the playhead; `seek` for one;
 *        with `underway`, a media type, a seek goes `underwayMs` after the first request of that type sent `afterS` or
 *        later, while that request is under way, rather than at a quiet moment; with `switchAfter`, the page switches
 *        the video to another representation in the same task, before dash.js handles the seek), `pauses` (each
 *        `{ afterS, forS }`, a pause of the viewer's `afterS` after the page had the session's manifest, in a
 *        quiet stretch, and playback asked for again `forS` later),
 *        `segmentS` (the segment length `byS` rounds to), `progressive` (`{ seedDirectives, batchDirectives,
 *        appendAtS }`: the member's plan delivered as a seed and then in batches, batch k `appendAtS[k]` after the
 *        page had the manifest).
 * @returns {Promise<Object>} The session's record.
 */
export async function playSession(item, options) {
    const sessionId = _sessionId(options.member);
    const progressive = options.kind === 'defended' ? options.progressive : null;
    const file = options.kind === 'plain' ? 'plain.mpd'
        : (progressive ? 'seed-' + progressive.seedDirectives + '.json' : 'manifest.json');
    const url = PREFIX + [sessionId, options.rate, options.set, options.member, file].join('/');
    // Fetched before the session starts, outside it and unpaced: what a page that generates the plan has ready.
    const batches = progressive ? _batches(await (await fetch(PREFIX + ['plan', options.set, options.member].join('/'),
        { cache: 'no-store' })).json(), progressive.seedDirectives, progressive.batchDirectives) : null;
    const record = {
        sessionId,
        set: options.set,
        member: options.member,
        kind: options.kind,
        rate: options.rate,
        settings: options.settings,
        manifest: null,
        requests: [],
        events: [],
        levels: [],
        frames: [],
        qualities: [],
        appends: [],
        // Each better copy the runtime put in place of a buffered segment (SW-7): the segment and the playhead then.
        upgrades: []
    };

    const playerAdapter = initializeDashJsAdapterWithoutAttachSource(item, options.settings);
    const player = playerAdapter.player;
    const video = playerAdapter.getVideoElement();
    const restore = _recordRequests(record);

    const events = dashjs.MediaPlayer.events;
    const onEvent = (name) => (e) => record.events.push({ name, ms: performance.now(), time: video.currentTime,
        mediaType: e && e.mediaType ? e.mediaType : null,
        isLast: e && typeof e.isLast === 'boolean' ? e.isLast : null,
        fromStreamId: e && e.fromStreamInfo ? e.fromStreamInfo.id : null });
    const handlers = {};
    ['PLAYBACK_STARTED', 'PLAYBACK_PLAYING', 'PLAYBACK_PAUSED', 'PLAYBACK_WAITING', 'PLAYBACK_STALLED',
        'PLAYBACK_SEEKING', 'PLAYBACK_SEEKED', 'PLAYBACK_ENDED', 'BUFFER_EMPTY', 'BUFFER_LOADED',
        'PERIOD_SWITCH_STARTED', 'PERIOD_SWITCH_COMPLETED'].forEach((name) => {
        handlers[name] = onEvent(name);
        player.on(events[name], handlers[name]);
    });
    const onLevel = (e) => record.levels.push({ ms: performance.now(), mediaType: e.mediaType, streamId: e.streamId,
        level: e.bufferLevel });
    player.on(events.BUFFER_LEVEL_UPDATED, onLevel);
    const onQuality = (e) => record.qualities.push({ ms: performance.now(), mediaType: e.mediaType,
        to: e.newRepresentation ? e.newRepresentation.id : null });
    player.on(events.QUALITY_CHANGE_REQUESTED, onQuality);

    let ended = false;
    const onEnded = (e) => {
        ended = ended || _isPlaybackEnd(e);
    };
    player.on(events.PLAYBACK_ENDED, onEnded);
    // The element's own end, which a page may act on as well as on dash.js's PLAYBACK_ENDED.
    const onElementEnded = () => record.events.push({ name: 'ELEMENT_ENDED', ms: performance.now(),
        time: video.currentTime, mediaType: null });
    video.addEventListener('ended', onElementEnded);

    // The frames the element has shown, sampled often enough that a still of a few frames is seen.
    const frameTimer = setInterval(() => {
        const quality = video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null;
        record.frames.push({ ms: performance.now(), time: video.currentTime, duration: video.duration,
            paused: video.paused, frames: quality ? quality.totalVideoFrames : NaN });
    }, 50);

    // Each seek goes `afterS` after the page had the session's manifest, which is where its send times are measured
    // from, or, if a burst is under way then, once it is over: every member's bursts come at the same points,
    // so every member seeks between the same two of them. A seek `byS` past the playhead goes to the middle of
    // that segment, so playheads a hole apart still seek to the same segment. A seek with `underway` goes instead
    // while a request is under way, the same request in every member, which the seek's abort then cuts off; the
    // SEEK event names the request and whether it was still under way.
    const seeks = (options.seeks || (options.seek ? [options.seek] : [])).slice();
    const segmentS = options.segmentS || 4;
    let seekTimer = null;
    if (seeks.length) {
        // The first request of the seek's `underway` media type sent `afterS` after the manifest or later.
        const underwayRequest = (seek, manifestMs) => record.requests.find((r) =>
            _mediaType(r.path) === seek.underway && r.sendMs - manifestMs >= seek.afterS * 1000);
        seekTimer = setInterval(() => {
            const manifestMs = _manifestMs(record);
            if (manifestMs === undefined || performance.now() - manifestMs < seeks[0].afterS * 1000) {
                return;
            }
            const request = seeks[0].underway ? underwayRequest(seeks[0], manifestMs) : null;
            if (seeks[0].underway ? !request || performance.now() - request.sendMs < (seeks[0].underwayMs || 0)
                : !_isQuiet(record)) {
                return;
            }
            const seek = seeks.shift();
            const to = seek.byS !== undefined
                ? (Math.floor((video.currentTime + seek.byS) / segmentS) + 0.5) * segmentS : seek.toS;
            const event = { name: 'SEEK', ms: performance.now(), time: video.currentTime, to, mediaType: null };
            if (request) {
                event.underway = { path: request.path, range: request.range, open: request.loadendMs === undefined };
            }
            record.events.push(event);
            player.seek(to);
            // A switch the page makes in the same task, before dash.js handles the seek: the new representation's
            // first request comes after the seek, as one does where ABR decides in that moment.
            if (seek.switchAfter) {
                event.switchAfter = true;
                const current = player.getCurrentRepresentationForType('video');
                const other = player.getRepresentationsByType('video').find((r) => !current || r.id !== current.id);
                if (other) {
                    event.switchedTo = other.id;
                    player.setRepresentationForTypeById('video', other.id);
                }
            }
            if (!seeks.length) {
                clearInterval(seekTimer);
                seekTimer = null;
            }
        }, 1);
    }

    // Each pause goes `afterS` after the page had the session's manifest, or, if a burst is under way then, once it is
    // over, as a seek does; playback is asked for again `forS` after the pause, and the next pause waits for that.
    // PAUSE and PLAY mark when the page asked for each.
    const pauses = (options.pauses || []).slice();
    let pauseTimer = null;
    let playTimer = null;
    if (pauses.length) {
        pauseTimer = setInterval(() => {
            const manifestMs = _manifestMs(record);
            if (playTimer !== null || manifestMs === undefined ||
                    performance.now() - manifestMs < pauses[0].afterS * 1000 || !_isQuiet(record)) {
                return;
            }
            const pause = pauses.shift();
            record.events.push({ name: 'PAUSE', ms: performance.now(), time: video.currentTime, mediaType: null });
            player.pause();
            playTimer = setTimeout(() => {
                playTimer = null;
                record.events.push({ name: 'PLAY', ms: performance.now(), time: video.currentTime, mediaType: null });
                player.play();
            }, pause.forS * 1000);
            if (!pauses.length) {
                clearInterval(pauseTimer);
                pauseTimer = null;
            }
        }, 1);
    }

    // The batches of a progressive plan, at fixed times after the page had the manifest: the same moments in every
    // member.
    let appendTimer = null;
    if (batches) {
        const times = progressive.appendAtS;
        let k = 0;
        const finalized = {};
        appendTimer = setInterval(() => {
            const manifestMs = _manifestMs(record);
            const dueMs = times[Math.min(k, times.length - 1)] * 1000;
            if (manifestMs === undefined || performance.now() - manifestMs < dueMs) {
                return;
            }
            // From the last time on, everything left goes at once.
            const last = k >= times.length - 1;
            Object.keys(batches).forEach((label) => {
                const due = last ? batches[label].slice(k) : batches[label].slice(k, k + 1);
                due.forEach((batch) => {
                    if (finalized[label]) {
                        return;
                    }
                    const copy = (cycles) => JSON.parse(JSON.stringify(cycles));
                    if (batch.content.length &&
                            !player.appendDodgeDataCycles(label, null, copy(batch.content))) {
                        record.appendErrors = (record.appendErrors || []).concat(['append ' + label + ' ' + k]);
                    }
                    if (batch.finalize) {
                        finalized[label] = true;
                        if (!player.finalizeDodgeStream(label, null, copy(batch.finalize))) {
                            record.appendErrors = (record.appendErrors || []).concat(['finalize ' + label]);
                        }
                    }
                    record.appends.push({ ms: performance.now(), label, cycles: batch.content.length,
                        finalize: batch.finalize ? batch.finalize.length : null });
                });
            });
            k++;
            if (last || Object.keys(batches).every((label) => finalized[label])) {
                clearInterval(appendTimer);
                appendTimer = null;
            }
        }, 1);
    }

    record.startMs = performance.now();
    playerAdapter.attachSource(url);

    const limitMs = options.limitS ? options.limitS * 1000 : (options.playS || options.durationS) * 1000 + END_GRACE_MS;
    while (!ended && performance.now() - record.startMs < limitMs) {
        await playerAdapter.sleep(250);
    }
    record.ended = ended;
    record.endMs = performance.now();
    record.errors = playerAdapter.getErrorEvents()
        .map((e) => String(e && e.error ? (e.error.message || e.error.code) : e))
        .concat(record.appendErrors || []);

    clearInterval(frameTimer);
    if (seekTimer !== null) {
        clearInterval(seekTimer);
    }
    if (pauseTimer !== null) {
        clearInterval(pauseTimer);
    }
    if (playTimer !== null) {
        clearTimeout(playTimer);
    }
    if (appendTimer !== null) {
        clearInterval(appendTimer);
    }
    Object.keys(handlers).forEach((name) => player.off(events[name], handlers[name]));
    player.off(events.BUFFER_LEVEL_UPDATED, onLevel);
    player.off(events.QUALITY_CHANGE_REQUESTED, onQuality);
    player.off(events.PLAYBACK_ENDED, onEnded);
    video.removeEventListener('ended', onElementEnded);
    restore();
    // The runtime logs each better copy it puts in at warning level, which the adapter keeps.
    (playerAdapter.getLogEvents()[dashjs.Debug.LOG_LEVEL_WARNING] || []).forEach((line) => { // jshint ignore:line
        const upgrade = /Upgraded (\w+) segment (\d+) to \S+ at playhead ([\d.]+)/.exec(String(line));
        if (upgrade) {
            record.upgrades.push({ mediaType: upgrade[1], index: Number(upgrade[2]), playheadS: Number(upgrade[3]) });
        }
    });
    playerAdapter.destroy();

    try {
        const response = await fetch(PREFIX + sessionId + '/log', { cache: 'no-store' });
        record.origin = await response.json();
    } catch (e) {
        record.origin = null;
    }
    try {
        await fetch(PREFIX + sessionId + '/client-log', { method: 'POST', body: JSON.stringify(record) });
    } catch (e) {
        // The copy on disk is for analysis outside the test; the test does not need it.
    }
    return record;
}

// ****************************************************************************
// The wire
// ****************************************************************************

function _mediaType(path) {
    const match = /\.(\w+)$/.exec(path);
    return match ? MEDIA_TYPE_BY_EXTENSION[match[1]] || null : null;
}

// A request the scheduler sends between a seek of the viewer's and the moment dash.js starts handling it
// (PLAYBACK_SEEKING follows the seek asynchronously) is for the old position, and the seek aborts it. Whether a tick
// falls in that window, under a millisecond, depends on the instant of the seek and not on the member, so such a
// request is left out of what members are compared on.
function _isAbortedBySeek(record, request) {
    if (request.bytes || request.status) {
        return false;
    }
    return record.events.some((seek) => {
        if (seek.name !== 'SEEK' || request.sendMs < seek.ms) {
            return false;
        }
        const seeking = record.events.find((e) => e.name === 'PLAYBACK_SEEKING' && e.ms >= seek.ms);
        return !seeking || request.sendMs <= seeking.ms;
    });
}

/**
 * When the page had the session's manifest, the response to its first request (an extended manifest, its seed, or a
 * plain session's MPD), where the session's times are measured from; undefined until then. Before that moment the
 * runtime has nothing of the session's, while the request can reach the origin, or the response the page, tens of
 * milliseconds later in one session than in another (the request 20 to 25 ms later in one or two sessions of a run,
 * in Chrome and in Firefox), a delay that every later request of the session would carry if its times were measured
 * from the request's send.
 */
function _manifestMs(record) {
    const first = record.requests[0];
    if (!first) {
        return undefined;
    }
    return first.doneMs !== undefined ? first.doneMs : first.loadendMs;
}

/**
 * The session's requests of one media type, by send time: each with its time from when the page had the session's
 * manifest (_manifestMs), when its response was complete, the response length, the file within the member's
 * directory, and whether it fetched an init segment.
 */
export function wireSequence(record, mediaType) {
    const all = record.requests.filter((r) => !_isAbortedBySeek(record, r)).sort((a, b) => a.sendMs - b.sendMs);
    const manifestMs = _manifestMs(record);
    const t0 = manifestMs !== undefined ? manifestMs : 0;
    return all.map((r) => {
        const path = r.path.substring(r.path.indexOf(PREFIX) + PREFIX.length).split('/').slice(4).join('/');
        return {
            ms: r.sendMs - t0,
            doneMs: (r.doneMs !== undefined ? r.doneMs : r.loadendMs) - t0,
            bytes: r.bytes,
            path,
            mediaType: _mediaType(path),
            isInit: /_0\.\w+$/.test(path),
            range: r.range
        };
    }).filter((r) => r.mediaType === mediaType);
}

// Whether a PLAYBACK_ENDED ends playback: in a source of more than one period, dash.js fires it at the end of each
// period as well, with `isLast` set only at the last one's.
function _isPlaybackEnd(e) {
    return !e || e.isLast !== false;
}

/**
 * The session's PLAYBACK_ENDED events that end its playback, leaving out those at the end of a period before the last.
 */
export function playbackEndedEvents(record) {
    return record.events.filter((e) => e.name === 'PLAYBACK_ENDED' && _isPlaybackEnd(e));
}

/**
 * When the session's playback ended, from when the page had its manifest, as its send times are; NaN if it did not
 * end: dash.js's PLAYBACK_ENDED, or with `name` 'ELEMENT_ENDED' the element's own `ended`.
 */
export function endedMs(record, name = 'PLAYBACK_ENDED') {
    const ended = record.events.find((e) => e.name === name && _isPlaybackEnd(e));
    const manifestMs = _manifestMs(record);
    return ended && manifestMs !== undefined ? ended.ms - manifestMs : NaN;
}

/**
 * When the session went on from one period to the next, from when the page had its manifest, as its send times are:
 * dash.js's PERIOD_SWITCH_STARTED from a period, which leaves out the switch to the first.
 */
export function periodSwitchesMs(record) {
    const manifestMs = _manifestMs(record);
    if (manifestMs === undefined) {
        return [];
    }
    return record.events.filter((e) => e.name === 'PERIOD_SWITCH_STARTED' && e.fromStreamId !== null)
        .map((e) => e.ms - manifestMs);
}

/**
 * Check whether two wire sequences have the same sizes in bytes; if not, returns the first offender.
 */
export function sameSizes(a, b) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
        if (a[i].bytes !== b[i].bytes) {
            return { equal: false, at: i, a: a[i].bytes, b: b[i].bytes, lengths: [a.length, b.length] };
        }
    }
    return { equal: a.length === b.length, at: a.length === b.length ? -1 : n, lengths: [a.length, b.length] };
}

/**
 * Request by request, how much later the second session sent each request than the first, both measured
 * from when the page had its manifest. A constant offset cancels; a step or drift is a leak.
 */
export function sendDeltas(a, b) {
    const n = Math.min(a.length, b.length);
    const deltas = [];
    for (let i = 0; i < n; i++) {
        deltas.push(b[i].ms - a[i].ms);
    }
    return deltas;
}

/**
 * For a list of deltas, sort them by absolute difference, and return the number of values, max absolute
 * difference, 95th percentile, and median. Used to determine whether there is a leak.
 */
export function summarize(values) {
    if (!values.length) {
        return { n: 0, max: 0 };
    }
    const abs = values.map(Math.abs).sort((x, y) => x - y);
    const pick = (q) => abs[Math.min(abs.length - 1, Math.floor(q * abs.length))];
    return { n: values.length, max: abs[abs.length - 1], p95: pick(0.95), median: pick(0.5) };
}

/**
 * For each data cycle carrying a buffer directive that some later request of the media type follows, how long
 * after the buffer directive's response arrived that next request left. The defended stream is from the session's
 * own extended manifest; the representation it played is the one whose init segment it fetched first.
 *
 * The delay is the schedule wait plus whatever happened between the response and the timer being armed, plus any
 * polls before the level called for the next burst.
 */
export function bufferDirectiveDelays(record, mediaType) {
    const sequence = wireSequence(record, mediaType);
    const firstInit = sequence.find((r) => r.isInit);
    if (!record.manifest || !firstInit) {
        return [];
    }
    const home = firstInit.path.split('/')[0];
    const stream = record.manifest.streams.find((s) => s.label === home);
    const data = sequence.filter((r) => !r.isInit);
    const delays = [];
    for (let k = 0; k + 1 < data.length && k < stream.data.length; k++) {
        if (stream.data[k].buffer) {
            delays.push({ cycle: k, ms: data[k + 1].ms - data[k].doneMs });
        }
    }
    return delays;
}

/**
 * The buffer directives after which sessions of one member sent the next request half a poll or more apart:
 * the level reached the target so near a poll that the side of it a session fell on was chance.
 */
export function coinTossDirectives(sessions, mediaType, pollMs) {
    const delaysByCycle = new Map();
    sessions.forEach((record) => {
        bufferDirectiveDelays(record, mediaType).forEach((d) => {
            delaysByCycle.set(d.cycle, (delaysByCycle.get(d.cycle) || []).concat([d.ms]));
        });
    });
    const cycles = new Set();
    delaysByCycle.forEach((delays, cycle) => {
        if (Math.max(...delays) - Math.min(...delays) >= pollMs / 2) {
            cycles.add(cycle);
        }
    });
    return cycles;
}

/**
 * The delays after buffer directives of pairs of sessions (`[a, b]`, b's minus a's), paired cycle-by-cycle.
 * Two delays that differ by half a poll or more had the level call for the next burst on different sides of a
 * poll (a flip), which says nothing about the buffer directive itself; those are counted apart, except at the
 * cycles in `setAside`, which are not counted. The rest give the mean difference and its standard error.
 */
export function bufferDirectiveDifference(pairs, mediaType, pollMs, setAside = new Set()) {
    const differences = [];
    let flips = 0;
    pairs.forEach(([a, b]) => {
        const byCycle = new Map(bufferDirectiveDelays(b, mediaType).map((d) => [d.cycle, d.ms]));
        bufferDirectiveDelays(a, mediaType).forEach((d) => {
            if (!byCycle.has(d.cycle)) {
                return;
            }
            const difference = byCycle.get(d.cycle) - d.ms;
            if (Math.abs(difference) >= pollMs / 2) {
                if (!setAside.has(d.cycle)) {
                    flips++;
                }
            } else {
                differences.push(difference);
            }
        });
    });
    const n = differences.length;
    const mean = n ? differences.reduce((s, x) => s + x, 0) / n : NaN;
    const sd = n > 1 ? Math.sqrt(differences.reduce((s, x) => s + (x - mean) * (x - mean), 0) / (n - 1)) : NaN;
    return { n, flips, meanMs: mean, sdMs: sd, seMs: sd / Math.sqrt(n), differences };
}

// ****************************************************************************
// The player
// ****************************************************************************

function _playingMs(record) {
    const playing = record.events.find((e) => e.name === 'PLAYBACK_PLAYING');
    return playing ? playing.ms : NaN;
}

// When the playhead a session's level is measured against began to move. A defended stream's level is measured
// against the playhead clock, which stands where playback starts until each media type that has reported says its
// media goes past there, the first report at which every media type that has reported a level reports one above 0.
// The element's `playing` follows by as long as the browser's decoders take to start: a few milliseconds in Chrome
// and Firefox, 50 to 75 ms in WebKitGTK, and up to 20 ms more or less from one session to the next there, which
// says nothing about the level. A plain stream's level is measured against the element's playhead, which moves
// from `playing`.
function _levelOriginMs(record) {
    if (record.kind !== 'defended') {
        return _playingMs(record);
    }
    const levels = record.levels.filter((l) => typeof l.level === 'number');
    const hasMedia = {};
    for (const l of levels) {
        if (l.streamId !== levels[0].streamId) {
            continue;
        }
        hasMedia[l.mediaType] = l.level > 0;
        if (Object.keys(hasMedia).every((type) => hasMedia[type])) {
            return l.ms;
        }
    }
    return _playingMs(record);
}

// Each seek of the viewer's, from when it was asked for until the element played again (Infinity if it never did).
// The level after it is measured from when it was asked for (`fromMs`).
function _seekWindows(record) {
    return record.events.filter((e) => e.name === 'SEEK').map((seek) => {
        return { ms: seek.ms, fromMs: seek.ms, resumedMs: _resumedMs(record, seek.ms, _seekedMs(record, seek.ms)) };
    });
}

// Each pause of the viewer's, from the element's pause (PLAYBACK_PAUSED) until playback was asked for again
// (PLAYBACK_STARTED, or PLAYBACK_PLAYING, after PLAY; Infinity if it never was): the stretch the playhead clock stands,
// `stoodMs` long. Not until the element plays again, as after a seek: the clock runs from the `play`, and a member that
// trails stands at the end of its own media, where its element does not play again.
function _pauseWindows(record) {
    return record.events.filter((e) => e.name === 'PAUSE').map((pause) => {
        const paused = record.events.find((e) => e.name === 'PLAYBACK_PAUSED' && e.ms >= pause.ms);
        const play = record.events.find((e) => e.name === 'PLAY' && e.ms > pause.ms);
        const started = play ? record.events.find((e) => (e.name === 'PLAYBACK_STARTED' ||
            e.name === 'PLAYBACK_PLAYING') && e.ms >= play.ms) : null;
        const ms = paused ? paused.ms : pause.ms;
        const resumedMs = started ? started.ms : Infinity;
        return { ms, fromMs: ms, resumedMs, stoodMs: resumedMs - ms };
    });
}

// Where the element played on through a seek without waiting for media, the seek's end: WebKit fires no `playing`
// then, since its readyState never fell, and the next PLAYBACK_PLAYING may be a later seek's. NaN where the element
// waited before the seek ended, or played (PLAYBACK_PLAYING) within STALL_MS of its end, as Chrome and Firefox do.
function _seekedMs(record, ms) {
    const seeked = record.events.find((e) => e.name === 'PLAYBACK_SEEKED' && e.ms > ms);
    if (!seeked || record.events.some((e) => e.name === 'PLAYBACK_WAITING' && e.ms > ms && e.ms <= seeked.ms)) {
        return NaN;
    }
    const playing = record.events.find((e) => e.name === 'PLAYBACK_PLAYING' && e.ms > ms);
    return playing && playing.ms - seeked.ms <= STALL_MS ? NaN : seeked.ms;
}

// When the element played again after `ms`: dash.js resumes each media type at the segment that holds the target,
// and where one type's segment ends just past it, the element plays that far and waits for that type's next segment,
// the playhead clock with it (a seek from 35 s back to 4 s played 40 ms and waited 235 ms for audio in every session).
// Such a wait, one per media type at most, starts and ends within STALL_MS; a longer one is a stall, which
// _firstStallMs reads as one, and the window ends at the play before it. `seekedMs`, where a seek's element
// played on through it (_seekedMs), stands for the play.
function _resumedMs(record, ms, seekedMs = NaN) {
    let resumed = isNaN(seekedMs) ? _lastPlaying(record, record.events.find((e) => e.name === 'PLAYBACK_PLAYING' &&
        e.ms > ms)) : { ms: seekedMs };
    for (let k = 0; resumed && k < MEDIA_TYPES_RESUMED; k++) {
        const from = resumed.ms;
        const wait = record.events.find((e) => e.name === 'PLAYBACK_WAITING' && e.ms > from);
        const next = wait ? record.events.find((e) => e.name === 'PLAYBACK_PLAYING' && e.ms > wait.ms) : null;
        if (!wait || wait.ms - from > STALL_MS || !next || next.ms - wait.ms > STALL_MS) {
            return from;
        }
        resumed = _lastPlaying(record, next);
    }
    return resumed ? resumed.ms : Infinity;
}

// `playing`, or a later PLAYBACK_PLAYING that follows it within STALL_MS with no PLAYBACK_WAITING between and finds
// the element where `playing` left it: the element did not play in between. Firefox can fire the `waiting` that
// follows a seek's first `playing` before the seek's `seeked` instead, and `playing` again once the media has come,
// about half a second later (in a two-period vector's first seek, references and members alike), so the first
// `playing` does not end the wait.
function _lastPlaying(record, playing) {
    let last = playing;
    while (last) {
        const after = record.events.slice(record.events.indexOf(last) + 1)
            .find((e) => e.name === 'PLAYBACK_PLAYING' || e.name === 'PLAYBACK_WAITING');
        if (!after || after.name !== 'PLAYBACK_PLAYING' || after.ms - last.ms > STALL_MS || after.time !== last.time) {
            return last;
        }
        last = after;
    }
    return last;
}

/**
 * The stretches in which the element waits at a place the test chose, not the plan: from a seek of the viewer's until
 * it plays again (_seekWindows), through a pause of the viewer's (_pauseWindows), and from a switch to another period
 * that does not keep the buffers until it plays again. dash.js resets the element at such a switch (the vector's
 * settings turn `reuseExistingSourceBuffers` or `useChangeType` off), and it plays again once every media type's first
 * segment of the next period is in; until then the playhead clock waits at the period's start, as after a seek, and the
 * media type whose first segment came first holds a level that the wall clock carries on. The level after such a switch
 * is measured from PERIOD_SWITCH_COMPLETED (`fromMs`), when the next period's stream exists: until then dash.js waits
 * for the browser to open the new MediaSource, which takes as long as the browser happens to take.
 */
function _heldWindows(record) {
    let windows = _seekWindows(record).concat(_pauseWindows(record));
    const buffer = record.settings && record.settings.streaming && record.settings.streaming.buffer;
    if (buffer && (buffer.reuseExistingSourceBuffers === false || buffer.useChangeType === false)) {
        windows = windows.concat(record.events.filter((e) => e.name === 'PERIOD_SWITCH_STARTED' &&
            e.fromStreamId !== null).map((sw) => {
            const completed = record.events.find((e) => e.name === 'PERIOD_SWITCH_COMPLETED' && e.ms >= sw.ms);
            return { ms: sw.ms, fromMs: completed ? completed.ms : sw.ms, resumedMs: _resumedMs(record, sw.ms) };
        }));
    }
    // In time order: a stretch between two of them is measured from the one that begins it.
    return windows.sort((x, y) => x.ms - y.ms);
}

// What each stretch after a held window (_heldWindows) has its values measured less, in milliseconds from where the
// level is measured (`originMs`): after a seek, or a switch that resets the element, the moment it begins the stretch
// (`fromMs`); after a pause, the stretch before it's, plus how long the playhead clock stood (`stoodMs`), which the
// test sets, give or take the browser's moment of `pause` and `play`.
function _windowOffsetsMs(windows, originMs) {
    const offsets = [];
    windows.forEach((w, k) => {
        offsets.push(w.stoodMs !== undefined ? (k > 0 ? offsets[k - 1] : 0) + w.stoodMs : w.fromMs - originMs);
    });
    return offsets;
}

/**
 * Where the buffered media ends against the wall clock since playback began: the level the player reported
 * plus the time elapsed since the playhead it is measured against began to move (_levelOriginMs), one point
 * per report. A report that another follows within SUPERSEDED_MS is left out: around an append, the player
 * reports the level more than once in a row, and the first can see the new media before the mock buffer has
 * been corrected for it, or part of the segment. No scheduler tick runs in between.
 */
function _bufferedEndTrace(record, mediaType, streamId) {
    const originMs = _levelOriginMs(record);
    // From a seek of the viewer's until the element plays again, the playhead the level is measured against stands
    // at the target, so the end follows the wall clock there and says nothing about when the plan's media came; so
    // too at a switch to another period that resets the element (_heldWindows).
    const windows = _heldWindows(record);
    const isHeld = (ms) => windows.some((w) => ms >= w.ms && ms <= w.resumedMs);
    const reports = record.levels
        .filter((l) => l.mediaType === mediaType && l.streamId === streamId && l.ms > originMs &&
            typeof l.level === 'number' && !isHeld(l.ms))
        .map((l) => ({ ms: l.ms - originMs, level: l.level, end: l.level + (l.ms - originMs) / 1000 }));
    return reports.filter((r, i) => i === reports.length - 1 || reports[i + 1].ms - r.ms >= SUPERSEDED_MS);
}

/**
 * The plateaus of a session's buffered end: one per stretch between releases, each with its value (the
 * median) and how far the end moved within it. A release moves the end up by a segment's nominal duration
 * in an instant, and the reports come at most a few hundred milliseconds apart, so a rise of more than
 * RELEASE_STEP_S from one report to the next starts a new plateau, and so does a seek of the viewer's, which moves
 * the playhead the level is measured against. Reports with almost nothing buffered are left out: the reported level
 * cannot fall below zero, so there the end follows the wall clock, not the media. In a session of more than one
 * period each period's stream reports a level of its own, and the plateaus are those of `streamId`'s reports, by
 * default the first stream that reported one.
 */
export function bufferedEndPlateaus(record, mediaType, streamId = _streamIds(record, record, mediaType)[0]) {
    // A report made while a release is being appended can catch part of the segment in the buffer; the
    // next report, a millisecond later, has all of it. Such a plateau is not a level anything acts on.
    return _allPlateaus(record, mediaType, streamId).filter((p) => p.endMs - p.startMs >= MIN_PLATEAU_MS);
}

// bufferedEndPlateaus, short plateaus included.
function _allPlateaus(record, mediaType, streamId) {
    const trace = _bufferedEndTrace(record, mediaType, streamId).filter((p) => p.level > 0.1);
    const seeksMs = _heldWindows(record).map((w) => w.fromMs - _levelOriginMs(record));
    const plateaus = [];
    let current = [];
    const close = () => {
        if (current.length) {
            const values = current.map((p) => p.end).sort((x, y) => x - y);
            plateaus.push({
                startMs: current[0].ms,
                endMs: current[current.length - 1].ms,
                value: values[Math.floor(values.length / 2)],
                spreadMs: (values[values.length - 1] - values[0]) * 1000
            });
        }
        current = [];
    };
    trace.forEach((p, i) => {
        if (i > 0 && (p.end - trace[i - 1].end > RELEASE_STEP_S ||
                seeksMs.some((seekMs) => trace[i - 1].ms < seekMs && p.ms >= seekMs))) {
            close();
        }
        current.push(p);
    });
    close();
    return plateaus;
}

/**
 * A session's plateaus to compare with another session's: bufferedEndPlateaus, and a shorter plateau where the
 * other session has the same level as a plateau of its own. Two releases can come a few milliseconds apart in one
 * session and further apart in another, where the network delayed a response, and the level between them is a
 * plateau in one session only; left out there, every plateau after it would be compared with the wrong one.
 */
function _comparablePlateaus(record, other, mediaType, streamId) {
    const others = bufferedEndPlateaus(other, mediaType, streamId);
    return _allPlateaus(record, mediaType, streamId).filter((p) => p.endMs - p.startMs >= MIN_PLATEAU_MS ||
        others.some((q) => Math.abs(q.value - p.value) < RELEASE_STEP_S &&
            Math.abs(q.startMs - p.startMs) < SAME_PLATEAU_MS));
}

/**
 * Two sessions' plateaus compared one by one, stretch by stretch: from playback's start to a seek of the viewer's,
 * and from each seek to the next, the first plateau of a stretch with the other session's first, as far as both go.
 * Returns the largest difference between their values, before a seek of the viewer's and after it
 * (`afterSeekValueMs`), and the largest spread within a plateau in either, all in milliseconds. After a seek, values
 * are measured from the seek: when the viewer asks for it is the test's, not the member's. So too after a switch to
 * another period that resets the element, measured from when the next period's stream exists (_heldWindows); and after
 * a pause, less how long the playhead clock stood (_windowOffsetsMs), and held to the after-seek tolerance too.
 *
 * This is the quantity the scheduler decides on. A defended stream's level is measured against a playhead
 * that runs on the wall clock, so its buffered end against the wall clock holds still between releases and
 * moves by the same steps in every member, whatever the member's holes, segment lengths, seeks, or trailing.
 * With dash.js's 500 ms poll, a level that is off by less than the poll moves a burst only when a tick
 * happens to fall in between, so the wire shows most such differences only on average; the level shows
 * all of them.
 */
export function plateauParity(a, b, mediaType) {
    // In a source of more than one period, each period's stream reports a level of its own, the next one's from when
    // it starts loading while the one before still plays: their plateaus are compared stream by stream.
    const streamIds = _streamIds(a, b, mediaType);
    const parities = (streamIds.length ? streamIds : [undefined])
        .map((streamId) => Object.assign(_streamPlateauParity(a, b, mediaType, streamId), { streamId }));
    if (parities.length === 1) {
        return parities[0];
    }
    const worst = parities.reduce((x, y) => (y.valueMs > x.valueMs ? y : x));
    const sum = (f) => parities.reduce((total, p) => total + f(p), 0);
    return {
        n: sum((p) => p.n),
        counts: [sum((p) => p.counts[0]), sum((p) => p.counts[1])],
        valueMs: worst.valueMs,
        afterSeekValueMs: Math.max(...parities.map((p) => p.afterSeekValueMs)),
        spreadMs: Math.max(...parities.map((p) => p.spreadMs)),
        at: worst.at,
        streamId: worst.streamId,
        untilMs: worst.untilMs
    };
}

// The streams that reported a level for `mediaType` in either session: `a`'s in the order it first reported them,
// then any only `b` reported.
function _streamIds(a, b, mediaType) {
    const ids = [];
    a.levels.concat(b.levels).filter((l) => l.mediaType === mediaType).forEach((l) => {
        if (ids.indexOf(l.streamId) < 0) {
            ids.push(l.streamId);
        }
    });
    return ids;
}

// plateauParity within one stream.
function _streamPlateauParity(a, b, mediaType, streamId) {
    // The last plateau runs past the end of the defended stream, where the level only drains and the sessions
    // end at different points of it, and so does anything after either session's last media request: no request
    // is left to read the level. A stall stops the playhead the level is measured against while the wall 
    // clock runs on, so from the first stall, the buffered end against the wall clock moves with how long
    // each stall lasted, which differs between two sessions of one member by tens of milliseconds;
    // plateaus from then on are left out.
    const untilMs = Math.min(_firstStallMs(a), _firstStallMs(b), _lastMediaRequestMs(a), _lastMediaRequestMs(b));
    const pa = _comparablePlateaus(a, b, mediaType, streamId).slice(0, -1).filter((p) => p.endMs < untilMs);
    const pb = _comparablePlateaus(b, a, mediaType, streamId).slice(0, -1).filter((p) => p.endMs < untilMs);
    const seeksA = _heldWindows(a).map((w) => w.fromMs - _levelOriginMs(a));
    const seeksB = _heldWindows(b).map((w) => w.fromMs - _levelOriginMs(b));
    const offsetsA = _windowOffsetsMs(_heldWindows(a), _levelOriginMs(a));
    const offsetsB = _windowOffsetsMs(_heldWindows(b), _levelOriginMs(b));
    // The seeks before `ms`, and the index of the last of them in `seeks` (-1 if none).
    const seeksBefore = (seeks, ms) => seeks.filter((seekMs) => seekMs <= ms);
    const lastBefore = (seeks, ms) => seeks.reduce((last, seekMs, k) => (seekMs <= ms ? k : last), -1);
    // A stretch can end with a plateau one session has and the other does not: once its plan has gone out, a period
    // other than the last whose media runs on without a hole into the next period's, loaded ahead into the same
    // SourceBuffers, reports the next period's releases in its own level, while a set-mate whose period is shorter
    // than its set's, a hole after its media, does not. Paired across the seek after it, every plateau from there on
    // went with the wrong one.
    //
    // And a stretch after a seek can begin with a plateau one session has and the other does not. Each session leaves
    // out its reports from a seek until its element plays again (_bufferedEndTrace), and an element can play again
    // later in one session than in another while the levels the plan's requests follow are alike: in Chrome a member's
    // element played again a segment after the reference's, its first plateau after the seek left out; and a member
    // sought into the trailing padding of an earlier period shorter than its set's plays again only at the next
    // period's start. There a session drops its first plateau, the lower measured from the seek, where it began while
    // the other session's element was still held after the seek; a plateau begun after both played again stays, and
    // so does a difference in where they stand.
    const windowsA = _heldWindows(a);
    const windowsB = _heldWindows(b);
    const heldForMs = (windows, k) => (windows[k] ? windows[k].resumedMs - windows[k].fromMs : 0);
    const paired = [];
    for (let k = 0; k <= Math.max(seeksA.length, seeksB.length); k++) {
        const qa = pa.filter((p) => seeksBefore(seeksA, p.startMs).length === k);
        const qb = pb.filter((p) => seeksBefore(seeksB, p.startMs).length === k);
        while (k > 0 && qa.length && qb.length) {
            const d = (qa[0].value * 1000 - offsetsA[k - 1]) - (qb[0].value * 1000 - offsetsB[k - 1]);
            if (d <= -RELEASE_STEP_S * 1000 && qa[0].startMs - seeksA[k - 1] < heldForMs(windowsB, k - 1)) {
                qa.shift();
            } else if (d >= RELEASE_STEP_S * 1000 && qb[0].startMs - seeksB[k - 1] < heldForMs(windowsA, k - 1)) {
                qb.shift();
            } else {
                break;
            }
        }
        for (let i = 0; i < Math.min(qa.length, qb.length); i++) {
            paired.push([qa[i], qb[i]]);
        }
    }
    let valueMs = 0;
    let afterSeekValueMs = 0;
    let spreadMs = 0;
    let at = -1;
    paired.forEach(([p, q], i) => {
        spreadMs = Math.max(spreadMs, p.spreadMs, q.spreadMs);
        const iA = lastBefore(seeksA, p.startMs);
        const iB = lastBefore(seeksB, q.startMs);
        if (iA >= 0 || iB >= 0) {
            afterSeekValueMs = Math.max(afterSeekValueMs, Math.abs((p.value * 1000 - (iA >= 0 ? offsetsA[iA] : 0)) -
                (q.value * 1000 - (iB >= 0 ? offsetsB[iB] : 0))));
            return;
        }
        const d = Math.abs(p.value - q.value) * 1000;
        if (d > valueMs) {
            valueMs = d;
            at = i;
        }
    });
    return { n: paired.length, counts: [pa.length, pb.length], valueMs, afterSeekValueMs, spreadMs, at, untilMs };
}

// When the session's last media request went out, from where the level is measured (_levelOriginMs).
function _lastMediaRequestMs(record) {
    const media = record.requests.filter((r) => _mediaType(r.path));
    return media.length ? Math.max(...media.map((r) => r.sendMs)) - _levelOriginMs(record) : Infinity;
}

/**
 * When, after playback began, the playhead first waited for media for more than STALL_MS short of the
 * presentation's end, from where the level is measured (_levelOriginMs); Infinity if it never did. Shorter
 * waits are the playhead crossing a hole, which the level does not see; waiting at the end, while a member
 * whose content has ended sends its trailing padding, is what the trailing phase is for.
 */
function _firstStallMs(record) {
    const playingMs = _playingMs(record);
    const duration = record.frames.length ? record.frames[record.frames.length - 1].duration : NaN;
    // A seek of the viewer's waits for the target's media, and a switch that resets the element for the next
    // period's; that is not a stall.
    const windows = _heldWindows(record);
    for (let i = 0; i < record.events.length; i++) {
        const e = record.events[i];
        if (e.name !== 'PLAYBACK_WAITING' || e.ms <= playingMs || e.time >= duration - 0.25) {
            continue;
        }
        if (windows.some((w) => e.ms >= w.ms && e.ms <= w.resumedMs)) {
            continue;
        }
        const resumed = record.events.slice(i + 1).find((later) => later.name === 'PLAYBACK_PLAYING');
        if (!resumed || resumed.ms - e.ms > STALL_MS) {
            return e.ms - _levelOriginMs(record);
        }
    }
    return Infinity;
}

/**
 * The longest stretch, while the element was playing, in which it showed no new frame. Not counted: the
 * last frame standing while a member whose content has ended sends its trailing padding, which is what the
 * trailing phase is for. With `whilePlaying`, a stretch counts only while the playhead moves on: where the
 * playhead waits for media too, the session stalls, which a vector whose rate falls below the media's causes.
 */
export function longestStillMs(record, { whilePlaying = false } = {}) {
    let longest = 0;
    let since = null;
    let lastFrames = null;
    let lastTime = null;
    for (const sample of record.frames) {
        const atEnd = !isNaN(sample.duration) && sample.time >= sample.duration - DURATION_PAST_MEDIA_S - END_S;
        const isStalled = whilePlaying && lastTime !== null && Math.abs(sample.time - lastTime) < 0.001;
        lastTime = sample.time;
        if (sample.paused || atEnd || isNaN(sample.frames)) {
            since = null;
            lastFrames = sample.frames;
            continue;
        }
        if (isStalled) {
            since = sample.ms;
            lastFrames = sample.frames;
            continue;
        }
        if (lastFrames === null || sample.frames !== lastFrames) {
            since = sample.ms;
            lastFrames = sample.frames;
        } else if (since !== null) {
            longest = Math.max(longest, sample.ms - since);
        }
    }
    return longest;
}

/**
 * Which representation each media request of a type fetched, in order: two members of a set must change
 * representations at the same request. With `byRole`, the session's own representation (the one whose init
 * it fetched first) is named 'home', for members that are different titles and so share no representation.
 */
export function representationSequence(record, mediaType, byRole = false) {
    const sequence = wireSequence(record, mediaType);
    const firstInit = sequence.find((r) => r.isInit);
    const home = firstInit ? firstInit.path.split('/')[0] : null;
    return sequence.filter((r) => !r.isInit).map((r) => r.path.split('/')[0])
        .map((id) => (byRole && id === home ? 'home' : id));
}
