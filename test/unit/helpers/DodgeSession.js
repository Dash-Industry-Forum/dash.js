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
 * A defended session played through the module's classes, for tests that
 * compare members of an anonymity set.
 *
 * Every piece that decides what goes on the wire and when is real:
 * DodgeHandler with its registry and playhead clock, the DashHandler override
 * that turns cycles into requests, the XHR loader override that pads them,
 * FragmentController, the real BufferController and ScheduleController with
 * the Dodge overrides merged in through FactoryMaker as MediaPlayer merges
 * them, and the real SourceBufferSink. What a browser and a server would do is
 * simulated: a SourceBuffer that places each appended segment at the times its
 * own boxes give, a network that answers each request after a latency and a
 * transfer time set by its size alone, and a playhead that runs on the wall
 * clock, waits out a hole, and stands still while the decoder restarts after
 * the seek across it, as Chrome's does. The glue StreamProcessor provides
 * between them is reproduced in `addTrack`'s handlers below, from
 * StreamProcessor's own with the stream processor override's hooks, and
 * Stream's end of the stream: the media source ends once every media type's
 * stream processor reports its buffering completed, and the element's `ended`
 * follows where the playhead gets to the end of what is buffered, or at once where
 * an internal seek puts it at the end of the media.
 *
 * Time is sinon's fake clock, shared by every session a test creates, so two
 * members played side-by-side can be compared request for request, to the
 * millisecond. Anything about a member's media that reaches its traffic
 * or its timing shows up as a difference.
 *
 * Video is played from one representation unless the plan overrides quality,
 * audio beside it where a member has audio. A source of several periods loads
 * each period once the one before has finished buffering, into the same
 * SourceBuffers, and goes on to it as StreamController does: where its
 * check every 200 ms finds the real playhead past the period's end, unless
 * DodgeHandler holds the end, or at DodgeHandler's PLAYBACK_ENDED. Seeks, ABR
 * switches (ABR is consulted but never switches), pruning, text, and
 * progressive plans are not simulated.
 */

import BufferController from '../../../src/streaming/controllers/BufferController.js';
import ScheduleController from '../../../src/streaming/controllers/ScheduleController.js';
import FragmentController from '../../../src/streaming/controllers/FragmentController.js';
import DodgeBufferControllerOverride from '../../../src/dodge/overrides/DodgeBufferControllerOverride.js';
import DodgeScheduleControllerOverride from '../../../src/dodge/overrides/DodgeScheduleControllerOverride.js';
import DodgeStreamProcessorOverride from '../../../src/dodge/overrides/DodgeStreamProcessorOverride.js';
import DodgeDashHandlerOverride from '../../../src/dodge/overrides/DodgeDashHandlerOverride.js';
import DodgeXHRLoaderOverride from '../../../src/dodge/overrides/DodgeXHRLoaderOverride.js';
import { DodgeHandler } from '../../../src/dodge/index.js';
import DodgeEvents from '../../../src/dodge/events/DodgeEvents.js';
import { readTrackTiming } from '../../../src/dodge/buffer/HoleCloser.js';
import FactoryMaker from '../../../src/core/FactoryMaker.js';
import Debug from '../../../src/core/Debug.js';
import EventBus from '../../../src/core/EventBus.js';
import Events from '../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../src/streaming/MediaPlayerEvents.js';
import Settings from '../../../src/core/Settings.js';
import URLUtils from '../../../src/streaming/utils/URLUtils.js';
import { HTTPRequest } from '../../../src/streaming/vo/metrics/HTTPRequest.js';
import ErrorHandlerMock from '../mocks/ErrorHandlerMock.js';
import TextControllerMock from '../mocks/TextControllerMock.js';
import MediaControllerMock from '../mocks/MediaControllerMock.js';
import AdapterMock from '../mocks/AdapterMock.js';
import { createDodgeContext } from './DodgeContexts.js';
import * as fmp4 from './Fmp4.js';

Events.extend(DodgeEvents);
Events.extend(MediaPlayerEvents);

// The media timescale of every simulated track.
export const TIMESCALE = 15360;

// ****************************************************************************
// MEDIA AND DEFENDED STREAMS
// ****************************************************************************

/**
 * One member's track: an init segment and, per segment, its frames.
 *
 * @param {Object} spec
 * @param {Array<Object>} spec.segments - Per segment `{ sizes, durations, tfdt, cts }`: frame sizes in bytes,
 *        frame durations in ticks of TIMESCALE, the decode time of its first frame in ticks, and composition
 *        offsets. tfdt defaults to the end of the segment before, so only a hole or an overlap needs one.
 * @returns {{init: Uint8Array, segments: Array<Uint8Array>}}
 */
export function buildMedia(spec) {
    const init = fmp4.init({ timescale: TIMESCALE });
    let next = 0;
    const segments = spec.segments.map((s) => {
        const tfdt = s.tfdt !== undefined ? s.tfdt : next;
        next = tfdt + s.durations.reduce((a, b) => a + b, 0);
        return fmp4.segment({ tfdt, durations: s.durations, sizes: s.sizes, cts: s.cts || null });
    });
    return { init, segments };
}

/**
 * Frames for a segment of `bytes` bytes and `seconds` seconds: 25 frames a
 * second, the first carrying what the frame count cannot divide evenly.
 * `reordered` gives it an open GOP's opening: the second frame decoded is the
 * first shown, a frame before the first frame decoded, so the segment shows a
 * frame late and the hole closer leaves the hole before it to a seek.
 */
export function frames(bytes, seconds, { reordered = false } = {}) {
    const count = Math.max(2, Math.round(seconds * 25));
    const ticks = Math.round(seconds * TIMESCALE);
    const tick = Math.floor(ticks / count);
    const durations = new Array(count).fill(tick);
    durations[0] = ticks - (count - 1) * tick;
    const cts = reordered ? durations.map((d, i) => (i === 0 ? 2 * tick : (i === 1 ? 0 : tick))) : null;
    // fmp4.segment's boxes around the frames: styp, moof with one traf and its
    // trun, and the mdat header.
    const overhead = fmp4.segment({ tfdt: 0, durations, sizes: new Array(count).fill(0), cts }).length;
    const payload = bytes - overhead;
    if (payload < count) {
        throw new Error('a segment of ' + bytes + ' bytes leaves no room for its frames');
    }
    const each = Math.floor(payload / count);
    const sizes = new Array(count).fill(each);
    sizes[0] = payload - (count - 1) * each;
    return reordered ? { sizes, durations, cts } : { sizes, durations };
}

/**
 * Extended manifests for the members of an anonymity set, built the easiest
 * ways a set can share its traffic.
 *
 * - `whole` (the default): at each segment index, every member sends the distinct
 *   sizes of the members' segments there, ascending. A member's own size carries
 *   its segment, whole, and every other size is padding; the group's last
 *   request carries the buffer directive.
 * 
 * - `pieces`: at each index, every member sends the same number of requests of one
 *   size, the largest segment there divided evenly into pieces no larger than
 *   the smallest; a member's segment takes as many as cover it, the last one
 *   overlapping the one before, and the rest are padding. Members alternate
 *   which come first, so a buffer directive can be real or padding.
 * 
 * - `early`: `pieces`, with each index's first request sent at the end of the
 *   burst before, where it releases the earlier segment alone (a selective
 *   buffer directive), as a plan that fetches ahead does.
 *
 * - `carry`: `whole`'s sizes laid out as `early`: each index's smallest size goes
 *   in the burst before, so the member whose segment that is has it whole a burst
 *   before its set-mates have theirs, as a plan that carries a member's next
 *   segments forward does.
 *
 * Padding cycles are on the member's largest segment, or on an alternate
 * representation's (`paddingFrom`). A member with fewer segments sends its
 * remaining cycle groups as trailing padding (`whole` only), so the shorter
 * title trails while the longer still plays. An index a member fetches from
 * an alternate representation (a quality override, `whole` only) enters the
 * cycle group's sizes at the alternate's size, and every member fetches that
 * alternate's init ahead of its own, so the prologue matches. Audio, where
 * the members have it, gets a stream of its own built the same way.
 *
 * @param {Array<Object>} members - `{ name, media, overrides, audio, paddingFrom }`:
 *        video media, overrides mapping an index to the alternate `{ id, media }`
 *        it is fetched from, audio media, and the alternate `{ id, media }` to
 *        take padding cycles from.
 * @param {Object} [options]
 * @param {string} [options.shape='whole'] - `whole`, `pieces`, `early` or `carry`.
 * @returns {Array<Object>} One extended manifest per member, in order.
 */
export function buildSetManifests(members, { shape = 'whole' } = {}) {
    const streams = members.map(() => []);
    _addStream(members.map((m) => ({
        name: m.name, media: m.media, overrides: m.overrides, paddingFrom: m.paddingFrom
    })), 'video', streams, shape);
    if (members.some((m) => m.audio)) {
        _addStream(members.map((m) => ({ name: m.name, media: m.audio })), 'audio', streams, shape);
    }
    return members.map((m, i) => ({
        start: { mpd: '<MPD/>', base_uri: 'https://origin.test/' + m.name + '/' },
        streams: streams[i]
    }));
}

/**
 * Extended manifests for members of a set whose source has more than one
 * period: each period's streams built as buildSetManifests builds them, every
 * entry naming its period (`period`), as for an MPD of several periods.
 *
 * @param {Array<Object>} members - `{ name, periods }`, each period `{ media, audio }`.
 * @param {Object} [options] - As buildSetManifests's.
 * @returns {Array<Object>} One extended manifest per member, in order.
 */
export function buildPeriodSetManifests(members, options = {}) {
    const streams = members.map(() => []);
    members[0].periods.forEach((_, p) => {
        const manifests = buildSetManifests(members.map((m) => ({
            name: m.name, media: m.periods[p].media, audio: m.periods[p].audio
        })), options);
        manifests.forEach((manifest, i) => manifest.streams.forEach((stream) => {
            streams[i].push(Object.assign({}, stream, { period: p }));
        }));
    });
    return members.map((m, i) => ({
        start: { mpd: '<MPD/>', base_uri: 'https://origin.test/' + m.name + '/' },
        streams: streams[i]
    }));
}

function _addStream(tracks, label, streams, shape) {
    const indexCount = Math.max(...tracks.map((t) => t.media.segments.length));
    const alternateIds = [];
    tracks.forEach((t) => Object.values(t.overrides || {}).forEach((a) => {
        if (alternateIds.indexOf(a.id) < 0) {
            alternateIds.push(a.id);
        }
    }));
    const initLength = tracks[0].media.init.length;
    tracks.forEach((t) => {
        if (t.media.init.length !== initLength) {
            throw new Error('members of a set need init segments of one size');
        }
        if (shape !== 'whole' && (t.media.segments.length !== indexCount || t.overrides)) {
            throw new Error('pieces are built for members of one length without quality overrides');
        }
    });

    function realSize(t, i) {
        const alternate = (t.overrides || {})[i];
        if (alternate) {
            return alternate.media.segments[i].length;
        }
        return i < t.media.segments.length ? t.media.segments[i].length : null;
    }

    tracks.forEach((t, member) => {
        const paddingSource = t.paddingFrom ? t.paddingFrom.media : t.media;
        const largest = paddingSource.segments.reduce((best, b, i, all) => (b.length > all[best].length ? i : best), 0);
        function paddingCycle(z) {
            if (z > paddingSource.segments[largest].length) {
                throw new Error(t.name + ' has no ' + label + ' segment for a padding cycle of ' + z + ' bytes');
            }
            const cycle = { index: largest, range: '0-' + (z - 1), padding: true };
            if (t.paddingFrom) {
                cycle.quality = t.paddingFrom.id;
            }
            return cycle;
        }

        // Each index's requests, in the member's order.
        const perIndex = [];
        for (let i = 0; i < indexCount; i++) {
            const sizes = tracks.map((other) => realSize(other, i)).filter((z) => z !== null);
            const own = realSize(t, i);
            if (shape === 'whole' || shape === 'carry') {
                const distinct = Array.from(new Set(sizes)).sort((a, b) => a - b);
                perIndex.push(distinct.map((z) => {
                    if (z !== own) {
                        return paddingCycle(z);
                    }
                    const cycle = { index: i, range: '0-' + (z - 1) };
                    if ((t.overrides || {})[i]) {
                        cycle.quality = t.overrides[i].id;
                    }
                    return cycle;
                }));
                continue;
            }
            const count = Math.ceil(Math.max(...sizes) / Math.min(...sizes));
            const piece = Math.ceil(Math.max(...sizes) / count);
            const reals = Math.ceil(own / piece);
            const real = [];
            for (let j = 0; j < reals; j++) {
                const first = j < reals - 1 ? j * piece : own - piece;
                real.push({ index: i, range: first + '-' + (first + piece - 1) });
            }
            const paddingCycles = [];
            for (let j = reals; j < count; j++) {
                paddingCycles.push(paddingCycle(piece));
            }
            perIndex.push(member % 2 ? paddingCycles.concat(real) : real.concat(paddingCycles));
        }

        const data = [];
        if (shape === 'early' || shape === 'carry') {
            data.push(perIndex[0][0]);
            for (let i = 0; i < indexCount; i++) {
                const rest = perIndex[i].slice(1);
                const next = i + 1 < indexCount ? [Object.assign({}, perIndex[i + 1][0])] : [];
                const burst = rest.concat(next).map((c) => Object.assign({}, c));
                if (burst.length === 0) {
                    // The last index's one request went out with the burst before, which then releases it too.
                    data[data.length - 1].buffer = true;
                    continue;
                }
                burst[burst.length - 1].buffer = i + 1 < indexCount ? [i] : true;
                data.push(...burst);
            }
        } else {
            perIndex.forEach((cycles) => {
                const burst = cycles.map((c) => Object.assign({}, c));
                burst[burst.length - 1].buffer = true;
                data.push(...burst);
            });
        }
        const init = alternateIds.map((id) => ({ range: '0-' + (initLength - 1), quality: id, buffer: true }))
            .concat([{ range: '0-' + (initLength - 1), buffer: true }]);
        streams[member].push({ label, init, data });
    });
}

// ****************************************************************************
// THE SIMULATED BROWSER
// ****************************************************************************

/**
 * A SourceBuffer that keeps buffered ranges from what is appended to it:
 * a media segment covers its frames' presentation times, read from its own
 * boxes, plus timestampOffset. It finishes each append after `appendLatencyMs(bytes)`
 * milliseconds of the fake clock, and each removal after `removeLatencyMs`, by default at once. Given the
 * session's `quotaSeconds`, it refuses a media segment that would take what it holds past that many seconds, as a
 * browser's throws QuotaExceededError when it is full.
 */
export class SimulatedSourceBuffer {
    constructor(session) {
        this._session = session;
        this._ranges = [];
        this._listeners = { updateend: [], error: [], abort: [] };
        this._timescale = TIMESCALE;
        this.updating = false;
        this.timestampOffset = 0;
        this.appendWindowStart = 0;
        this.appendWindowEnd = Infinity;
        this.mode = 'segments';
        this.operations = [];
    }

    get buffered() {
        const ranges = this._ranges.slice();
        return {
            length: ranges.length,
            start: (i) => ranges[i][0],
            end: (i) => ranges[i][1]
        };
    }

    addEventListener(type, listener) {
        (this._listeners[type] = this._listeners[type] || []).push(listener);
    }

    removeEventListener(type, listener) {
        const list = this._listeners[type] || [];
        const at = list.indexOf(listener);
        if (at >= 0) {
            list.splice(at, 1);
        }
    }

    appendBuffer(data) {
        const bytes = new Uint8Array(data instanceof ArrayBuffer ? data : data.buffer);
        const kind = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
        if (kind === 'ftyp') {
            const timing = readTrackTiming(bytes);
            this._timescale = timing ? timing.timescale : this._timescale;
            this.operations.push({ at: Date.now(), op: 'init', bytes: bytes.length });
        } else {
            const read = fmp4.read(bytes);
            const starts = read.pts.map((t) => t / this._timescale);
            const ends = read.pts.map((t, i) => (t + read.durations[i]) / this._timescale);
            const start = Math.min(...starts) + this.timestampOffset;
            const end = Math.max(...ends) + this.timestampOffset;
            const held = this._ranges.reduce((sum, [a, b]) => sum + (b - a), 0);
            if (this._session.quotaSeconds !== undefined && held + (end - start) > this._session.quotaSeconds) {
                this.operations.push({ at: Date.now(), op: 'quota', start, end });
                throw new DOMException('The SourceBuffer is full', 'QuotaExceededError');
            }
            this._add(Math.max(start, this.appendWindowStart), Math.min(end, this.appendWindowEnd));
            this.operations.push({ at: Date.now(), op: 'media', bytes: bytes.length, start, end });
        }
        this._finish(this._session.appendLatencyMs(bytes.length));
    }

    remove(start, end) {
        this._ranges = this._ranges.flatMap(([a, b]) => {
            const kept = [];
            if (a < start) {
                kept.push([a, Math.min(b, start)]);
            }
            if (b > end) {
                kept.push([Math.max(a, end), b]);
            }
            return kept;
        });
        this.operations.push({ at: Date.now(), op: 'remove', start, end });
        this._finish(this._session.removeLatencyMs);
    }

    changeType(type) {
        this.operations.push({ at: Date.now(), op: 'changeType', type });
    }

    abort() {
        this.operations.push({ at: Date.now(), op: 'abort' });
    }

    _add(start, end) {
        if (!(end > start)) {
            return;
        }
        const ranges = this._ranges.concat([[start, end]]).sort((x, y) => x[0] - y[0]);
        const merged = [];
        for (const range of ranges) {
            const last = merged[merged.length - 1];
            if (last && range[0] <= last[1] + 1e-9) {
                last[1] = Math.max(last[1], range[1]);
            } else {
                merged.push(range.slice());
            }
        }
        this._ranges = merged;
    }

    _finish(latencyMs) {
        this.updating = true;
        const end = () => {
            this.updating = false;
            (this._listeners.updateend || []).slice().forEach((listener) => listener({ type: 'updateend' }));
        };
        // A fake clock's zero-delay timer set during a tick fires a millisecond
        // later, so an operation that takes no time ends in a microtask.
        if (latencyMs > 0) {
            setTimeout(end, latencyMs);
        } else {
            Promise.resolve().then(end);
        }
    }
}

class SimulatedMediaSource {
    constructor(session, duration) {
        this._session = session;
        this.readyState = 'open';
        this._duration = duration;
        this.sourceBuffers = [];
    }

    get duration() {
        return this._duration;
    }

    // MediaSource's duration setter refuses where the media source is not open or a SourceBuffer updates, and below
    // the largest end of what is buffered.
    set duration(value) {
        if (this.readyState !== 'open' || this.sourceBuffers.some((b) => b.updating) || value < this._bufferedEnd()) {
            throw new DOMException('the duration cannot be set now', 'InvalidStateError');
        }
        this._duration = value;
    }

    _bufferedEnd() {
        return Math.max(0, ...this.sourceBuffers.map((b) => (b._ranges.length ?
            b._ranges[b._ranges.length - 1][1] : 0)));
    }

    addSourceBuffer() {
        const buffer = new SimulatedSourceBuffer(this._session);
        this.sourceBuffers.push(buffer);
        return buffer;
    }

    removeSourceBuffer(buffer) {
        this.sourceBuffers = this.sourceBuffers.filter((b) => b !== buffer);
    }

    // MediaSource.endOfStream(): the duration becomes the largest end of what is buffered.
    endOfStream() {
        this.readyState = 'ended';
        this._duration = this._bufferedEnd();
    }
}

/**
 * The real playhead, video.currentTime: it starts when every media type has
 * its first segment in, runs on the wall clock over what every media type has
 * buffered, stands where that ends, and at a hole up to smallGapLimit it waits
 * the hole's length (PLAY-1), seeks across, and stands `seekCostMs` while the
 * decoder restarts.
 */
class SimulatedPlayhead {
    constructor(session) {
        this._session = session;
        this.position = 0;
        this._wallMs = null;
        this._standUntilMs = -Infinity;
        this._pendingJump = null;
        this.seeks = [];
        // Wall time spent waiting for media, after playback started.
        this.starvedMs = 0;
    }

    start(nowMs) {
        this._wallMs = nowMs;
    }

    get isStarted() {
        return this._wallMs !== null;
    }

    getTime() {
        this._advance(Date.now());
        return this.position;
    }

    // A seek: the playhead goes to the target at once.
    seekTo(nowMs, position) {
        this._advance(nowMs);
        this.position = position;
        this._wallMs = nowMs;
        this._standUntilMs = -Infinity;
        this._pendingJump = null;
    }

    _advance(nowMs) {
        if (this._wallMs === null) {
            return;
        }
        let guard = 0;
        while (this._wallMs < nowMs && guard++ < 10000) {
            if (this._standUntilMs > this._wallMs) {
                const until = Math.min(this._standUntilMs, nowMs);
                this._wallMs = until;
                if (until === this._standUntilMs && this._pendingJump !== null) {
                    this.seeks.push({ at: until, from: this.position, to: this._pendingJump });
                    this.position = this._pendingJump;
                    this._pendingJump = null;
                    this._standUntilMs = until + this._session.seekCostMs;
                }
                continue;
            }
            const ranges = this._session.playableRanges();
            const current = ranges.find(([a, b]) => this.position >= a - 1e-9 && this.position < b - 1e-9);
            if (current) {
                const step = Math.min((nowMs - this._wallMs) / 1000, current[1] - this.position);
                this.position += step;
                this._wallMs += step * 1000;
                continue;
            }
            const gapLimit = this._session.settings.get().streaming.gaps.smallGapLimit;
            const next = ranges.find(([a]) => a > this.position + 1e-9);
            if (next && next[0] - this.position <= gapLimit) {
                // The gap controller waits the time the skipped media takes to
                // play, then seeks across.
                this._standUntilMs = this._wallMs + (next[0] - this.position) * 1000;
                this._pendingJump = next[0];
                continue;
            }
            // Nothing buffered at the playhead: it waits for media.
            this.starvedMs += nowMs - this._wallMs;
            this._wallMs = nowMs;
        }
    }
}

// ****************************************************************************
// THE SESSION
// ****************************************************************************

/**
 * One member's session.
 *
 * @param {Object} spec
 * @param {string} spec.name - The member, which names its URLs.
 * @param {Object} spec.media - Its video, from buildMedia.
 * @param {Object} [spec.audio] - Its audio, from buildMedia, played beside the video when given.
 * @param {Array<Object>} [spec.periods] - In place of `media` and `audio`, a source of several periods: per period
 *        `{ media, audio, duration }`, each period's media starting at 0, the period starting where the one before
 *        ends, and lasting `duration` seconds where the MPD declares more than the period's media.
 * @param {Object} spec.manifest - Its extended manifest: streams `video` and, with audio, `audio`, per period with
 *        `periods` (buildPeriodSetManifests).
 * @param {number} spec.segmentDuration - The nominal segment duration the MPD declares, in seconds.
 * @param {Object} [spec.settings] - Merged into the player's settings.
 * @param {number} [spec.bufferTarget=8] - The scheduler's buffer target, in seconds.
 * @param {number} [spec.latencyMs=20] - Time to the first response byte.
 * @param {number|function(number): number} [spec.bitsPerSecond=100e6] - The rate a response arrives at, or a function
 *        of the time its request goes out (`Date.now()`) giving it.
 * @param {function(number): boolean} [spec.isDown] - Whether the network is down when a request goes out: it fails
 *        after the latency, as HTTPLoader reports a request whose retries ran out.
 * @param {function(number): number} [spec.appendLatencyMs] - SourceBuffer time per append, from its bytes.
 * @param {number} [spec.seekCostMs=140] - How long the playhead stands after a seek across a hole.
 * @param {number} [spec.timeUpdateMs=250] - Interval of the element's timeupdate.
 * @param {number} [spec.timeUpdatePhaseMs=250] - When the first timeupdate fires after playback starts.
 * @param {Array<Object>} [spec.alternates] - Further video representations a quality override may name:
 *        `{ id, bandwidth, media }`.
 * @param {number} [spec.playAfterMs] - The page asks the element to play no sooner than this long after the session
 *        starts, as a page that does not autoplay.
 * @param {boolean} [spec.endsAtDuration] - The element ends where its playhead gets to the media source's duration,
 *        the media source open or not, as WebKit's does (HTMLMediaElement's ended playback; Safari's media backend
 *        pauses there), where Chrome's and Firefox's wait for the end of the stream.
 * @param {Object} [spec.managedMediaSource] - A ManagedMediaSource's streaming signal, as WebKit's: `{ lowSeconds,
 *        highSeconds }` (WebKit's settings default to 10 and 30).
 */
export function createSession(spec) {
    const context = createDodgeContext();
    Debug(context).getInstance();
    const eventBus = EventBus(context).getInstance();
    const settings = Settings(context).getInstance();
    settings.update({
        streaming: {
            // The settings a defended page runs with (POL-7, POL-8).
            cacheInitSegments: false,
            buffer: { longFormContentDurationThreshold: Infinity }
        },
        dodge: { scheduleWaitRandom: 0, paddingLengthRandom: 0 }
    });
    if (spec.settings) {
        settings.update(spec.settings);
    }

    const segmentDuration = spec.segmentDuration;
    // Each period's media, its place in the presentation, and its stream: StreamController's Stream, as far as the
    // simulation needs one.
    const isMultiPeriod = !!spec.periods;
    let presentationEnd = 0;
    const periods = (spec.periods || [{ media: spec.media, audio: spec.audio, alternates: spec.alternates }])
        .map((periodSpec, p, all) => {
            const periodDuration = periodSpec.duration !== undefined ? periodSpec.duration :
                Math.max(periodSpec.media.segments.length, periodSpec.audio ? periodSpec.audio.segments.length : 0) *
                segmentDuration;
            const state = {
                index: p, id: 'stream_' + p, spec: periodSpec, start: presentationEnd, duration: periodDuration,
                isLast: p === all.length - 1, tracks: {}, trackList: [], streamProcessors: [],
                // Loading has begun (_startPeriod); every media type's buffering has completed; the period has ended.
                isStarted: false, isFinished: false, isEndSignaled: false
            };
            presentationEnd += periodDuration;
            return state;
        });
    const duration = presentationEnd;
    periods.forEach((state) => {
        state.streamInfo = {
            id: state.id, index: state.index, start: state.start, duration: state.duration, isLast: state.isLast,
            manifestInfo: { isDynamic: false, duration }
        };
        state.period = { index: state.index, start: state.start, duration: state.duration };
    });
    let activePeriod = periods[0];
    const session = {
        name: spec.name,
        settings,
        eventBus,
        context,
        seekCostMs: spec.seekCostMs !== undefined ? spec.seekCostMs : 140,
        appendLatencyMs: spec.appendLatencyMs || (() => 0),
        removeLatencyMs: spec.removeLatencyMs || 0,
        // What a passive observer of this member sees, and what the player decided, per media type
        // where it matters.
        wire: [],
        levels: [],
        abrChecks: [],
        bufferStates: [],
        tracks: {},
        // When the media source was ended, and when the element's `ended` came (Date.now()), or null.
        endOfStreamAt: null,
        endedAt: null,
        // The seeks made through the playback controller: { at, from, to, internal }.
        internalSeeks: [],
        // Each end of a period before the last: { at, from, to, playhead }, the real playhead then.
        periodSwitches: [],
        // How many seconds of media the SourceBuffer holds at most, or undefined for no limit.
        quotaSeconds: spec.quotaSeconds
    };

    const playhead = new SimulatedPlayhead(session);
    const mediaSource = new SimulatedMediaSource(session, duration);
    const origin = new Map();

    function url(repId, segment, periodIndex = 0) {
        return 'https://origin.test/' + spec.name + '/' + (periodIndex ? 'p' + periodIndex + '/' : '') + repId + '/' +
            segment + '.m4s';
    }

    const playbackController = {
        getTime: () => playhead.getTime(),
        isPaused: () => !playhead.isStarted,
        isSeeking: () => false,
        getStreamController: () => ({
            getInitialPlayback: () => true,
            getAutoPlay: () => true,
            getActiveStreamInfo: () => activePeriod.streamInfo
        }),
        getLowLatencyModeEnabled: () => false,
        getPlaybackRate: () => 1,
        getIsDynamic: () => false,
        getTimeToStreamEnd: () => activePeriod.start + activePeriod.duration - playhead.getTime(),
        getStreamEndTime: () => activePeriod.start + activePeriod.duration,
        getTimeSinceStreamEnd: () => 0,
        getIsManifestUpdateInProgress: () => false,
        // Only an internal seek reaches here (the end of the plan, END-12), which dash.js does not take for a seek of
        // the viewer's; the element ends at once where it lands at the end of the media.
        seek: (time, stickToBuffered, internal) => {
            const from = playhead.getTime();
            playhead.seekTo(Date.now(), time);
            session.internalSeeks.push({ at: Date.now(), from, to: time, internal: !!internal,
                readyState: mediaSource.readyState });
            if (session.endOfStreamAt !== null && session.endedAt === null) {
                clearTimeout(endedTimer);
                _awaitEnded();
            }
        }
    };
    const mediaPlayerModel = {
        // MediaPlayerModel's, without low-latency mode.
        getScheduleTimeout: () => settings.get().streaming.scheduling.defaultTimeout,
        getBufferTimeDefaultUnadjusted: () => (spec.bufferTarget !== undefined ? spec.bufferTarget : 8)
    };

    // DodgeHandler reaches the controllers through the stream controller, as in the player.
    const streamController = {
        getActiveStreamProcessors: () => activePeriod.streamProcessors,
        getActiveStream: () => ({
            getStreamInfo: () => activePeriod.streamInfo,
            getHasFinishedBuffering: () => (activePeriod.isLast ? session.endOfStreamAt !== null : activePeriod.isFinished)
        }),
        getStreamById: (id) => {
            const state = periods.find((s) => s.id === id);
            return state ? { getStreamProcessors: () => state.streamProcessors } : null;
        },
        getIsStreamSwitchInProgress: () => false
    };
    const handler = DodgeHandler(context).create({
        eventBus,
        events: Events,
        settings,
        streamController,
        mediaPlayer: {
            getDebug: () => Debug(context).getInstance(),
            extend: () => {},
            isTextEnabled: () => true,
            updateSettings: (s) => settings.update(s),
            // The element's buffered ranges are what every media type has buffered.
            getVideoElement: () => {
                const playable = session.playableRanges();
                return {
                    buffered: { length: playable.length, start: (i) => playable[i][0], end: (i) => playable[i][1] }
                };
            }
        }
    });
    context._dodgeHandler = handler;

    FactoryMaker.extend('BufferController', DodgeBufferControllerOverride, true, context);
    FactoryMaker.extend('ScheduleController', DodgeScheduleControllerOverride, true, context);

    // DashMetrics keeps one level per media type, the one a stream reported last (StreamController records every
    // BUFFER_LEVEL_UPDATED), which a period that loads while the one before it plays reports too.
    const lastLevels = {};
    const dashMetrics = {
        getCurrentBufferLevel: (type) => (lastLevels[type] !== undefined ? lastLevels[type] :
            (activePeriod.tracks[type] ? activePeriod.tracks[type].bufferController.getBufferLevel() : 0)),
        getCurrentSchedulingInfo: () => null,
        updatePlayListTraceMetrics: () => {}
    };

    // ------------------------------------------------------------------------
    // The network: one request at a time per media type as the plan sends them
    // ------------------------------------------------------------------------

    const loader = DodgeXHRLoaderOverride.call({
        context,
        parent: { load: (commonMediaRequest) => _deliver(commonMediaRequest) }
    });

    function _send(request) {
        const query = Object.keys(request.queryParams || {})
            .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(request.queryParams[k])).join('&');
        const headers = request.range ? { Range: 'bytes=' + request.range } : {};
        loader.load({ url: request.url + (query ? '?' + query : ''), method: 'GET', headers,
            customData: { request } }, {});
    }

    function _deliver(commonMediaRequest) {
        const request = commonMediaRequest.customData.request;
        const resource = origin.get(request.url);
        const isDown = typeof spec.isDown === 'function' && spec.isDown(Date.now());
        let body;
        if (!resource || isDown) {
            body = null;
        } else if (request.range) {
            const [first, last] = String(request.range).split('-').map((t) => parseInt(t, 10));
            body = resource.slice(first, last + 1);
        } else {
            body = resource.slice();
        }
        // Approximately what HTTP/1.1 puts on the wire for the request, as the padding measures it.
        let wireSize = commonMediaRequest.url.length;
        Object.keys(commonMediaRequest.headers).forEach((k) => {
            wireSize += k.length + String(commonMediaRequest.headers[k]).length + 4;
        });
        const record = {
            at: Date.now(),
            streamId: request.representation.mediaInfo.streamInfo.id,
            mediaType: request.mediaType,
            kind: request.type === HTTPRequest.INIT_SEGMENT_TYPE ? 'init' : 'media',
            wireSize,
            responseBytes: body ? body.length : 0,
            padding: !!request.padding,
            buffer: request.buffer,
            index: request.index,
            representation: request.representation.id,
            trail: !!request.trail,
            cyclePosition: request.cyclePosition,
            failed: !body
        };
        session.wire.push(record);
        const bitsPerSecond = typeof spec.bitsPerSecond === 'function' ? spec.bitsPerSecond(record.at) :
            spec.bitsPerSecond || 100e6;
        const transferMs = body ? (body.length * 8 / bitsPerSecond) * 1000 : 0;
        setTimeout(() => {
            record.done = Date.now();
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED,
                { request, response: body ? body.buffer : null, error: body ? undefined : { message: '404' },
                    sender: fragmentModelSender },
                { streamId: record.streamId, mediaType: request.mediaType });
        }, (spec.latencyMs !== undefined ? spec.latencyMs : 20) + transferMs);
    }
    const fragmentModelSender = {};

    // ------------------------------------------------------------------------
    // One media type: classes, and what StreamProcessor does between them
    // ------------------------------------------------------------------------

    function addTrack(state, type, media, alternates, codecs, bandwidth) {
        const streamInfo = state.streamInfo;
        const mediaInfo = {
            id: type, index: 0, type, streamInfo, codec: type + '/mp4;codecs="' + codecs + '"',
            mimeType: type + '/mp4', isText: false, isFragmented: true
        };
        function representation(id, index, repBandwidth) {
            return {
                id, index, bandwidth: repBandwidth, mediaInfo, mimeType: type + '/mp4', codecs,
                segmentInfoType: 'SegmentTemplate', segmentDuration, timescale: TIMESCALE, range: null, path: '',
                // As dash.js's RepresentationController sets it: the audio scheduler's buffer target is at least
                // one segment (ScheduleController._getBufferTargetForAudio).
                fragmentDuration: segmentDuration,
                initialization: url(id, 'init', state.index), availabilityTimeComplete: true,
                adaptation: { index: 0, period: state.period },
                // Where the period's media goes in the SourceBuffer (BufferController.updateBufferTimestampOffset):
                // each period's media starts at 0.
                mseTimeOffset: isMultiPeriod ? state.start : undefined
            };
        }
        const rep = representation(type, 0, bandwidth);
        const alternateReps = (alternates || []).map((a, i) => Object.assign(representation(a.id, i + 1, a.bandwidth),
            { _media: a.media }));
        const representations = [rep].concat(alternateReps);
        function publish(r, m) {
            origin.set(r.initialization, m.init);
            m.segments.forEach((bytes, i) => origin.set(url(r.id, i, state.index), bytes));
        }
        publish(rep, media);
        alternateReps.forEach((a) => publish(a, a._media));

        const segmentsController = {
            getSegmentByIndex: (r, index) => {
                const m = r === rep ? media : r._media;
                if (!m || index < 0 || index >= m.segments.length) {
                    return null;
                }
                return {
                    index, media: url(r.id, index, state.index), mediaUrl: url(r.id, index, state.index),
                    presentationStartTime: state.start + index * segmentDuration, duration: segmentDuration,
                    representation: r,
                    replacementNumber: index, replacementTime: 0, mediaRange: null, availabilityStartTime: 0,
                    availabilityEndTime: Infinity, wallStartTime: 0, mediaStartTime: index * segmentDuration
                };
            },
            getSegmentByTime: (r, time) => segmentsController.getSegmentByIndex(r,
                Math.floor((time - state.start) / segmentDuration))
        };
        const dashHandler = DodgeDashHandlerOverride.call({
            context,
            parent: {
                initialize: () => {},
                reset: () => {},
                getStreamInfo: () => streamInfo,
                getType: () => type,
                getStreamId: () => state.id
            },
            factory: {}
        }, {
            adapter: { getVoRepresentations: () => representations },
            eventBus,
            events: Events,
            debug: Debug(context).getInstance(),
            settings,
            urlUtils: URLUtils(context).getInstance(),
            segmentsController,
            baseURLController: { resolve: () => ({ url: '', serviceLocation: '' }) },
            timelineConverter: {
                calcAvailabilityStartTimeFromPresentationTime: () => 0,
                calcAvailabilityEndTimeFromPresentationTime: () => Infinity
            },
            playbackController
        });

        const representationController = {
            getCurrentRepresentation: () => rep,
            getCurrentCompositeRepresentation: () => rep
        };
        const abrController = {
            handlePendingManualQualitySwitch: () => false,
            isPlayingAtTopQuality: () => false,
            checkPlaybackQuality: () => {
                session.abrChecks.push({ at: Date.now(), type, level: track.bufferController.getBufferLevel() });
                return false;
            }
        };
        const bufferController = BufferController(context).create({
            streamInfo,
            type,
            dashHandler,
            capabilities: { supportsChangeType: () => true },
            playbackController,
            dashMetrics,
            errHandler: new ErrorHandlerMock(),
            mediaController: new MediaControllerMock(),
            adapter: new AdapterMock(),
            textController: new TextControllerMock(),
            abrController,
            representationController,
            mediaPlayerModel,
            // What getClearRanges asks for the request at the playhead, to keep its segment whole: none here, so the
            // background pruning keeps bufferToKeep behind the playhead.
            fragmentModel: { getRequests: () => [] },
            settings
        });
        const scheduleController = ScheduleController(context).create({
            streamInfo,
            type,
            dashHandler,
            dashMetrics,
            mediaPlayerModel,
            textController: new TextControllerMock(),
            playbackController,
            representationController,
            abrController,
            bufferController,
            fragmentModel: { getRequests: () => [] },
            settings
        });
        const fragmentController = FragmentController(context).create({
            streamInfo,
            dashMetrics,
            mediaPlayerModel,
            errHandler: new ErrorHandlerMock(),
            settings
        });

        let bufferingTime = 0;
        // EventBus filters by the scope's stream and type, as it does for StreamProcessor.
        const scope = { getStreamId: () => state.id, getType: () => type };
        const glue = {
            // StreamProcessor._onInitFragmentNeeded, with the override's _appendInitSegmentFromCache and
            // _beforeSegmentRequest
            initNeeded(e) {
                if (!e.sender) {
                    return;
                }
                dashHandler.updateDefendedStreamInfo(rep);
                const hasMoreInitCycles = dashHandler.getIsDefended() && dashHandler.getRemainingInitCycles() > 0;
                if (hasMoreInitCycles || !bufferController.appendInitSegmentFromCache(e.representationId)) {
                    const request = dashHandler.getInitRequest(mediaInfo, rep);
                    if (request) {
                        _send(request);
                    } else {
                        scheduleController.setInitSegmentRequired(true);
                        scheduleController.startScheduleTimer(mediaPlayerModel.getScheduleTimeout());
                    }
                } else if (dashHandler.getIsDefended()) {
                    scheduleController.setLastInitializedRepresentationId(e.representationId);
                    scheduleController.startScheduleTimer(0);
                }
            },
            // StreamProcessor._onMediaFragmentNeeded and _noMediaRequestGenerated, with the override's
            // _beforeSegmentRequest and _shouldWaitForPruning: no request while the buffer is being pruned
            // (StreamProcessor._noValidRequest).
            mediaNeeded() {
                const shouldWaitForPruning = streamProcessorOverride._shouldWaitForPruning ||
                    (() => bufferController.getIsPruningInProgress());
                if (shouldWaitForPruning()) {
                    scheduleController.startScheduleTimer(mediaPlayerModel.getScheduleTimeout());
                    return;
                }
                dashHandler.updateDefendedStreamInfo(rep);
                const request = dashHandler.getNextSegmentRequest(mediaInfo, rep);
                if (request) {
                    if (!isNaN(request.startTime + request.duration)) {
                        bufferingTime = request.startTime + request.duration;
                    }
                    _send(request);
                    return;
                }
                if (dashHandler.isLastSegmentRequested(rep, bufferingTime)) {
                    bufferController.segmentRequestingCompleted(dashHandler.getCurrentIndex());
                    scheduleController.clearScheduleTimer();
                    return;
                }
                scheduleController.startScheduleTimer(mediaPlayerModel.getScheduleTimeout());
            },
            // StreamProcessor._onBytesAppended: a defended stream's timer is re-armed at each response, not here
            // (the override's _isScheduledByResponses).
            bytesAppended(e) {
                if (e.segmentType === HTTPRequest.INIT_SEGMENT_TYPE) {
                    scheduleController.setLastInitializedRepresentationId(e.representationId);
                }
                if (!dashHandler.getIsDefended()) {
                    scheduleController.startScheduleTimer(0);
                }
                _maybeStartPlayback();
            },
            levelUpdated(e) {
                lastLevels[type] = e.bufferLevel;
                session.levels.push({ at: Date.now(), type, level: e.bufferLevel });
                _maybeRequestPlay();
            },
            stateChanged(e) {
                session.bufferStates.push({ at: Date.now(), type, state: e.state, playheadState: e.playheadState });
            }
        };
        eventBus.on(Events.INIT_FRAGMENT_NEEDED, glue.initNeeded, scope);
        eventBus.on(Events.MEDIA_FRAGMENT_NEEDED, glue.mediaNeeded, scope);
        eventBus.on(Events.BYTES_APPENDED_END_FRAGMENT, glue.bytesAppended, scope);
        eventBus.on(Events.BUFFER_LEVEL_UPDATED, glue.levelUpdated, scope);
        eventBus.on(Events.BUFFER_LEVEL_STATE_CHANGED, glue.stateChanged, scope);

        const track = {
            type, mediaInfo, rep, dashHandler, bufferController, scheduleController, fragmentController,
            sourceBuffer: null,
            isStopped: false,
            // With `keepBuffers`, Stream.deactivate(true) at the end of a period: the next period takes the
            // SourceBuffer on.
            stop(keepBuffers = false) {
                if (track.isStopped) {
                    return;
                }
                track.isStopped = true;
                scheduleController.reset();
                bufferController.reset(false, keepBuffers);
                fragmentController.reset();
                eventBus.off(Events.INIT_FRAGMENT_NEEDED, glue.initNeeded, scope);
                eventBus.off(Events.MEDIA_FRAGMENT_NEEDED, glue.mediaNeeded, scope);
                eventBus.off(Events.BYTES_APPENDED_END_FRAGMENT, glue.bytesAppended, scope);
                eventBus.off(Events.BUFFER_LEVEL_UPDATED, glue.levelUpdated, scope);
                eventBus.off(Events.BUFFER_LEVEL_STATE_CHANGED, glue.stateChanged, scope);
            }
        };
        // StreamProcessor.isBufferingCompleted, which Stream asks before it ends the media source, merged with the
        // override's as FactoryMaker merges them: the override's where it has one.
        const streamProcessor = {
            isBufferingCompleted: () => bufferController.getIsBufferingCompleted(),
            getBufferController: () => bufferController,
            getDashHandler: () => dashHandler,
            getType: () => type
        };
        const streamProcessorOverride = DodgeStreamProcessorOverride.call({ context, parent: streamProcessor });
        const isBufferingCompleted = streamProcessorOverride.isBufferingCompleted || streamProcessor.isBufferingCompleted;
        state.streamProcessors.push({
            getType: () => type,
            getScheduleController: () => scheduleController,
            getBufferController: () => bufferController,
            getDashHandler: () => dashHandler,
            isBufferingCompleted
        });
        state.tracks[type] = track;
        state.trackList.push(track);
        return track;
    }

    periods.forEach((state) => {
        addTrack(state, 'video', state.spec.media, state.spec.alternates, 'avc1.64001f', 4000000);
        if (state.spec.audio) {
            addTrack(state, 'audio', state.spec.audio, null, 'mp4a.40.2', 128000);
        }
    });
    session.tracks = periods[0].tracks;
    // The first period's: a later period's take its SourceBuffers on.
    const tracks = periods[0].trackList;

    // ------------------------------------------------------------------------
    // Playback
    // ------------------------------------------------------------------------

    // What the element can play: what every media type has buffered.
    session.playableRanges = function () {
        let ranges = null;
        tracks.forEach((t) => {
            const own = t.sourceBuffer ? t.sourceBuffer._ranges : [];
            if (ranges === null) {
                ranges = own.map((r) => r.slice());
                return;
            }
            const both = [];
            ranges.forEach(([a, b]) => own.forEach(([c, d]) => {
                const start = Math.max(a, c);
                const end = Math.min(b, d);
                if (end > start) {
                    both.push([start, end]);
                }
            }));
            ranges = both;
        });
        return ranges || [];
    };

    // Stream._onBufferingCompleted, at each BUFFERING_COMPLETED of a media type: once every media type reports its
    // buffering completed, Stream fires STREAM_BUFFERING_COMPLETED, which DodgeHandler hears first, and
    // StreamController ends the media source where it is open. The element then ends where the playhead
    // gets to the end of what is buffered.
    // A period before the last instead has the next period load, into the same SourceBuffers, as
    // StreamController._checkIfPrebufferingCanStart has it.
    let endedTimer = null;
    function _onBufferingCompleted(state) {
        if (!state.streamProcessors.every((sp) => sp.isBufferingCompleted())) {
            return;
        }
        if (!state.isLast) {
            if (!state.isFinished) {
                state.isFinished = true;
                _startPeriod(periods[state.index + 1], state);
            }
            return;
        }
        eventBus.trigger(Events.STREAM_BUFFERING_COMPLETED, { streamInfo: state.streamInfo },
            { streamInfo: state.streamInfo });
        // MediaSourceController.signalEndOfStream: an open media source whose SourceBuffers are idle and hold media.
        if (mediaSource.readyState !== 'open' ||
                !mediaSource.sourceBuffers.every((b) => !b.updating && b._ranges.length > 0)) {
            return;
        }
        session.endOfStreamAt = Date.now();
        mediaSource.endOfStream();
        _awaitEnded();
    }
    function _awaitEnded() {
        if (session.endedAt !== null) {
            return;
        }
        const ranges = session.playableRanges();
        const endInSeconds = ranges.length ? ranges[ranges.length - 1][1] : 0;
        const leftInSeconds = playhead.isStarted ? endInSeconds - playhead.getTime() : NaN;
        if (leftInSeconds <= 1e-6) {
            session.endedAt = Date.now();
            endedTimer = null;
            return;
        }
        // Looked at again once the playhead could be there; a hole on the way makes it wait longer.
        endedTimer = setTimeout(_awaitEnded, isNaN(leftInSeconds) ? 250 : Math.max(1, Math.ceil(leftInSeconds * 1000)));
    }
    // WebKit's element (spec.endsAtDuration) ends where its playhead gets to the media source's duration, whatever
    // the media source's state; looked at again once the playhead could be there, as `_awaitEnded` looks.
    let durationTimer = null;
    function _watchDuration() {
        durationTimer = null;
        if (session.endedAt !== null) {
            return;
        }
        const leftInSeconds = mediaSource.duration - playhead.getTime();
        if (leftInSeconds <= 1e-6) {
            session.endedAt = Date.now();
            return;
        }
        durationTimer = setTimeout(_watchDuration, Math.max(1, Math.min(250, Math.ceil(leftInSeconds * 1000))));
    }
    periods.forEach((state) => {
        state.scope = { getStreamId: () => state.id };
        state.onBufferingCompleted = () => _onBufferingCompleted(state);
        eventBus.on(Events.BUFFERING_COMPLETED, state.onBufferingCompleted, state.scope);
    });

    // StreamController's check every 200 ms (_startPlaybackEndedTimerInterval, _isPlaybackEndReached), for a period
    // before the last: it ends where the real playhead is at or past the period's end, unless DodgeHandler holds
    // the end. The last period's end is the element's (`_awaitEnded`).
    let periodCheckTimer = null;
    function _checkPeriodEnd() {
        periodCheckTimer = setTimeout(_checkPeriodEnd, 200);
        if (handler.holdsPlaybackEnd() || activePeriod.isLast || !playhead.isStarted) {
            return;
        }
        if (playhead.getTime() >= activePeriod.start + activePeriod.duration - 1e-9) {
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_ENDED, { isLast: false });
        }
    }

    // StreamController._onPlaybackEnded and _switchStream, buffers kept: the next period becomes the active one,
    // and the one before it stops, leaving what it buffered to play out.
    const switchScope = {};
    function _onPlaybackEnded(e) {
        if (!e || e.isLast !== false || activePeriod.isLast || activePeriod.isEndSignaled) {
            return;
        }
        const from = activePeriod;
        const to = periods[from.index + 1];
        from.isEndSignaled = true;
        session.periodSwitches.push({ at: Date.now(), from: from.id, to: to.id, playhead: playhead.getTime() });
        if (!to.isStarted) {
            _startPeriod(to, from);
        }
        from.trackList.forEach((t) => t.stop(true));
        activePeriod = to;
        eventBus.trigger(MediaPlayerEvents.PERIOD_SWITCH_COMPLETED, { toStreamInfo: to.streamInfo });
    }

    // Stream.activate, or startPreloading for a period after the first, with the period before's SourceBuffers.
    function _startPeriod(state, previous) {
        const previousSinks = new Map();
        if (previous) {
            previous.trackList.forEach((t) => previousSinks.set(t.type, t.bufferController.getBuffer()));
        }
        state.isStarted = true;
        return Promise.all(state.trackList.map((t) => {
            t.bufferController.initialize(mediaSource);
            t.scheduleController.initialize(state.trackList.length > 1);
            return t.bufferController.createBufferSink(t.mediaInfo, previousSinks).then((sink) => {
                t.sourceBuffer = sink.getBuffer();
                t.dashHandler.updateDefendedStreamInfo(t.rep);
            });
        })).then(() => {
            state.trackList.forEach((t) => t.scheduleController.startScheduleTimer(0));
        });
    }

    let timeUpdateTimer = null;
    let wallclockTimer = null;
    let isPlayRequested = false;
    let isPlayStarted = false;
    // StreamController._onBufferLevelUpdated: dash.js asks the element to play at a level report once every media
    // type's level has reached the start level (`streaming.buffer.initialBufferLevel`), at the first one when none
    // is set, and the element's `play` (PLAYBACK_STARTED) follows as a task.
    let startedAt = NaN;
    function _maybeRequestPlay() {
        if (isPlayRequested) {
            return;
        }
        const playAt = startedAt + (spec.playAfterMs || 0);
        if (Date.now() < playAt) {
            setTimeout(_maybeRequestPlay, playAt - Date.now());
            return;
        }
        const startLevel = settings.get().streaming.buffer.initialBufferLevel;
        const levels = Object.values(session.tracks).map((t) => t.bufferController.getBufferLevel());
        if (!isNaN(startLevel) && !(startLevel <= Math.min(...levels))) {
            return;
        }
        isPlayRequested = true;
        setTimeout(() => {
            isPlayStarted = true;
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_STARTED, { startTime: 0 });
            _maybeStartPlayback();
        }, 0);
    }

    // The element plays (PLAYBACK_PLAYING) once it has been asked to and every media type has its first segment in.
    // A ManagedMediaSource, as WebKit's (ManagedMediaSource::monitorSourceBuffers): after each append and whenever
    // the element reports its time, it asks for no more data (endstreaming) once the next `highSeconds` from the
    // playhead are buffered, and for more (startstreaming) once the next `lowSeconds` are not, from the ranges
    // every media type has buffered. dash.js's ScheduleController hears both from MediaSourceController.
    let isStreaming = true;
    const streamingScope = {};
    function _monitorStreaming() {
        const thresholds = spec.managedMediaSource;
        const time = playhead.isStarted ? playhead.getTime() : 0;
        const isBuffered = (end) => session.playableRanges().some(([start, rangeEnd]) =>
            start <= time + 1e-9 && rangeEnd >= end - 1e-9);
        if (!isStreaming) {
            if (!isBuffered(time + thresholds.lowSeconds)) {
                isStreaming = true;
                session.streamingSignals.push({ at: Date.now(), streaming: true });
                eventBus.trigger(MediaPlayerEvents.MANAGED_MEDIA_SOURCE_START_STREAMING);
            }
        } else if (isBuffered(time + thresholds.highSeconds)) {
            isStreaming = false;
            session.streamingSignals.push({ at: Date.now(), streaming: false });
            eventBus.trigger(MediaPlayerEvents.MANAGED_MEDIA_SOURCE_END_STREAMING);
        }
    }
    session.streamingSignals = [];

    function _maybeStartPlayback() {
        if (!isPlayStarted || playhead.isStarted ||
                !tracks.every((t) => t.sourceBuffer && t.sourceBuffer._ranges.length > 0)) {
            return;
        }
        playhead.start(Date.now());
        eventBus.trigger(MediaPlayerEvents.PLAYBACK_PLAYING, { playingTime: 0 });
        const every = spec.timeUpdateMs || 250;
        const tick = () => {
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_TIME_UPDATED, { time: playhead.getTime() });
            if (spec.managedMediaSource) {
                _monitorStreaming();
            }
            timeUpdateTimer = setTimeout(tick, every);
        };
        timeUpdateTimer = setTimeout(tick, spec.timeUpdatePhaseMs || every);
        if (spec.endsAtDuration) {
            _watchDuration();
        }
        // PlaybackController's wallclock, from which BufferController prunes the media behind the playhead every
        // bufferPruningInterval (BufferController._onWallclockTimeUpdated).
        const wallclockEvery = settings.get().streaming.wallclockTimeUpdateInterval;
        const wallclockTick = () => {
            eventBus.trigger(Events.WALLCLOCK_TIME_UPDATED, { isDynamic: false, time: new Date() });
            wallclockTimer = setTimeout(wallclockTick, wallclockEvery);
        };
        wallclockTimer = setTimeout(wallclockTick, wallclockEvery);
    }

    /**
     * Load the extended manifest and start scheduling. Resolves once the
     * SourceBuffers exist.
     */
    session.start = function () {
        startedAt = Date.now();
        handler.registerEvents();
        if (spec.managedMediaSource) {
            eventBus.on(Events.BYTES_APPENDED_END_FRAGMENT, _monitorStreaming, streamingScope);
        }
        const loaded = handler.tryProcessExtendedManifest(JSON.stringify(spec.manifest), url('mpd', 'manifest'));
        if (!loaded) {
            throw new Error('the extended manifest was refused');
        }
        if (isMultiPeriod) {
            eventBus.on(MediaPlayerEvents.PLAYBACK_ENDED, _onPlaybackEnded, switchScope);
            _checkPeriodEnd();
        }
        return _startPeriod(periods[0], null);
    };

    session.stop = function () {
        clearTimeout(timeUpdateTimer);
        clearTimeout(wallclockTimer);
        clearTimeout(endedTimer);
        clearTimeout(durationTimer);
        clearTimeout(periodCheckTimer);
        eventBus.off(MediaPlayerEvents.PLAYBACK_ENDED, _onPlaybackEnded, switchScope);
        eventBus.off(Events.BYTES_APPENDED_END_FRAGMENT, _monitorStreaming, streamingScope);
        periods.forEach((state) => {
            eventBus.off(Events.BUFFERING_COMPLETED, state.onBufferingCompleted, state.scope);
            state.trackList.forEach((t) => t.stop());
        });
        handler.reset();
    };

    // The video track's pieces, which most tests look at.
    Object.defineProperty(session, 'sourceBuffer', { get: () => session.tracks.video.sourceBuffer });
    session.playhead = playhead;
    session.handler = handler;
    session.dashHandler = session.tracks.video.dashHandler;
    session.bufferController = session.tracks.video.bufferController;
    session.scheduleController = session.tracks.video.scheduleController;
    session.streamController = streamController;
    return session;
}
