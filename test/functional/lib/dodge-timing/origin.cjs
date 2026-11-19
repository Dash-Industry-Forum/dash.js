/**
 * A local origin for the defense-timing test, run inside karma as a middleware (test-only).
 *
 * Paths, all under /dodge-timing/:
 *   <session>/<rate>/<set>/<member>/manifest.json   the member's extended manifest
 *   <session>/<rate>/<set>/<member>/plain.mpd       the member's MPD alone, played undefended
 *   <session>/<rate>/<set>/<member>/<rep>/<file>    a segment, with the member's decode times
 *   <session>/log                                   what the origin saw of that session, as JSON
 *   <session>/client-log  (POST)                    the page's own record, written to DODGE_TIMING_OUT if set
 *   ready                                           answers once the source content is cached
 *
 * Why an origin of its own: a timing comparison between two members needs both played over the same network,
 * and a public CDN's jitter is larger than the effects that matter here (tens of milliseconds). Each session
 * gets a link of its own, paced at the rate profile its path names, starting at its first request, so two
 * sessions of one rate see the same throughput at the same point of playback. Requests share the link in
 * the order their bytes were reserved, as concurrent responses share a real one.
 *
 * The source is downloaded once into a cache (DODGE_TIMING_CACHE, or the system's temp directory), never
 * into the repository.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { performance } = require('perf_hooks');
const fixtures = require('./fixtures.cjs');

const PREFIX = '/dodge-timing/';
const CHUNK_BYTES = 32 * 1024;

function _cacheDir(config) {
    return process.env.DODGE_TIMING_CACHE || (config && config.cacheDir) ||
        path.join(os.tmpdir(), 'dashjs-dodge-timing');
}

async function _download(cacheDir, log) {
    const files = fixtures.sourceFiles();
    for (const file of files) {
        const target = path.join(cacheDir, fixtures.SOURCE.cachePath, file);
        if (fs.existsSync(target)) {
            continue;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const response = await fetch(fixtures.SOURCE.url + file);
        if (!response.ok) {
            throw new Error('Could not download ' + file + ': HTTP ' + response.status);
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

    function _source(file) {
        if (!sourceCache.has(file)) {
            sourceCache.set(file, fs.readFileSync(path.join(cacheDir, fixtures.SOURCE.cachePath, file)));
        }
        return sourceCache.get(file);
    }

    function _sizes() {
        const sizes = {};
        const initSizes = {};
        Object.keys(fixtures.REPRESENTATIONS).forEach((id) => {
            initSizes[id] = _source(fixtures.fileName(id, 0)).length;
            sizes[id] = [];
            for (let number = 1; number <= fixtures.SEGMENTS; number++) {
                sizes[id].push(_source(fixtures.fileName(id, number)).length);
            }
        });
        return { sizes, initSizes };
    }

    function _session(id, rateName) {
        if (!sessions.has(id)) {
            const rate = fixtures.RATES[rateName];
            if (!rate) {
                throw new Error('Unknown rate ' + rateName);
            }
            sessions.set(id, { id, rateName, rate, startMs: performance.now(), linkFreeMs: 0, requests: [] });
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
     * Answer after the link's latency and pace the body on the session's link: each chunk is reserved on the
     * link at the rate in force when its transmission starts, and written when that transmission would end.
     */
    function _sendPaced(session, entry, res, status, headers, body) {
        const now = () => performance.now();
        setTimeout(() => {
            res.writeHead(status, headers);
            entry.headersMs = now() - session.startMs;
            let offset = 0;
            const next = () => {
                if (offset >= body.length) {
                    res.end();
                    entry.endMs = now() - session.startMs;
                    return;
                }
                const n = Math.min(CHUNK_BYTES, body.length - offset);
                const startMs = Math.max(now(), session.linkFreeMs);
                const bitsPerSecond = _rateAt(session.rate.steps, (startMs - session.startMs) / 1000);
                session.linkFreeMs = startMs + n * 8 / bitsPerSecond * 1000;
                const chunk = body.subarray(offset, offset + n);
                offset += n;
                setTimeout(() => {
                    res.write(chunk);
                    next();
                }, Math.max(0, session.linkFreeMs - now()));
            };
            next();
        }, session.rate.latencyMs);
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

        if (rest.length === 1 && (rest[0] === 'manifest.json' || rest[0] === 'plain.mpd')) {
            const { sizes, initSizes } = _sizes();
            const body = Buffer.from(rest[0] === 'manifest.json'
                ? JSON.stringify(fixtures.buildExtendedManifest(m, baseUrl, sizes, initSizes))
                : fixtures.buildMpd(m, baseUrl));
            entry.status = 200;
            entry.bytes = body.length;
            _sendPaced(session, entry, res, 200, Object.assign({
                'Content-Type': rest[0] === 'manifest.json' ? 'application/json' : 'application/dash+xml',
                'Content-Length': body.length
            }, common), body);
            return;
        }

        const match = rest.length === 2 && /^(.+)_(\d+)\.(m4v|m4a)$/.exec(rest[1]);
        if (!match || match[1] !== rest[0] || !fixtures.REPRESENTATIONS[rest[0]] ||
                m.set.representations.indexOf(rest[0]) < 0) {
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
        const whole = fixtures.memberBytes(m, rest[0], number, _source(fixtures.fileName(rest[0], number)));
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
