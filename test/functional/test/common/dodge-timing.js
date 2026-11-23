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

// A seek of the viewer's goes in a quiet stretch: no media request open, and none sent for this long,
// longer than the wait between two requests of a burst.
const SEEK_QUIET_MS = 150;

// The content's media segments, by file extension (test/functional/lib/dodge-timing/fixtures.cjs).
const MEDIA_TYPE_BY_EXTENSION = { m4v: 'video', m4a: 'audio' };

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
                request.bytes = body && typeof body.byteLength === 'number' ? body.byteLength
                    : (typeof body === 'string' ? body.length : NaN);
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
 *        `{ afterS, toS }`, a seek of the viewer's to `toS`, `afterS` after the first request, or `{ afterS, byS }`,
 *        to the middle of the segment `byS` past the playhead; `seek` for one), `segmentS` (the segment length
 *        `byS` rounds to), `progressive` (`{ seedDirectives, batchDirectives, appendAtS }`: the member's plan
 *        delivered as a seed and then in batches, batch k `appendAtS[k]` after the first request).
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
        appends: []
    };

    const playerAdapter = initializeDashJsAdapterWithoutAttachSource(item, options.settings);
    const player = playerAdapter.player;
    const video = playerAdapter.getVideoElement();
    const restore = _recordRequests(record);

    const events = dashjs.MediaPlayer.events;
    const onEvent = (name) => (e) => record.events.push({ name, ms: performance.now(), time: video.currentTime,
        mediaType: e && e.mediaType ? e.mediaType : null });
    const handlers = {};
    ['PLAYBACK_STARTED', 'PLAYBACK_PLAYING', 'PLAYBACK_WAITING', 'PLAYBACK_STALLED', 'PLAYBACK_SEEKING',
        'PLAYBACK_SEEKED', 'PLAYBACK_ENDED', 'BUFFER_EMPTY', 'BUFFER_LOADED'].forEach((name) => {
        handlers[name] = onEvent(name);
        player.on(events[name], handlers[name]);
    });
    const onLevel = (e) => record.levels.push({ ms: performance.now(), mediaType: e.mediaType, level: e.bufferLevel });
    player.on(events.BUFFER_LEVEL_UPDATED, onLevel);
    const onQuality = (e) => record.qualities.push({ ms: performance.now(), mediaType: e.mediaType,
        to: e.newRepresentation ? e.newRepresentation.id : null });
    player.on(events.QUALITY_CHANGE_REQUESTED, onQuality);

    let ended = false;
    const onEnded = () => {
        ended = true;
    };
    player.on(events.PLAYBACK_ENDED, onEnded);

    // The frames the element has shown, sampled often enough that a still of a few frames is seen.
    const frameTimer = setInterval(() => {
        const quality = video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null;
        record.frames.push({ ms: performance.now(), time: video.currentTime, duration: video.duration,
            paused: video.paused, frames: quality ? quality.totalVideoFrames : NaN });
    }, 50);

    // Each seek goes `afterS` after the session's first request, which is where its send times are measured
    // from, or, if a burst is under way then, once it is over: every member's bursts come at the same points,
    // so every member seeks between the same two of them. A seek `byS` past the playhead goes to the middle of
    // that segment, so playheads a hole apart still seek to the same segment.
    const seeks = (options.seeks || (options.seek ? [options.seek] : [])).slice();
    const segmentS = options.segmentS || 4;
    let seekTimer = null;
    if (seeks.length) {
        const isQuiet = () => {
            const media = record.requests.filter((r) => _mediaType(r.path));
            return media.every((r) => r.loadendMs !== undefined && performance.now() - r.sendMs >= SEEK_QUIET_MS);
        };
        seekTimer = setInterval(() => {
            const first = record.requests[0];
            if (!first || performance.now() - first.sendMs < seeks[0].afterS * 1000 || !isQuiet()) {
                return;
            }
            const seek = seeks.shift();
            const to = seek.byS !== undefined
                ? (Math.floor((video.currentTime + seek.byS) / segmentS) + 0.5) * segmentS : seek.toS;
            record.events.push({ name: 'SEEK', ms: performance.now(), time: video.currentTime, to, mediaType: null });
            player.seek(to);
            if (!seeks.length) {
                clearInterval(seekTimer);
                seekTimer = null;
            }
        }, 1);
    }

    // The batches of a progressive plan, at fixed times after the first request: the same moments in every member.
    let appendTimer = null;
    if (batches) {
        const times = progressive.appendAtS;
        let k = 0;
        const finalized = {};
        appendTimer = setInterval(() => {
            const first = record.requests[0];
            if (!first || performance.now() - first.sendMs < times[Math.min(k, times.length - 1)] * 1000) {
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
    if (appendTimer !== null) {
        clearInterval(appendTimer);
    }
    Object.keys(handlers).forEach((name) => player.off(events[name], handlers[name]));
    player.off(events.BUFFER_LEVEL_UPDATED, onLevel);
    player.off(events.QUALITY_CHANGE_REQUESTED, onQuality);
    player.off(events.PLAYBACK_ENDED, onEnded);
    restore();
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
 * The session's requests of one media type, by send time: each with its time relative to the session's first
 * request (the manifest), when its response was complete, the response length, the file within the member's
 * directory, and whether it fetched an init segment.
 */
export function wireSequence(record, mediaType) {
    const all = record.requests.filter((r) => !_isAbortedBySeek(record, r)).sort((a, b) => a.sendMs - b.sendMs);
    const t0 = all.length ? all[0].sendMs : 0;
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
 * from their own first request. A constant offset cancels; a step or drift is a leak.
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

// Each seek of the viewer's, from when it was asked for until the element played again (Infinity if it never did).
function _seekWindows(record) {
    return record.events.filter((e) => e.name === 'SEEK').map((seek) => {
        const resumed = record.events.find((e) => e.name === 'PLAYBACK_PLAYING' && e.ms > seek.ms);
        return { ms: seek.ms, resumedMs: resumed ? resumed.ms : Infinity };
    });
}

/**
 * Where the buffered media ends against the wall clock since playback began: the level the player reported
 * plus the time elapsed since PLAYBACK_PLAYING, one point per report. A report that another follows within
 * SUPERSEDED_MS is left out: around an append, the player reports the level more than once in a row, and the
 * first can see the new media before the mock buffer has been corrected for it, or part of the segment. No
 * scheduler tick runs in between.
 */
function _bufferedEndTrace(record, mediaType) {
    const playingMs = _playingMs(record);
    // From a seek of the viewer's until the element plays again, the playhead the level is measured against stands
    // at the target, so the end follows the wall clock there and says nothing about when the plan's media came.
    const windows = _seekWindows(record);
    const isHeld = (ms) => windows.some((w) => ms >= w.ms && ms <= w.resumedMs);
    const reports = record.levels
        .filter((l) => l.mediaType === mediaType && l.ms > playingMs && typeof l.level === 'number' && !isHeld(l.ms))
        .map((l) => ({ ms: l.ms - playingMs, level: l.level, end: l.level + (l.ms - playingMs) / 1000 }));
    return reports.filter((r, i) => i === reports.length - 1 || reports[i + 1].ms - r.ms >= SUPERSEDED_MS);
}

/**
 * The plateaus of a session's buffered end: one per stretch between releases, each with its value (the
 * median) and how far the end moved within it. A release moves the end up by a segment's nominal duration
 * in an instant, and the reports come at most a few hundred milliseconds apart, so a rise of more than
 * RELEASE_STEP_S from one report to the next starts a new plateau, and so does a seek of the viewer's, which moves
 * the playhead the level is measured against. Reports with almost nothing buffered are left out: the reported level
 * cannot fall below zero, so there the end follows the wall clock, not the media.
 */
export function bufferedEndPlateaus(record, mediaType) {
    // A report made while a release is being appended can catch part of the segment in the buffer; the
    // next report, a millisecond later, has all of it. Such a plateau is not a level anything acts on.
    return _allPlateaus(record, mediaType).filter((p) => p.endMs - p.startMs >= MIN_PLATEAU_MS);
}

// bufferedEndPlateaus, short plateaus included.
function _allPlateaus(record, mediaType) {
    const trace = _bufferedEndTrace(record, mediaType).filter((p) => p.level > 0.1);
    const seeksMs = _seekWindows(record).map((w) => w.ms - _playingMs(record));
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
function _comparablePlateaus(record, other, mediaType) {
    const others = bufferedEndPlateaus(other, mediaType);
    return _allPlateaus(record, mediaType).filter((p) => p.endMs - p.startMs >= MIN_PLATEAU_MS ||
        others.some((q) => Math.abs(q.value - p.value) < RELEASE_STEP_S &&
            Math.abs(q.startMs - p.startMs) < SAME_PLATEAU_MS));
}

/**
 * Two sessions' plateaus compared one by one. Returns the largest difference between their values, before a seek
 * of the viewer's and after it (`afterSeekValueMs`), and the largest spread within a plateau in either, all in
 * milliseconds. After a seek, values are measured from the seek: when the viewer asks for it is the test's,
 * not the member's.
 *
 * This is the quantity the scheduler decides on. A defended stream's level is measured against a playhead
 * that runs on the wall clock, so its buffered end against the wall clock holds still between releases and
 * moves by the same steps in every member, whatever the member's holes, segment lengths, seeks, or trailing.
 * With dash.js's 500 ms poll, a level that is off by less than the poll moves a burst only when a tick
 * happens to fall in between, so the wire shows most such differences only on average; the level shows
 * all of them.
 */
export function plateauParity(a, b, mediaType) {
    // The last plateau runs past the end of the defended stream, where the level only drains and the sessions
    // end at different points of it, and so does anything after either session's last media request: no request
    // is left to read the level. A stall stops the playhead the level is measured against while the wall 
    // clock runs on, so from the first stall, the buffered end against the wall clock moves with how long
    // each stall lasted, which differs between two sessions of one member by tens of milliseconds;
    // plateaus from then on are left out.
    const untilMs = Math.min(_firstStallMs(a), _firstStallMs(b), _lastMediaRequestMs(a), _lastMediaRequestMs(b));
    const pa = _comparablePlateaus(a, b, mediaType).slice(0, -1).filter((p) => p.endMs < untilMs);
    const pb = _comparablePlateaus(b, a, mediaType).slice(0, -1).filter((p) => p.endMs < untilMs);
    const n = Math.min(pa.length, pb.length);
    const seeksA = _seekWindows(a).map((w) => w.ms - _playingMs(a));
    const seeksB = _seekWindows(b).map((w) => w.ms - _playingMs(b));
    // The latest seek before `ms`, undefined before the first.
    const seekBefore = (seeks, ms) => seeks.filter((seekMs) => seekMs <= ms).pop();
    let valueMs = 0;
    let afterSeekValueMs = 0;
    let spreadMs = 0;
    let at = -1;
    for (let i = 0; i < n; i++) {
        const seekA = seekBefore(seeksA, pa[i].startMs);
        const seekB = seekBefore(seeksB, pb[i].startMs);
        if (seekA !== undefined || seekB !== undefined) {
            const d = Math.abs((pa[i].value * 1000 - (seekA || 0)) - (pb[i].value * 1000 - (seekB || 0)));
            afterSeekValueMs = Math.max(afterSeekValueMs, d);
            spreadMs = Math.max(spreadMs, pa[i].spreadMs, pb[i].spreadMs);
            continue;
        }
        const d = Math.abs(pa[i].value - pb[i].value) * 1000;
        if (d > valueMs) {
            valueMs = d;
            at = i;
        }
        spreadMs = Math.max(spreadMs, pa[i].spreadMs, pb[i].spreadMs);
    }
    return { n, counts: [pa.length, pb.length], valueMs, afterSeekValueMs, spreadMs, at, untilMs };
}

// When the session's last media request went out, after playback began.
function _lastMediaRequestMs(record) {
    const media = record.requests.filter((r) => _mediaType(r.path));
    return media.length ? Math.max(...media.map((r) => r.sendMs)) - _playingMs(record) : Infinity;
}

/**
 * When, after playback began, the playhead first waited for media for more than STALL_MS short of the
 * presentation's end; Infinity if it never did. Shorter waits are the playhead crossing a hole, which the
 * level does not see; waiting at the end, while a member whose content has ended sends its trailing
 * padding, is what the trailing phase is for.
 */
function _firstStallMs(record) {
    const playingMs = _playingMs(record);
    const duration = record.frames.length ? record.frames[record.frames.length - 1].duration : NaN;
    // A seek of the viewer's waits for the target's media; that is not a stall.
    const windows = _seekWindows(record);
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
            return e.ms - playingMs;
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
        const atEnd = !isNaN(sample.duration) && sample.time >= sample.duration - 0.25;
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
