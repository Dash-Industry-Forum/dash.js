/**
 * A local copy of the Dodge functional tests' media, run inside karma as a middleware (test-only).
 *
 * Paths, all under /dodge-media/:
 *   fixture/<file>       an extended manifest from test/functional/content/dodge/, with its media hosts' URLs
 *                        pointing here
 *   <host>/<path>        a file of one of the media hosts below, from the cache
 *
 * The Dodge tests' extended manifests name public servers (Akamai, Axinom, the BBC, Telecom Paris). Served
 * from there, the suite depends on those files staying where they are, and every run sees a CDN's jitter. This
 * middleware keeps what the tests ask for in a cache (DODGE_MEDIA_CACHE, or the system's temp directory) and
 * answers from it, so a run needs the network only for what an earlier run did not ask for. It keeps exactly
 * what was asked: a request without a range keeps the whole file, a range request that range, and a later
 * request within what is kept is answered from the cache. An on-demand title is one file per track, hundreds
 * of megabytes, of which a test reads a few ranges, so nothing is downloaded beyond what a test asks for. With
 * DODGE_MEDIA_OFFLINE=1, it never downloads, and a request the cache cannot answer is a 404 and an error in
 * karma's log, which shows whether a cache is complete before it is copied elsewhere.
 *
 * Manifests and MPDs it serves have their media hosts' URLs rewritten to this origin; nothing else changes.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const PREFIX = '/dodge-media/';
const FIXTURES = path.join(__dirname, '..', 'content', 'dodge');

// The hosts the Dodge tests' media comes from. Other absolute URLs in a manifest (XML namespaces, scheme
// identifiers, a DVB reporting endpoint) are left alone.
const HOSTS = [
    'dash.akamaized.net',
    'vod-dash-ww-rd-live.akamaized.net',
    'media.axprod.net',
    'download.tsi.telecom-paristech.fr'
];

const TYPES = {
    '.mpd': 'application/dash+xml',
    '.json': 'application/json',
    '.xml': 'application/xml',
    '.mp4': 'video/mp4',
    '.m4s': 'video/mp4',
    '.m4v': 'video/mp4',
    '.m4a': 'audio/mp4',
    '.vtt': 'text/vtt',
    '.ttml': 'application/ttml+xml',
    '.jpg': 'image/jpeg',
    '.png': 'image/png'
};

// Rewritten, and so always kept and served whole.
const REWRITTEN = new Set(['.mpd', '.json', '.xml']);

// A kept range's file name: its first and last byte and the whole file's length.
const RANGE_FILE = /^(\d+)-(\d+)-of-(\d+)$/;

function _cacheDir(options) {
    return process.env.DODGE_MEDIA_CACHE || options.cacheDir || path.join(os.tmpdir(), 'dashjs-dodge-media');
}

function _rewrite(text, origin) {
    return HOSTS.reduce((t, host) => t.split('https://' + host + '/').join(origin + PREFIX + host + '/')
        .split('http://' + host + '/').join(origin + PREFIX + host + '/'), text);
}

// A Range header against a file of `length` bytes: { start, end }, null without one, or 'invalid'.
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

function _error(message, status) {
    return Object.assign(new Error(message), { status });
}

function DodgeMediaCache(config, logger) {
    const log = logger.create('dodge-media');
    const options = config.dodgeMediaCache || {};
    const cacheDir = _cacheDir(options);
    const offline = process.env.DODGE_MEDIA_OFFLINE === '1';
    const inFlight = new Map();
    let fetched = 0;

    function _target(host, relative) {
        const target = path.join(cacheDir, host, relative);
        if (!target.startsWith(path.join(cacheDir, host) + path.sep)) {
            throw _error('Path outside the cache: ' + relative, 400);
        }
        return target;
    }

    // What the cache holds that answers the request, as { bytes, start, total }: the whole file, or for a range
    // request a kept range that contains it. Null when it holds neither.
    function _cached(target, rangeHeader) {
        if (fs.existsSync(target)) {
            const bytes = fs.readFileSync(target);
            return { bytes, start: 0, total: bytes.length };
        }
        const dir = target + '.ranges';
        if (!rangeHeader || !fs.existsSync(dir)) {
            return null;
        }
        for (const name of fs.readdirSync(dir)) {
            const kept = RANGE_FILE.exec(name);
            if (!kept) {
                continue;
            }
            const [start, end, total] = kept.slice(1).map(Number);
            const wanted = _parseRange(rangeHeader, total);
            if (wanted && wanted !== 'invalid' && wanted.start >= start && wanted.end <= end) {
                return { bytes: fs.readFileSync(path.join(dir, name)), start, total };
            }
        }
        return null;
    }

    // Ask the host for what the request asks for, keep it, and return it as _cached does.
    async function _download(host, relative, target, rangeHeader) {
        const headers = { 'Accept-Encoding': 'identity' };
        if (rangeHeader) {
            headers.Range = rangeHeader;
        }
        const response = await fetch('https://' + host + '/' + relative, { headers });
        if (response.status !== 200 && response.status !== 206) {
            throw _error('HTTP ' + response.status + ' from ' + host + '/' + relative, response.status);
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        let kept;
        let file;
        if (response.status === 200) {
            kept = { bytes, start: 0, total: bytes.length };
            file = target;
        } else {
            const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
            if (!range) {
                throw _error('No Content-Range from ' + host + '/' + relative, 502);
            }
            kept = { bytes, start: Number(range[1]), total: Number(range[3]) };
            file = path.join(target + '.ranges', range[1] + '-' + range[2] + '-of-' + range[3]);
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file + '.part', bytes);
        fs.renameSync(file + '.part', file);
        fetched++;
        if (fetched % 50 === 1) {
            log.info('dodge-media: ' + fetched + ' download(s) kept in ' + cacheDir);
        }
        return kept;
    }

    function _send(req, res, kept, extension, origin) {
        const common = {
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Expose-Headers': 'Content-Range, Content-Length',
            'Content-Type': TYPES[extension] || 'application/octet-stream',
            'Accept-Ranges': 'bytes'
        };
        const body = REWRITTEN.has(extension) ? Buffer.from(_rewrite(kept.bytes.toString('utf8'), origin)) : kept.bytes;
        const total = REWRITTEN.has(extension) ? body.length : kept.total;
        const range = _parseRange(req.headers.range, total);
        if (range === 'invalid') {
            res.writeHead(416, Object.assign({ 'Content-Range': 'bytes */' + total }, common));
            res.end();
            return;
        }
        const part = range ? body.subarray(range.start - kept.start, range.end - kept.start + 1) : body;
        const headers = Object.assign({ 'Content-Length': part.length }, common);
        if (range) {
            headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + total;
        }
        res.writeHead(range ? 206 : 200, headers);
        res.end(req.method === 'HEAD' ? undefined : part);
    }

    async function _answer(req, res, host, relative, extension, origin) {
        if (host === 'fixture' && /^[\w.-]+\.exmfst\.json$/.test(relative)) {
            const fixture = path.join(FIXTURES, relative);
            if (!fs.existsSync(fixture)) {
                throw _error('No fixture ' + relative, 404);
            }
            const bytes = fs.readFileSync(fixture);
            _send(req, res, { bytes, start: 0, total: bytes.length }, extension, origin);
            return;
        }
        if (HOSTS.indexOf(host) < 0 || relative.length === 0) {
            throw _error('Not a media host: ' + host, 404);
        }
        const target = _target(host, relative);
        // Rewritten files are kept whole; a range of one is cut from the rewritten text.
        const rangeHeader = REWRITTEN.has(extension) ? null : req.headers.range;
        let kept = _cached(target, rangeHeader);
        if (!kept) {
            if (offline) {
                log.error('dodge-media: ' + host + '/' + relative + (rangeHeader ? ' ' + rangeHeader : '') +
                    ' is not in the cache ' + cacheDir + ' (offline)');
                throw _error('Not cached', 404);
            }
            const key = target + '|' + (rangeHeader || '');
            if (!inFlight.has(key)) {
                inFlight.set(key, _download(host, relative, target, rangeHeader).finally(() => inFlight.delete(key)));
            }
            kept = await inFlight.get(key);
        }
        _send(req, res, kept, extension, origin);
    }

    return function (req, res, next) {
        const url = req.url.split('?')[0];
        if (url.indexOf(PREFIX) !== 0) {
            next();
            return;
        }
        const origin = 'http://' + req.headers.host;
        const parts = decodeURIComponent(url.substring(PREFIX.length)).split('/');
        const host = parts.shift();
        const relative = parts.join('/');
        _answer(req, res, host, relative, path.extname(relative).toLowerCase(), origin).catch((e) => {
            if (!e.status || e.status >= 500) {
                log.error('dodge-media: ' + (e && e.stack ? e.stack : e));
            }
            if (!res.headersSent) {
                res.writeHead(e.status || 500, { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
            }
            res.end();
        });
    };
}

DodgeMediaCache.$inject = ['config', 'logger'];

module.exports = {
    'middleware:dodge-media-cache': ['factory', DodgeMediaCache]
};
