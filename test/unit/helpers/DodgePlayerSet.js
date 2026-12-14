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
 * Members of an anonymity set played side by side through dash.js's own player.
 *
 * Unlike DodgeSession, which runs the buffer and schedule controllers and
 * reproduces what StreamProcessor does between them, this runs MediaPlayer
 * itself with the Dodge module loaded as a page loads it: every controller is
 * dash.js's, ABR, gap handling, seeks and the end of the stream included. What
 * a browser and a server would do is simulated, on sinon's fake clock, which
 * every member shares:
 *
 * - a video element whose playhead plays what every SourceBuffer holds at it,
 *   waits where that runs out (a hole too, which dash.js's gap controller then
 *   seeks across), completes a seek once media is at its target, and fires the
 *   events a browser fires;
 * - a MediaSource and its SourceBuffers, which place each segment at the times
 *   its own boxes give (DodgeSession's SourceBuffer);
 * - an XMLHttpRequest that answers each request from the member's own files
 *   after a latency and a transfer time set by the response's size and the
 *   rate the network has when the request goes out, the same rate for every
 *   member.
 *
 * Members, plans, rates and a viewer's actions are drawn from a seed
 * (drawSet), and every member must send the same requests at the same moments.
 * Anything about a member's own media that reaches its traffic shows up as a
 * difference.
 */

import MediaPlayer from '../../../src/streaming/MediaPlayer.js';
import PlaybackController from '../../../src/streaming/controllers/PlaybackController.js';
import FactoryMaker from '../../../src/core/FactoryMaker.js';
import Debug from '../../../src/core/Debug.js';
import EventBus from '../../../src/core/EventBus.js';
import Events from '../../../src/core/events/Events.js';
import DodgeEvents from '../../../src/dodge/events/DodgeEvents.js';
import '../../../src/dodge/index.js';
import { SimulatedSourceBuffer, buildMedia, buildSetManifests, frames } from './DodgeSession.js';

// The player adds the module's events when it finds the module (MediaPlayer); the harness listens before that.
Events.extend(DodgeEvents);

// ****************************************************************************
// SEEDED DRAWS
// ****************************************************************************

/**
 * A deterministic random source (mulberry32).
 *
 * @param {number} seed
 * @returns {{next: function(): number, int: function(number, number): number, pick: function(Array): *,
 *          chance: function(number): boolean}}
 */
export function createRandom(seed) {
    let state = seed >>> 0;
    function next() {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    return {
        next,
        // An integer from lo to hi, both included.
        int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
        pick: (list) => list[Math.floor(next() * list.length)],
        chance: (p) => next() < p
    };
}

// ****************************************************************************
// THE SIMULATED BROWSER
// ****************************************************************************

// How often the element's playhead looks at what is buffered.
const TICK_MS = 5;
// Media ahead of the playhead for HAVE_FUTURE_DATA and HAVE_ENOUGH_DATA.
const FUTURE_SECONDS = 0.1;
const ENOUGH_SECONDS = 1;
// The time from media at a seek's target to `seeked`, and how long the playhead then stands while the decoder
// restarts, as Chrome's does after a seek across a hole (about 0.14 s).
const SEEK_DECODE_MS = 10;
const DECODER_RESTART_MS = 140;
// The element's `timeupdate` interval while it plays.
const TIME_UPDATE_MS = 250;
const EPSILON = 1e-6;

// Object URLs of media sources, as URL.createObjectURL gives them.
const objectUrls = new Map();
let objectUrlCount = 0;

function timeRanges(list) {
    return { length: list.length, start: (i) => list[i][0], end: (i) => list[i][1] };
}

function intersect(a, b) {
    const out = [];
    for (const [s1, e1] of a) {
        for (const [s2, e2] of b) {
            const s = Math.max(s1, s2);
            const e = Math.min(e1, e2);
            if (e > s + EPSILON) {
                out.push([s, e]);
            }
        }
    }
    return out.sort((x, y) => x[0] - y[0]);
}

class SimMediaSource extends EventTarget {
    static isTypeSupported() {
        return true;
    }

    constructor() {
        super();
        this.readyState = 'closed';
        this._duration = NaN;
        this.sourceBuffers = [];
        this.activeSourceBuffers = this.sourceBuffers;
        // Set by the page's member: what an append costs, and where its operations go.
        this._member = null;
    }

    get duration() {
        return this._duration;
    }

    // Refused where the media source is not open or a SourceBuffer updates, and below what is buffered.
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

    _open() {
        if (this.readyState !== 'open') {
            this.readyState = 'open';
            this.dispatchEvent(new Event('sourceopen'));
        }
    }

    addSourceBuffer() {
        const member = this._member;
        const buffer = new SimulatedSourceBuffer({
            appendLatencyMs: (bytes) => member.appendLatencyMs(bytes),
            removeLatencyMs: member.removeLatencyMs,
            quotaSeconds: undefined
        });
        // An append or a removal to an ended media source opens it again (MSE's "open" step).
        const append = buffer.appendBuffer.bind(buffer);
        const remove = buffer.remove.bind(buffer);
        buffer.appendBuffer = (data) => {
            this._reopen();
            append(data);
        };
        buffer.remove = (start, end) => {
            this._reopen();
            remove(start, end);
        };
        this.sourceBuffers.push(buffer);
        return buffer;
    }

    _reopen() {
        if (this.readyState === 'ended') {
            this.readyState = 'open';
            this.dispatchEvent(new Event('sourceopen'));
        }
    }

    removeSourceBuffer(buffer) {
        const at = this.sourceBuffers.indexOf(buffer);
        if (at >= 0) {
            this.sourceBuffers.splice(at, 1);
        }
    }

    // The duration becomes the largest end of what is buffered.
    endOfStream() {
        this.readyState = 'ended';
        this._duration = this._bufferedEnd();
        this.dispatchEvent(new Event('sourceended'));
    }

    setLiveSeekableRange() {
    }

    clearLiveSeekableRange() {
    }
}

/**
 * The video element. Its playhead plays where every SourceBuffer has media,
 * waits where one runs out (at a hole, until dash.js's gap controller seeks
 * across), and ends at the media source's duration once the media source has
 * ended, as Chrome's does.
 */
class SimVideoElement extends EventTarget {
    constructor(member) {
        super();
        this._member = member;
        this.nodeName = 'VIDEO';
        this.tagName = 'VIDEO';
        this.autoplay = false;
        this.preload = 'auto';
        this.controls = false;
        this.loop = false;
        this.muted = true;
        this.volume = 1;
        this.error = null;
        this.style = {};
        this.parentNode = null;
        this.clientWidth = 1280;
        this.clientHeight = 720;
        this.textTracks = Object.assign(new EventTarget(), { length: 0 });
        this._attributes = {};
        this._reset();
    }

    _reset() {
        this._mediaSource = null;
        this._src = '';
        this._position = 0;
        this._paused = true;
        this._seeking = false;
        this._seekDataSinceMs = null;
        this._standUntilMs = -Infinity;
        this._ended = false;
        this._waiting = false;
        this._rate = 1;
        this._hasMetadata = false;
        this._hasData = false;
        this._lastReadyState = 0;
        this._lastTickMs = Date.now();
        this._lastTimeUpdateMs = 0;
        clearInterval(this._timer);
        this._timer = null;
    }

    // ---- attributes ----

    setAttribute(name, value) {
        this._attributes[name] = String(value);
    }

    getAttribute(name) {
        return this._attributes[name] !== undefined ? this._attributes[name] : null;
    }

    hasAttribute(name) {
        return this._attributes[name] !== undefined;
    }

    removeAttribute(name) {
        delete this._attributes[name];
        if (name === 'src') {
            this.src = '';
        }
    }

    getBoundingClientRect() {
        return { width: this.clientWidth, height: this.clientHeight, top: 0, left: 0 };
    }

    appendChild() {
    }

    removeChild() {
    }

    canPlayType() {
        return 'probably';
    }

    addTextTrack() {
        return { mode: 'hidden', cues: [], addCue: () => {}, removeCue: () => {} };
    }

    getVideoPlaybackQuality() {
        return { droppedVideoFrames: 0, totalVideoFrames: Math.round(this._position * 25), creationTime: Date.now() };
    }

    // ---- the source ----

    get src() {
        return this._src;
    }

    set src(value) {
        if (this._mediaSource) {
            this._mediaSource.readyState = 'closed';
            this._mediaSource = null;
        }
        this._reset();
        this._src = value || '';
        const mediaSource = objectUrls.get(value);
        if (mediaSource) {
            this._mediaSource = mediaSource;
            mediaSource._member = this._member;
            this._timer = setInterval(() => this._tick(), TICK_MS);
            setTimeout(() => mediaSource._open(), 0);
        }
    }

    load() {
    }

    // ---- state ----

    get currentTime() {
        return this._position;
    }

    // A seek past the end of the media resource goes to its end (HTMLMediaElement's seeking algorithm).
    set currentTime(value) {
        const durationInSeconds = this.duration;
        this._ended = false;
        this._seeking = true;
        this._seekDataSinceMs = null;
        this._position = isFinite(durationInSeconds) ? Math.min(value, durationInSeconds) : value;
        if (this._member.isInternalSeekRequested) {
            this._member.isInternalSeekRequested = false;
            this._member.isInternalSeekPending = true;
        }
        this._member.note('seek-start', this._position);
        Promise.resolve().then(() => {
            this._fire('seeking');
            if (!this._paused && !this._waiting) {
                this._waiting = true;
                this._fire('waiting');
            }
        });
    }

    get duration() {
        return this._hasMetadata ? this._mediaSource.duration : NaN;
    }

    get paused() {
        return this._paused;
    }

    get ended() {
        return this._ended;
    }

    get seeking() {
        return this._seeking;
    }

    get playbackRate() {
        return this._rate;
    }

    set playbackRate(value) {
        if (value !== this._rate) {
            this._rate = value;
            this._fire('ratechange');
        }
    }

    get defaultPlaybackRate() {
        return 1;
    }

    get videoWidth() {
        return this._hasMetadata ? 1280 : 0;
    }

    get videoHeight() {
        return this._hasMetadata ? 720 : 0;
    }

    get readyState() {
        if (!this._hasMetadata) {
            return 0;
        }
        const range = this._rangeAt(this._position);
        if (!range) {
            return 1;
        }
        const ahead = range[1] - this._position;
        if (ahead >= ENOUGH_SECONDS || this._isLastRange(range)) {
            return 4;
        }
        return ahead >= FUTURE_SECONDS ? 3 : 2;
    }

    // Where every SourceBuffer has media. Once the media source has ended, each SourceBuffer's last range reaches
    // the largest end of any (MSE's buffered for an ended media source).
    get buffered() {
        return timeRanges(this._playable());
    }

    get seekable() {
        return timeRanges(this._hasMetadata && isFinite(this.duration) ? [[0, this.duration]] : []);
    }

    get played() {
        return timeRanges([]);
    }

    _playable() {
        const mediaSource = this._mediaSource;
        if (!mediaSource || mediaSource.sourceBuffers.length === 0) {
            return [];
        }
        const largestEnd = mediaSource._bufferedEnd();
        const isEnded = mediaSource.readyState === 'ended';
        let ranges = null;
        mediaSource.sourceBuffers.forEach((buffer) => {
            const own = buffer._ranges.map((r) => r.slice());
            if (isEnded && own.length) {
                own[own.length - 1][1] = largestEnd;
            }
            ranges = ranges === null ? own : intersect(ranges, own);
        });
        return ranges || [];
    }

    _rangeAt(position) {
        return this._playable().find(([s, e]) => position >= s - EPSILON && position < e - EPSILON) || null;
    }

    _isLastRange(range) {
        const mediaSource = this._mediaSource;
        return mediaSource.readyState === 'ended' && range[1] >= mediaSource.duration - EPSILON;
    }

    _isAtEnd() {
        const mediaSource = this._mediaSource;
        return mediaSource.readyState === 'ended' && this._position >= mediaSource.duration - 1e-3;
    }

    // ---- playback ----

    play() {
        if (this._paused) {
            this._paused = false;
            this._fire('play');
            if (!this._seeking && this.readyState >= 3) {
                this._waiting = false;
                this._fire('playing');
            } else {
                this._waiting = true;
                this._fire('waiting');
            }
        }
        return Promise.resolve();
    }

    pause() {
        if (!this._paused) {
            this._paused = true;
            this._fire('timeupdate');
            this._fire('pause');
        }
    }

    _fire(type) {
        this._member.note(type, this._position);
        this.dispatchEvent(new Event(type));
    }

    _tick() {
        const now = Date.now();
        const elapsedSeconds = (now - this._lastTickMs) / 1000;
        this._lastTickMs = now;
        const mediaSource = this._mediaSource;
        if (!mediaSource) {
            return;
        }
        if (!this._hasMetadata) {
            const buffers = mediaSource.sourceBuffers;
            if (buffers.length > 0 && buffers.every((b) => b.operations.some((o) => o.op === 'init'))) {
                this._hasMetadata = true;
                this._fire('durationchange');
                this._fire('loadedmetadata');
            } else {
                return;
            }
        }
        this._readyStateEvents();
        if (this._seeking) {
            this._completeSeek(now);
            return;
        }
        if (this._paused || this._ended) {
            return;
        }
        let range = this._rangeAt(this._position);
        if (this._waiting) {
            if (range && (range[1] - this._position >= FUTURE_SECONDS || this._isLastRange(range))) {
                this._waiting = false;
                this._fire('playing');
            } else if (this._isAtEnd()) {
                this._end();
                return;
            } else {
                return;
            }
        }
        if (range && this._rate > 0 && now > this._standUntilMs) {
            const playingSeconds = Math.min(elapsedSeconds, (now - this._standUntilMs) / 1000);
            this._position = Math.min(this._position + playingSeconds * this._rate, range[1]);
            if (now - this._lastTimeUpdateMs >= TIME_UPDATE_MS) {
                this._lastTimeUpdateMs = now;
                this._fire('timeupdate');
            }
        }
        range = this._rangeAt(this._position);
        if (!range) {
            if (this._isAtEnd()) {
                this._end();
            } else if (!this._waiting) {
                this._waiting = true;
                this._fire('waiting');
            }
        }
    }

    _readyStateEvents() {
        const readyState = this.readyState;
        if (readyState >= 2 && !this._hasData) {
            this._hasData = true;
            this._fire('loadeddata');
        }
        if (readyState >= 3 && this._lastReadyState < 3) {
            this._fire('canplay');
        }
        if (readyState === 4 && this._lastReadyState < 4) {
            this._fire('canplaythrough');
        }
        this._lastReadyState = readyState;
    }

    _completeSeek(now) {
        if (!this._rangeAt(this._position) && !this._isAtEnd()) {
            this._seekDataSinceMs = null;
            return;
        }
        if (this._seekDataSinceMs === null) {
            this._seekDataSinceMs = now;
        }
        if (now - this._seekDataSinceMs < SEEK_DECODE_MS) {
            return;
        }
        this._seeking = false;
        this._standUntilMs = now + DECODER_RESTART_MS;
        this._fire('timeupdate');
        this._fire('seeked');
        if (this._isAtEnd()) {
            this._end();
        } else if (!this._paused && this._waiting && this.readyState >= 3) {
            this._waiting = false;
            this._fire('playing');
        }
    }

    _end() {
        this._ended = true;
        this._waiting = false;
        this._paused = true;
        this._fire('timeupdate');
        this._fire('pause');
        this._fire('ended');
    }
}

// Requests go to the member whose origin they name.
const origins = new Map();

/**
 * XMLHttpRequest, answered by the member whose origin the URL names: after
 * the latency, the response's first bytes; after its transfer time at the
 * rate the network has when the request goes out, the rest.
 */
class SimXMLHttpRequest {
    constructor() {
        this.readyState = 0;
        this.status = 0;
        this.statusText = '';
        this.response = null;
        this.responseText = '';
        this.responseType = '';
        this.responseURL = '';
        this.withCredentials = false;
        this.timeout = 0;
        this._headers = {};
        this._responseHeaders = {};
        this._timers = [];
        this.onload = this.onloadend = this.onprogress = this.onabort = this.ontimeout = this.onerror = null;
        this.onreadystatechange = null;
    }

    open(method, url) {
        this._method = method;
        this._url = url;
        this.readyState = 1;
    }

    setRequestHeader(name, value) {
        this._headers[name] = value;
    }

    getResponseHeader(name) {
        const key = Object.keys(this._responseHeaders).find((k) => k.toLowerCase() === String(name).toLowerCase());
        return key ? this._responseHeaders[key] : null;
    }

    getAllResponseHeaders() {
        return Object.keys(this._responseHeaders).map((k) => k + ': ' + this._responseHeaders[k]).join('\r\n');
    }

    send() {
        const member = origins.get(new URL(this._url).host);
        const answer = member ? member.serve(this._url, this._headers) : null;
        const sentAt = Date.now();
        const latencyMs = member ? member.network.latencyMs : 20;
        const bytes = answer && answer.body ? (answer.body.length !== undefined ? answer.body.length : 0) : 0;
        const rate = member ? member.network.bitsPerSecond(sentAt) : 100e6;
        const transferMs = bytes * 8 / rate * 1000;
        const record = member ? member.recordRequest(this._url, this._headers, answer, sentAt) : null;
        this._timers.push(setTimeout(() => {
            if (!answer || answer.status >= 400) {
                this.readyState = 4;
                this.status = answer ? answer.status : 0;
                this._finish(record, false);
                return;
            }
            this.readyState = 2;
            this.status = answer.status;
            this.statusText = answer.status === 206 ? 'Partial Content' : 'OK';
            this._responseHeaders = answer.headers;
            this.responseURL = this._url;
            this.readyState = 3;
            this._progress(0, bytes);
            this._timers.push(setTimeout(() => {
                this.readyState = 4;
                if (this.responseType === 'arraybuffer') {
                    this.response = answer.body.buffer.slice(answer.body.byteOffset, answer.body.byteOffset + bytes);
                } else {
                    this.response = this.responseText = typeof answer.body === 'string' ? answer.body :
                        new TextDecoder().decode(answer.body);
                }
                this._progress(bytes, bytes);
                this._finish(record, true);
            }, transferMs));
        }, latencyMs));
    }

    _progress(loaded, total) {
        if (this.onprogress) {
            this.onprogress({ type: 'progress', loaded, total, lengthComputable: true, target: this });
        }
    }

    _finish(record, isOk) {
        if (record) {
            record.doneAt = Date.now();
            record.ok = isOk;
        }
        if (isOk && this.onload) {
            this.onload({ type: 'load', target: this });
        }
        if (!isOk && this.onerror) {
            this.onerror({ type: 'error', target: this });
        }
        if (this.onloadend) {
            this.onloadend({ type: 'loadend', target: this });
        }
    }

    abort() {
        this._timers.forEach((t) => clearTimeout(t));
        this._timers = [];
        this.readyState = 4;
        this.status = 0;
        if (this.onabort) {
            this.onabort({ type: 'abort', target: this });
        }
        if (this.onloadend) {
            this.onloadend({ type: 'loadend', target: this });
        }
    }
}

class NoResizeObserver {
    observe() {
    }

    unobserve() {
    }

    disconnect() {
    }
}

/**
 * Put the simulated browser in place of the real one's MediaSource, object URLs, XMLHttpRequest and
 * ResizeObserver, until `uninstall()`.
 */
export function installBrowser() {
    const saved = {
        MediaSource: window.MediaSource,
        ManagedMediaSource: Object.getOwnPropertyDescriptor(window, 'ManagedMediaSource'),
        XMLHttpRequest: window.XMLHttpRequest,
        ResizeObserver: window.ResizeObserver,
        createObjectURL: URL.createObjectURL,
        revokeObjectURL: URL.revokeObjectURL
    };
    window.MediaSource = SimMediaSource;
    if (saved.ManagedMediaSource) {
        delete window.ManagedMediaSource;
    }
    window.XMLHttpRequest = SimXMLHttpRequest;
    window.ResizeObserver = NoResizeObserver;
    URL.createObjectURL = (object) => {
        if (object instanceof SimMediaSource) {
            const url = 'blob:sim/' + (++objectUrlCount);
            objectUrls.set(url, object);
            return url;
        }
        return saved.createObjectURL.call(URL, object);
    };
    URL.revokeObjectURL = (url) => {
        objectUrls.delete(url);
    };
    return {
        uninstall() {
            window.MediaSource = saved.MediaSource;
            if (saved.ManagedMediaSource) {
                Object.defineProperty(window, 'ManagedMediaSource', saved.ManagedMediaSource);
            }
            window.XMLHttpRequest = saved.XMLHttpRequest;
            window.ResizeObserver = saved.ResizeObserver;
            URL.createObjectURL = saved.createObjectURL;
            URL.revokeObjectURL = saved.revokeObjectURL;
            objectUrls.clear();
            origins.clear();
        }
    };
}

// ****************************************************************************
// A MEMBER
// ****************************************************************************

/**
 * The MPD a member's extended manifest embeds: one period, video in two representations and audio in one,
 * numbered from 0 so that a segment's number is its index in the plan.
 */
function mpdFor(member) {
    const template = (id) => '<SegmentTemplate timescale="1" duration="' + member.segmentDuration +
        '" startNumber="0" initialization="' + id + '/init.mp4" media="' + id + '/$Number$.m4s"/>';
    const video = member.video.map((rung) => '<Representation id="' + rung.id + '" bandwidth="' + rung.bandwidth +
        '" width="' + rung.width + '" height="' + rung.height + '"/>').join('');
    return '<?xml version="1.0" encoding="utf-8"?>' +
        '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" profiles="urn:mpeg:dash:profile:isoff-live:2011" ' +
        'minBufferTime="PT2S" mediaPresentationDuration="PT' + member.contentSeconds + 'S">' +
        '<Period id="p0" start="PT0S">' +
        '<AdaptationSet id="0" contentType="video" mimeType="video/mp4" codecs="avc1.64001f" segmentAlignment="true" ' +
        'startWithSAP="1">' + template('$RepresentationID$') + video + '</AdaptationSet>' +
        '<AdaptationSet id="1" contentType="audio" mimeType="audio/mp4" codecs="mp4a.40.2" lang="en" ' +
        'segmentAlignment="true" startWithSAP="1">' + template('$RepresentationID$') +
        '<Representation id="' + member.audio.id + '" bandwidth="' + member.audio.bandwidth +
        '" audioSamplingRate="48000"/></AdaptationSet>' +
        '</Period></MPD>';
}

/**
 * A member's extended manifest, its MPD embedded, its media at its own origin.
 */
export function manifestFor(spec) {
    const host = spec.name + '.test';
    return JSON.stringify(Object.assign({}, spec.manifest, {
        start: Object.assign({}, spec.manifest.start, { mpd: mpdFor(spec), base_uri: 'https://' + host + '/' })
    }));
}

/**
 * One member's player on the simulated browser.
 *
 * @param {Object} spec - From drawSet: `{ name, video: [{ id, bandwidth, width, height, media }], audio: { id,
 *        bandwidth, media }, segmentDuration, contentSeconds, manifest }`.
 * @param {Object} network - `{ latencyMs, bitsPerSecond(t) }`, the same for every member.
 * @param {Object} [settings] - Merged into the player's settings.
 * @param {number} [manifestLength] - The length the extended manifest is padded to.
 */
export function createMember(spec, network, settings, manifestLength = 0) {
    const context = {};
    const host = spec.name + '.test';
    const files = new Map();
    spec.video.concat([spec.audio]).forEach((rep) => {
        files.set('/' + rep.id + '/init.mp4', rep.media.init);
        rep.media.segments.forEach((segment, i) => files.set('/' + rep.id + '/' + i + '.m4s', segment));
    });
    // Padded to the set's longest: the manifest's own size is a deployment's to hide (hosted in pieces, or made in the
    // page), and at a low rate it would move everything after it.
    const manifest = manifestFor(spec);
    files.set('/manifest.json', manifest + ' '.repeat(Math.max(manifestLength - manifest.length, 0)));

    const member = {
        name: spec.name,
        context,
        network,
        // What a passive observer of this member sees: each request as it goes out.
        wire: [],
        // The element's events and the harness's notes, in order: { at, type, position }.
        events: [],
        errors: [],
        endedAt: null,
        // Internal seeks the playback controller made, whether one has been asked for and the element has not begun
        // it (dash.js drops one to where the element already is), and whether one waits for its `seeked`.
        internalSeeks: [],
        isInternalSeekRequested: false,
        isInternalSeekPending: false,
        appendLatencyMs: (bytes) => 1 + Math.round(bytes / 2e6),
        removeLatencyMs: 1,
        note(type, position) {
            member.events.push({ at: Date.now(), type, position });
            if (type === 'ended' && member.endedAt === null) {
                member.endedAt = Date.now();
            }
            if (type === 'seeked') {
                member.isInternalSeekPending = false;
            }
        },
        serve(url, headers) {
            const path = new URL(url).pathname;
            const file = files.get(path);
            if (file === undefined) {
                return { status: 404, headers: {}, body: null };
            }
            if (typeof file === 'string') {
                return { status: 200, headers: { 'Content-Type': 'application/json' }, body: file };
            }
            const range = headers.Range || headers.range;
            if (range) {
                const [first, last] = range.replace('bytes=', '').split('-').map((t) => parseInt(t, 10));
                const end = isNaN(last) ? file.length - 1 : Math.min(last, file.length - 1);
                const body = file.slice(first, end + 1);
                return { status: 206, headers: { 'Content-Range': 'bytes ' + first + '-' + end + '/' + file.length,
                    'Content-Length': String(body.length) }, body };
            }
            return { status: 200, headers: { 'Content-Length': String(file.length) }, body: file.slice() };
        },
        // Approximately what HTTP/1.1 puts on the wire for the request, as the padding measures it.
        recordRequest(url, requestHeaders, answer, at) {
            let wireSize = url.length;
            Object.keys(requestHeaders).forEach((k) => {
                wireSize += k.length + String(requestHeaders[k]).length + 4;
            });
            const record = {
                at,
                path: new URL(url).pathname,
                wireSize,
                responseBytes: answer && answer.body ? answer.body.length : 0,
                status: answer ? answer.status : 0,
                doneAt: null
            };
            member.wire.push(record);
            return record;
        }
    };
    origins.set(host, member);

    const player = MediaPlayer(context).create();
    player.updateSettings({
        debug: { logLevel: Debug.LOG_LEVEL_NONE },
        streaming: {
            // The settings a defended page runs with (POL-7, POL-8).
            cacheInitSegments: false,
            buffer: { longFormContentDurationThreshold: Infinity },
            // dash.js keeps the last bitrate and media settings in localStorage, which every member of the set and
            // every set the tests play share: a member's start would follow what another session last played.
            lastBitrateCachingInfo: { enabled: false },
            lastMediaSettingsCachingInfo: { enabled: false },
            capabilities: { useMediaCapabilitiesApi: false },
            text: { defaultEnabled: false },
            abr: { throughput: { useResourceTimingApi: false } }
        },
        dodge: { scheduleWaitRandom: 0, paddingLengthRandom: 0 }
    });
    if (settings) {
        player.updateSettings(settings);
    }
    player.on('error', (e) => member.errors.push({ at: Date.now(), error: e.error }));
    // The player's log, every level, where a run asks for it: { at, message }.
    member.logs = [];
    if (settings && settings.debug && settings.debug.dispatchEvent) {
        player.on('log', (e) => member.logs.push({ at: Date.now(), message: e.message }));
        // With it, the level every report gives ABR and the scheduler.
        player.on('bufferLevelUpdated', (e) => member.logs.push({
            at: Date.now(), message: 'level ' + e.mediaType + ' ' + Number(e.bufferLevel).toFixed(3)
        }));
    }
    // Segments the outgoing representation had queued, released at a switch (SW-5): { at, type, index }.
    member.switchReleases = [];
    member.switches = [];
    let isSwitching = false;
    const eventBus = EventBus(context).getInstance();
    eventBus.on(Events.REPRESENTATION_SWITCHED, (e) => {
        const handler = context._dodgeHandler;
        const stats = handler && handler.getStreamStats ? handler.getStreamStats(e.streamId) : null;
        member.switches.push({ at: Date.now(), from: e.previousRepresentationId, mediaType: e.mediaType,
            queued: stats ? stats.pendingMedia : null });
        isSwitching = true;
        Promise.resolve().then(() => {
            isSwitching = false;
        });
    });
    eventBus.on(Events.MEDIA_FRAGMENT_LOADED, (e) => {
        if (isSwitching && e && e.suppress) {
            member.switchReleases.push({ at: Date.now(), index: e.chunk ? e.chunk.index : null });
        }
    });
    member.player = player;
    member.element = new SimVideoElement(member);

    // The playback controller's internal seeks, which a viewer's seek must not meet (a known limitation of dash.js's,
    // whose PlaybackController takes no `seeking` while one is under way).
    const playbackController = FactoryMaker.getSingletonInstance(context, 'PlaybackController') ||
        PlaybackController(context).getInstance();
    const seek = playbackController.seek;
    playbackController.seek = function (time, stickToBuffered, internal) {
        member.isInternalSeekRequested = internal === true;
        if (internal === true) {
            member.internalSeeks.push({ at: Date.now(), from: member.element.currentTime, to: time });
        }
        return seek.apply(this, arguments);
    };
    member.start = () => player.initialize(member.element, 'https://' + host + '/manifest.json', true);
    member.destroy = () => {
        try {
            player.destroy();
        } catch (e) {
            member.errors.push({ at: Date.now(), error: e });
        }
        member.element._reset();
        FactoryMaker.deleteSingletonInstances(context);
    };
    return member;
}

// ****************************************************************************
// A SET, DRAWN FROM A SEED
// ****************************************************************************

const RUNGS = [
    { id: 'v1', bandwidth: 1000000, width: 640, height: 360 },
    { id: 'v2', bandwidth: 4000000, width: 1280, height: 720 }
];
const AUDIO = { id: 'a1', bandwidth: 128000 };

/**
 * Members of a set, the network they share and a viewer's actions, from a seed.
 *
 * Each member differs from the others where an encoder or a title would: its length (a shorter member trails), the
 * size of every segment, where each video representation's segments begin (a member whose higher representation
 * starts later than its lower one has a hole at every switch up and an overlap at every switch down), whether its
 * segments open with a frame shown before their first (an open GOP), and its audio's segment duration (AAC's 1024
 * samples do not divide two seconds, so audio ends apart from video). The plans are built as buildSetManifests
 * builds them, at every representation.
 *
 * @param {number} seed
 * @param {Object} [overrides] - `shape`, to play every seed with plans of one shape; `isSpreadWide`, video segments
 *        from 0.2 to 1.4 times the nominal size in place of 0.6 to 1.4, so that a piece more often carries a member's
 *        segment whole; `segmentDuration`, in seconds, in place of 2, every other draw the same.
 * @returns {{seed: number, members: Array<Object>, network: Object, actions: Array<Object>, segmentDuration: number,
 *          setSeconds: number, shortestSeconds: number}}
 */
export function drawSet(seed, overrides = {}) {
    const random = createRandom(seed);
    const segmentDuration = overrides.segmentDuration || 2;
    // Audio segments of whole AAC frames, ending a little apart from the video's.
    const audioChoices = segmentDuration === 2 ? [2.0, 2.0053, 1.9947] :
        [1, 1.00265, 0.99735].map((f) => segmentDuration * f);
    const memberCount = random.int(2, 3);
    const longest = random.int(10, 40);
    // How the plans share their traffic (buildSetManifests): `early` sends each segment's first piece in the burst
    // before, released by a selective buffer directive, and `carry` a member's whole segment where it is the smallest
    // at its index; both declare prefetchBursts as a plan that fetches ahead does. Pieces, and layouts that carry,
    // are built for members of one length.
    const drawnShape = random.pick(['whole', 'whole', 'pieces', 'early', 'carry']);
    const shape = overrides.shape || drawnShape;
    const lengths = [longest];
    for (let k = 1; k < memberCount; k++) {
        lengths.push(shape !== 'whole' || random.chance(0.5) ? longest : longest - random.int(1, 3));
    }
    const audioSeconds = random.pick(audioChoices);
    const members = lengths.map((count, k) => {
        const video = RUNGS.map((rung) => {
            const offsetTicks = random.pick([0, 0, 307, 614, 1229]);
            const reordered = random.chance(0.3);
            // One segment of the largest size any member's can have, which every padding cycle fits.
            const largest = random.int(0, count - 1);
            const segments = [];
            for (let i = 0; i < count; i++) {
                const nominal = rung.bandwidth * segmentDuration / 8;
                const spread = random.next();
                const bytes = Math.round(nominal * (i === largest ? 1.4 :
                    (overrides.isSpreadWide ? 0.2 + 1.2 * spread : 0.6 + 0.8 * spread)));
                const media = frames(bytes, segmentDuration, { reordered });
                media.tfdt = i * segmentDuration * 15360 + offsetTicks;
                segments.push(media);
            }
            return Object.assign({}, rung, { media: buildMedia({ segments }) });
        });
        const memberAudioSeconds = k === 0 ? audioSeconds : random.pick(audioChoices);
        const audioSegments = [];
        const largestAudio = random.int(0, count - 1);
        for (let i = 0; i < count; i++) {
            const bytes = Math.round(AUDIO.bandwidth * segmentDuration / 8 *
                (i === largestAudio ? 1.1 : 0.9 + 0.2 * random.next()));
            audioSegments.push(frames(bytes, memberAudioSeconds));
        }
        return {
            name: 'm' + k,
            segmentDuration,
            contentSeconds: count * segmentDuration,
            video,
            audio: Object.assign({}, AUDIO, { media: buildMedia({ segments: audioSegments }) })
        };
    });

    // Every representation's plan, built as buildSetManifests builds video's, under the representation's id.
    const streams = members.map(() => []);
    RUNGS.forEach((rung, r) => {
        const built = buildSetManifests(members.map((m) => ({ name: m.name, media: m.video[r].media })), { shape });
        built.forEach((manifest, k) => manifest.streams.forEach((s) => streams[k].push(Object.assign({}, s, {
            label: rung.id
        }, shape === 'early' || shape === 'carry' ? { prefetchBursts: 1 } : {}))));
    });
    const audioBuilt = buildSetManifests(members.map((m) => ({ name: m.name, media: m.audio.media })), { shape });
    audioBuilt.forEach((manifest, k) => manifest.streams.forEach((s) => streams[k].push(Object.assign({}, s, {
        label: AUDIO.id
    }, shape === 'early' || shape === 'carry' ? { prefetchBursts: 1 } : {}))));
    members.forEach((m, k) => {
        m.manifest = { start: { mpd: '', base_uri: '' }, streams: streams[k] };
    });

    // A rate the set shares: fast throughout, or changing every 3 to 15 s between 0.8 and 100 Mbit/s, which has ABR
    // switch both ways (the higher representation is 4 Mbit/s).
    const phases = [];
    if (random.chance(0.75)) {
        let from = 0;
        while (from < longest * segmentDuration * 3000) {
            const lasts = random.int(3, 15) * 1000;
            phases.push({ from, for: lasts, bitsPerSecond: random.pick([100e6, 100e6, 6e6, 3e6, 1.5e6, 0.8e6]) });
            from += lasts;
        }
    }
    let startMs = 0;
    const network = {
        latencyMs: 20,
        bitsPerSecond: (t) => {
            const phase = phases.find((p) => t - startMs >= p.from && t - startMs < p.from + p.for);
            return phase ? phase.bitsPerSecond : 100e6;
        },
        description: phases.length ? 'Mbit/s ' + phases.map((p) => (p.bitsPerSecond / 1e6) + '@' + (p.from / 1000))
            .join(' ') : '100 Mbit/s',
        setStart: (t) => {
            startMs = t;
        }
    };

    // A viewer's actions, at wall-clock moments every member shares, to positions the set shares.
    const shortestSeconds = Math.min(...lengths) * segmentDuration;
    const setSeconds = longest * segmentDuration;
    const actions = [];
    const actionCount = random.int(0, 5);
    let at = 0;
    for (let a = 0; a < actionCount; a++) {
        at += random.int(1000, 15000);
        const kind = random.pick(['seek', 'seek', 'seek', 'pause', 'rate']);
        if (kind === 'seek') {
            // Into the content every member has. A target past a shorter member's own duration is a seek to its end
            // there (the element clamps it), one a member's own length sets: a known limitation.
            const target = random.next() * (shortestSeconds - 1);
            actions.push({ at, kind, target: Math.round(target * 1000) / 1000 });
        } else if (kind === 'pause') {
            actions.push({ at, kind, forMs: random.int(500, 6000) });
        } else {
            actions.push({ at, kind, target: random.pick([0.5, 1.5, 2, 1]) });
        }
    }
    // Where the video starts: the lower representation, as dash.js starts without a last bitrate, or the higher, as it
    // starts where its cache holds one. Drawn last, so that a seed's other draws do not depend on it.
    const startVideoKbps = random.chance(0.5) ? 4500 : null;
    // A quality switch that replaces the buffer, as a page's quality menu makes it (setRepresentationForTypeByIndex
    // with forceReplace): the plan resumes at the playhead clock (SW-9). Drawn after the start for the same reason.
    if (random.chance(0.3)) {
        actions.push({
            at: random.int(3000, Math.max(3000, Math.round(shortestSeconds * 1000) - 5000)),
            kind: 'replace', index: random.int(0, 1)
        });
        actions.sort((a, b) => a.at - b.at);
    }
    // Settings a page may choose, which change when the scheduler asks for media and when ABR decides. Drawn after
    // the rest, so that a seed's other draws do not depend on them.
    const pageSettings = { streaming: { buffer: {} } };
    if (random.chance(0.25)) {
        pageSettings.streaming.scheduling = { scheduleWhilePaused: false };
    }
    pageSettings.streaming.buffer.bufferTimeDefault = random.pick([12, 18, 30]);
    pageSettings.streaming.buffer.bufferTimeAtTopQuality = random.pick([30, 45]);
    if (random.chance(0.2)) {
        pageSettings.streaming.buffer.fastSwitchEnabled = true;
    }
    if (random.chance(0.3)) {
        pageSettings.streaming.buffer.initialBufferLevel = 3;
    }
    return {
        seed, shape, members, network, actions, segmentDuration, setSeconds, shortestSeconds, startVideoKbps,
        pageSettings
    };
}

function _mergeSettings(...list) {
    const merged = {};
    list.filter(Boolean).forEach((settings) => {
        Object.keys(settings).forEach((key) => {
            const value = settings[key];
            merged[key] = value && typeof value === 'object' && !Array.isArray(value) &&
                merged[key] && typeof merged[key] === 'object' ? _mergeSettings(merged[key], value) : value;
        });
    });
    return merged;
}

// ****************************************************************************
// PLAYING A SET
// ****************************************************************************

/**
 * Play every member of a drawn set side by side on the fake clock, the viewer's actions applied to all of them at
 * the same moments, until every member's element has ended or `limitMs` has passed.
 *
 * A viewer's seek, or a switch that ends in one, is postponed, for every member alike, while any member's playback
 * controller has an internal seek under way (a hole's), which dash.js does not let a viewer's seek interrupt (a known
 * limitation, the members' holes deciding when).
 *
 * @param {Object} clock - sinon's fake clock.
 * @param {Object} set - From drawSet.
 * @param {Object} [options]
 * @param {number} [options.limitMs] - Wall time to play at most.
 * @param {Object} [options.settings] - Merged into every member's player settings.
 * @param {Array<string>} [options.logged] - Members whose player's log, every level, is kept (`member.logs`).
 * @returns {Promise<Array<Object>>} The members, played.
 */
export async function playSet(clock, set, options = {}) {
    const startMs = Date.now();
    set.network.setStart(startMs);
    const manifestLength = Math.max(...set.members.map((spec) => manifestFor(spec).length));
    const drawnSettings = set.startVideoKbps ?
        { streaming: { abr: { initialBitrate: { video: set.startVideoKbps } } } } : null;
    const members = set.members.map((spec) => createMember(spec, set.network,
        _mergeSettings(set.pageSettings, drawnSettings, options.settings,
            (options.logged || []).indexOf(spec.name) >= 0 ? { debug: { dispatchEvent: true } } : null),
        manifestLength));
    members.forEach((m) => {
        m.startedAt = startMs;
        m.start();
    });
    const limitMs = options.limitMs !== undefined ? options.limitMs : set.setSeconds * 4000 + 60000;

    // The viewer's actions, as timers of the fake clock. A seek, and a switch that ends in one, waits out an internal
    // seek under way; a pause, a play or a rate does not, as dash.js takes them during one.
    function apply(action) {
        if ((action.kind === 'seek' || action.kind === 'replace') && members.some((m) => m.isInternalSeekPending)) {
            setTimeout(() => apply(action), 10);
            return;
        }
        action.appliedAt = Date.now() - startMs;
        members.forEach((m) => {
            m.note('viewer-' + action.kind, action.target);
            if (action.kind === 'seek') {
                m.player.seek(action.target);
            } else if (action.kind === 'pause') {
                m.player.pause();
            } else if (action.kind === 'play') {
                m.player.play();
            } else if (action.kind === 'rate') {
                m.player.setPlaybackRate(action.target);
            } else if (action.kind === 'replace') {
                m.player.setRepresentationForTypeByIndex('video', action.index, true);
            }
        });
        if (action.kind === 'pause') {
            setTimeout(() => apply({ kind: 'play' }), action.forMs);
        }
    }
    set.actions.forEach((action) => setTimeout(() => apply(action), action.at));
    // dash.js starts playback once the buffer holds the start level a page sets (`initialBufferLevel`), which a seek
    // made before playback, into less than that from the end of the content, never gives: no member plays, as in plain
    // dash.js. The viewer then presses play, in every member at the same moment; a member that played where another did
    // not is left to fail.
    const startLevel = set.pageSettings && set.pageSettings.streaming.buffer.initialBufferLevel;
    if (startLevel > 0 && set.actions.some((action) => action.kind === 'seek')) {
        const lastActionMs = Math.max(...set.actions.map((action) => action.at));
        setTimeout(() => {
            if (members.every((m) => !m.events.some((e) => e.type === 'playing'))) {
                const action = { at: Date.now() - startMs, kind: 'play' };
                set.actions.push(action);
                apply(action);
            }
        }, lastActionMs + 10000);
    }

    // One timer at a time, each followed by a task of the real browser's, so that every promise a timer's callback
    // settles is handled before the next timer, as in a browser. sinon's tickAsync yields through setTimeout, which a
    // browser holds back at least 4 ms when nested.
    const channel = new MessageChannel();
    const waiting = [];
    channel.port1.onmessage = () => waiting.shift()();
    const yieldTask = () => new Promise((resolve) => {
        waiting.push(resolve);
        channel.port2.postMessage(0);
    });
    let nextProgressMs = 5000;
    // Timers that keep firing without the clock moving would never let it reach the limit.
    let lastNowMs = Date.now();
    let firedAtSameTime = 0;
    await yieldTask();
    while (Date.now() - startMs < limitMs && members.some((m) => m.endedAt === null) && clock.countTimers() > 0) {
        clock.next();
        await yieldTask();
        firedAtSameTime = Date.now() === lastNowMs ? firedAtSameTime + 1 : 0;
        lastNowMs = Date.now();
        if (firedAtSameTime > 100000) {
            members.forEach((m) => m.errors.push({
                at: lastNowMs, error: new Error('timers fire with the clock standing')
            }));
            break;
        }
        if (options.onProgress && Date.now() - startMs >= nextProgressMs) {
            options.onProgress(nextProgressMs, members);
            nextProgressMs += 5000;
        }
    }
    channel.port1.close();
    return members;
}

/**
 * Where two members' traffic first differs, or null: the observer sees each request's moment, its size on the wire
 * and its response's size, in order.
 *
 * @returns {Object|null}
 */
export function firstDifference(a, b) {
    const count = Math.max(a.wire.length, b.wire.length);
    for (let i = 0; i < count; i++) {
        const x = a.wire[i];
        const y = b.wire[i];
        // The extended manifest's own size is the member's: a deployment pads or hosts it (the runtime's traffic
        // begins after it).
        const isManifest = x && y && x.path === '/manifest.json' && y.path === '/manifest.json';
        if (!x || !y || x.at !== y.at || x.wireSize !== y.wireSize ||
                (!isManifest && x.responseBytes !== y.responseBytes)) {
            return { index: i, a: x || null, b: y || null };
        }
    }
    return null;
}

/**
 * Where a member's element stands, for a failure's message: its time, ready state, flags, buffered ranges, and the
 * media source's state and duration.
 */
export function describeElement(member) {
    const element = member.element;
    const ranges = element._playable().map(([s, e]) => s.toFixed(3) + '-' + e.toFixed(3)).join(' ');
    const mediaSource = element._mediaSource;
    const own = mediaSource ? mediaSource.sourceBuffers.map((b) => b._ranges.map(([s, e]) => s.toFixed(3) + '-' +
        e.toFixed(3)).join(' ')).join(' | ') : '';
    return member.name + ' element: time ' + element.currentTime.toFixed(3) + ', readyState ' + element.readyState +
        ', paused ' + element.paused + ', seeking ' + element.seeking + ', ended ' + element.ended + ', rate ' +
        element.playbackRate + ', playable [' + ranges + '], buffers [' + own + '], media source ' +
        (mediaSource ? mediaSource.readyState + ' ' + mediaSource.duration : 'none');
}

/**
 * Where the module stands in a member's session, for a failure's message: the playhead clock, and for each active
 * stream processor its level, its completion as dash.js and as the module see it, and its handler's state.
 */
export function describeDodge(member) {
    const handler = member.context._dodgeHandler;
    const streamController = FactoryMaker.getSingletonInstance(member.context, 'StreamController');
    const clock = handler && handler.getPlayheadClock ? handler.getPlayheadClock() : null;
    const parts = [member.name + ' module: clock ' + (clock ? clock.getTime(Date.now() / 1000) : 'none') +
        ', at plan end ' + (handler && handler.isPlaybackAtPlanEnd ? handler.isPlaybackAtPlanEnd() : '?') +
        ', trailing ' + (handler && handler.isDodgeTrailing ? handler.isDodgeTrailing() : '?') +
        ', holds playback end ' + (handler && handler.holdsPlaybackEnd ? handler.holdsPlaybackEnd() : '?')];
    const processors = streamController ? streamController.getActiveStreamProcessors() : [];
    processors.forEach((sp) => {
        const bc = sp.getBufferController ? sp.getBufferController() : null;
        const dh = sp.getDashHandler ? sp.getDashHandler() : null;
        parts.push(sp.getType() + ': level ' + (bc ? bc.getBufferLevel().toFixed(3) : '?') + ', completed ' +
            (bc ? bc.getIsBufferingCompleted() : '?') + ', holds end ' + (bc && bc.holdsStreamEnd ?
            bc.holdsStreamEnd() : '?') + ', trailing ' + (dh && dh.getIsTrailing ? dh.getIsTrailing() : '?') +
            ', unrequested ' + (dh && dh.hasUnrequestedCycles ? dh.hasUnrequestedCycles() : '?') + ', last requested ' +
            (dh && dh.isLastSegmentRequested ? dh.isLastSegmentRequested(sp.getRepresentation(), NaN) : '?'));
    });
    return parts.join('; ');
}

/**
 * What happened around a moment in a member's session, for a failure's message: its requests and the element's
 * events within `windowMs` of `at`.
 */
export function describeAround(member, at, windowMs = 1500) {
    const t0 = member.startedAt;
    const near = (t) => Math.abs(t - at) <= windowMs;
    const wire = member.wire.filter((w) => near(w.at))
        .map((w) => (w.at - t0) + 'ms ' + w.path + ' ' + w.wireSize + '/' + w.responseBytes);
    const events = member.events.filter((e) => near(e.at) && e.type !== 'timeupdate')
        .map((e) => (e.at - t0) + 'ms ' + e.type + '@' + (Math.round(e.position * 1000) / 1000));
    return member.name + ': requests [' + wire.join(', ') + '] events [' + events.join(', ') + ']';
}
