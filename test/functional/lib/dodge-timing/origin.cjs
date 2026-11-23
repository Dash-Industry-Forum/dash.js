/**
 * A local origin for the defense-timing test, run inside karma as a middleware (test-only).
 *
 * Paths, all under /dodge-timing/:
 *   <session>/<rate>/<set>/<member>/manifest.json   the member's extended manifest
 *   <session>/<rate>/<set>/<member>/seed-<n>.json   the same, progressive, with each stream's cycles cut after its
 *                                                    n-th buffer directive: the seed of a session that receives
 *                                                    the rest in batches
 *   <session>/<rate>/<set>/<member>/plain.mpd       the member's MPD alone, played undefended
 *   <session>/<rate>/<set>/<member>/<rep>/<file>    a segment, with the member's decode times
 *   plan/<set>/<member>                             the member's whole extended manifest, outside any session and
 *                                                    unpaced, for the page that appends the batches
 *   <session>/log                                   what the origin saw of that session, as JSON
 *   <session>/client-log  (POST)                    the page's own record, written to DODGE_TIMING_OUT if set
 *   ready                                           answers once the source content is cached
 *
 * Why an origin of its own: a timing comparison between two members needs both played over the same network,
 * and a public CDN's jitter is larger than the effects that matter here (tens of milliseconds). Each session
 * gets a link of its own, paced at the rate profile its path names, starting at its first request, so two
 * sessions of one rate see the same throughput at the same point of playback. Responses under way take
 * turns on the link a chunk of a few milliseconds at a time, as concurrent responses share a real one.
 *
 * The sources are downloaded once into a cache (DODGE_TIMING_CACHE, or the system's temp directory), never
 * into the repository.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { performance } = require('perf_hooks');
const fixtures = require('./fixtures.cjs');

const PREFIX = '/dodge-timing/';
const CHUNK_BYTES = 32 * 1024;
// The longest a chunk holds the link: a response that becomes ready while another is under way waits at most this
// long for its turn, as on a link that interleaves packets. A whole chunk takes 87 ms at 3 Mbit/s, so which of two
// requests sent a fraction of a millisecond apart arrived first had moved the other's response by that much.
const CHUNK_MS = 5;

function _cacheDir(config) {
    return process.env.DODGE_TIMING_CACHE || (config && config.cacheDir) ||
        path.join(os.tmpdir(), 'dashjs-dodge-timing');
}

async function _download(cacheDir, log) {
    const files = fixtures.sourceFiles();
    for (const { source, file } of files) {
        const target = path.join(cacheDir, fixtures.SOURCES[source].cachePath, file);
        if (fs.existsSync(target)) {
            continue;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const response = await fetch(fixtures.SOURCES[source].url + file);
        if (!response.ok) {
            throw new Error('Could not download ' + source + ' ' + file + ': HTTP ' + response.status);
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        fs.writeFileSync(target + '.part', bytes);
        fs.renameSync(target + '.part', target);
    }
    log.info('dodge-timing origin: ' + files.length + ' source files cached in ' + cacheDir);
}

function _rateAt(steps, seconds) {
    let rate = steps[0][1];
    for (const [from, bitsPerSecond] of steps) {
        if (seconds >= from) {
            rate = bitsPerSecond;
        }
    }
    return rate;
}

function DodgeTimingOrigin(config, logger) {
    const log = logger.create('dodge-timing');
    const options = config.dodgeTimingOrigin || {};
    const cacheDir = _cacheDir(options);
    const outDir = process.env.DODGE_TIMING_OUT || options.outDir || null;
    const sessions = new Map();
    const sourceCache = new Map();
    const ready = _download(cacheDir, log).catch((e) => {
        log.error('dodge-timing origin: ' + e.message);
        throw e;
    });

    // A representation's cached file `number` (0 its init).
    function _source(id, number) {
        const file = path.join(fixtures.SOURCES[fixtures.REPRESENTATIONS[id].source].cachePath,
            fixtures.sourceFile(id, number));
        if (!sourceCache.has(file)) {
            sourceCache.set(file, fs.readFileSync(path.join(cacheDir, file)));
        }
        return sourceCache.get(file);
    }

    function _sizes() {
        const sizes = {};
        const initSizes = {};
        Object.keys(fixtures.REPRESENTATIONS).forEach((id) => {
            initSizes[id] = _source(id, 0).length;
            sizes[id] = [];
            for (let number = 1; number <= fixtures.SEGMENTS; number++) {
                sizes[id].push(_source(id, number).length);
            }
        });
        return { sizes, initSizes };
    }

    // The member's extended manifest, or its seed: each stream progressive, with its cycles cut after its
    // `seedDirectives`-th buffer directive.
    function _manifest(m, baseUrl, seedDirectives) {
        const { sizes, initSizes } = _sizes();
        const manifest = fixtures.buildExtendedManifest(m, baseUrl, sizes, initSizes);
        if (seedDirectives !== undefined) {
            manifest.streams.forEach((stream) => {
                let seen = 0;
                const end = stream.data.findIndex((cycle) => cycle.buffer && ++seen === seedDirectives);
                stream.data = stream.data.slice(0, end + 1);
                stream.progressive = true;
            });
        }
        return manifest;
    }

    function _session(id, rateName) {
        if (!sessions.has(id)) {
            const rate = fixtures.RATES[rateName];
            if (!rate) {
                throw new Error('Unknown rate ' + rateName);
            }
            sessions.set(id, {
                id, rateName, rate, startMs: performance.now(), requests: [],
                // The responses with bytes left to send, when the link is free, and the timer of the chunk on the
                // link (or of the wait for the next response), null while the link is idle.
                link: { queue: [], freeMs: 0, timer: null }
            });
        }
        return sessions.get(id);
    }

    function _parseRange(header, length) {
        if (!header) {
            return null;
        }
        const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
        if (!match || (match[1] === '' && match[2] === '')) {
            return 'invalid';
        }
        let start;
        let end;
        if (match[1] === '') {
            start = Math.max(0, length - parseInt(match[2], 10));
            end = length - 1;
        } else {
            start = parseInt(match[1], 10);
            end = match[2] === '' ? length - 1 : Math.min(parseInt(match[2], 10), length - 1);
        }
        if (start > end || start >= length) {
            return 'invalid';
        }
        return { start, end };
    }

    /**
     * Answer after the link's latency and pace the body on the session's link (_pump).
     */
    function _sendPaced(session, entry, res, status, headers, body) {
        const readyMs = performance.now() + session.rate.latencyMs;
        const response = { entry, res, status, headers, body, offset: 0, readyMs };
        setTimeout(() => _writeHead(session, response), session.rate.latencyMs);
        if (body.length > 0) {
            session.link.queue.push(response);
            _pump(session);
        }
    }

    function _writeHead(session, response) {
        if (!response.res.headersSent) {
            response.res.writeHead(response.status, response.headers);
            response.entry.headersMs = performance.now() - session.startMs;
            if (response.body.length === 0) {
                response.res.end();
            }
        }
    }

    /**
     * Send the next chunk on the session's link. The link sends one chunk at a time, and the responses with bytes
     * left take turns in the order they became ready: a new one once the link's latency has passed, one that has
     * sent a chunk once that chunk is off the link. A chunk's transmission starts when the link is free and a
     * response is ready, at the rate in force then, and the chunk is written when its transmission would end.
     *
     * Every time here is on the link's own timeline, never when a timer happened to fire. A timer that fires late
     * delays its own write and nothing after it, so the arrival of each response does not carry how busy this
     * process was while earlier chunks were sent.
     *
     * A chunk is CHUNK_BYTES or what the rate sends in CHUNK_MS, whichever is less.
     */
    function _pump(session) {
        const link = session.link;
        if (link.timer !== null || link.queue.length === 0) {
            return;
        }
        const startMs = Math.max(link.freeMs, Math.min(...link.queue.map((r) => r.readyMs)));
        if (startMs > performance.now()) {
            // Nothing is ready yet: decide once something is, since a request may arrive meanwhile.
            link.timer = setTimeout(() => {
                link.timer = null;
                _pump(session);
            }, startMs - performance.now());
            return;
        }
        const response = link.queue.filter((r) => r.readyMs <= startMs)
            .sort((x, y) => x.readyMs - y.readyMs)[0];
        const bitsPerSecond = _rateAt(session.rate.steps, (startMs - session.startMs) / 1000);
        const n = Math.min(CHUNK_BYTES, Math.ceil(bitsPerSecond * CHUNK_MS / 8000),
            response.body.length - response.offset);
        const endMs = startMs + n * 8 / bitsPerSecond * 1000;
        const chunk = response.body.subarray(response.offset, response.offset + n);
        response.offset += n;
        response.readyMs = endMs;
        link.freeMs = endMs;
        link.timer = setTimeout(() => {
            link.timer = null;
            _writeHead(session, response);
            response.res.write(chunk);
            if (response.offset >= response.body.length) {
                link.queue.splice(link.queue.indexOf(response), 1);
                response.res.end();
                response.entry.endMs = performance.now() - session.startMs;
            }
            _pump(session);
        }, Math.max(0, endMs - performance.now()));
    }

    function _serve(req, res, parts) {
        const [sessionId, rateName, setName, memberName, ...rest] = parts;
        const session = _session(sessionId, rateName);
        const m = fixtures.member(setName, memberName);
        const entry = {
            path: rest.join('/'),
            range: req.headers.range || null,
            arrivalMs: performance.now() - session.startMs,
            status: 0,
            bytes: 0
        };
        session.requests.push(entry);

        const host = req.headers.host;
        const baseUrl = 'http://' + host + PREFIX + [sessionId, rateName, setName, memberName].join('/') + '/';
        const common = {
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Expose-Headers': 'Content-Range, Content-Length'
        };

        const seed = rest.length === 1 && /^seed-(\d+)\.json$/.exec(rest[0]);
        if (rest.length === 1 && (rest[0] === 'manifest.json' || rest[0] === 'plain.mpd' || seed)) {
            const body = Buffer.from(rest[0] === 'plain.mpd' ? fixtures.buildMpd(m, baseUrl)
                : JSON.stringify(_manifest(m, baseUrl, seed ? parseInt(seed[1], 10) : undefined)));
            entry.status = 200;
            entry.bytes = body.length;
            _sendPaced(session, entry, res, 200, Object.assign({
                'Content-Type': rest[0] === 'plain.mpd' ? 'application/dash+xml' : 'application/json',
                'Content-Length': body.length
            }, common), body);
            return;
        }

        const match = rest.length === 2 && /^(.+)_(\d+)\.(m4v|m4a)$/.exec(rest[1]);
        if (!match || match[1] !== rest[0] || !fixtures.REPRESENTATIONS[rest[0]] ||
                m.representations.indexOf(rest[0]) < 0) {
            entry.status = 404;
            res.writeHead(404, common);
            res.end();
            return;
        }
        const number = parseInt(match[2], 10);
        // A member serves nothing past its own end, as an origin with a shorter title would not.
        if (number > m.segments) {
            entry.status = 404;
            res.writeHead(404, common);
            res.end();
            return;
        }
        const whole = fixtures.memberBytes(m, rest[0], number, _source(rest[0], fixtures.sourceNumber(number)));
        const range = _parseRange(req.headers.range, whole.length);
        if (range === 'invalid') {
            entry.status = 416;
            res.writeHead(416, Object.assign({ 'Content-Range': 'bytes */' + whole.length }, common));
            res.end();
            return;
        }
        const body = range ? whole.subarray(range.start, range.end + 1) : whole;
        const headers = Object.assign({
            'Content-Type': fixtures.REPRESENTATIONS[rest[0]].mimeType,
            'Content-Length': body.length,
            'Accept-Ranges': 'bytes'
        }, common);
        if (range) {
            headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + whole.length;
        }
        entry.status = range ? 206 : 200;
        entry.bytes = body.length;
        _sendPaced(session, entry, res, entry.status, headers, body);
    }

    function _readBody(req) {
        return new Promise((resolve, reject) => {
            const chunks = [];
            req.on('data', (chunk) => chunks.push(chunk));
            req.on('end', () => resolve(Buffer.concat(chunks)));
            req.on('error', reject);
        });
    }

    return function (req, res, next) {
        const url = req.url.split('?')[0];
        if (url.indexOf(PREFIX) !== 0) {
            next();
            return;
        }
        const parts = url.substring(PREFIX.length).split('/').filter((p) => p.length > 0);
        ready.then(async () => {
            if (parts.length === 1 && parts[0] === 'ready') {
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                res.end(JSON.stringify({ ready: true }));
            } else if (parts.length === 2 && parts[1] === 'log') {
                const session = sessions.get(parts[0]);
                res.writeHead(session ? 200 : 404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                res.end(JSON.stringify(session
                    ? { id: session.id, rate: session.rateName, requests: session.requests }
                    : {}));
            } else if (parts.length === 2 && parts[1] === 'client-log' && req.method === 'POST') {
                const body = await _readBody(req);
                if (outDir) {
                    fs.mkdirSync(outDir, { recursive: true });
                    const session = sessions.get(parts[0]);
                    const record = JSON.parse(body.toString('utf8'));
                    record.origin = session ? { rate: session.rateName, requests: session.requests } : null;
                    fs.writeFileSync(path.join(outDir, parts[0] + '.json'), JSON.stringify(record));
                }
                res.writeHead(204, { 'Cache-Control': 'no-store' });
                res.end();
            } else if (parts.length === 3 && parts[0] === 'plan') {
                const body = JSON.stringify(_manifest(fixtures.member(parts[1], parts[2]), ''));
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                res.end(body);
            } else if (parts.length >= 5) {
                _serve(req, res, parts);
            } else {
                res.writeHead(404, { 'Cache-Control': 'no-store' });
                res.end();
            }
        }).catch((e) => {
            log.error('dodge-timing origin: ' + (e && e.stack ? e.stack : e));
            if (!res.headersSent) {
                res.writeHead(500, { 'Cache-Control': 'no-store' });
            }
            res.end();
        });
    };
}

DodgeTimingOrigin.$inject = ['config', 'logger'];

module.exports = {
    'middleware:dodge-timing-origin': ['factory', DodgeTimingOrigin]
};
