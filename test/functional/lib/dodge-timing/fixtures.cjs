/**
 * The content, members, and streams the defense-timing test plays (see origin.cjs for how they are served).
 *
 * Every member of a set is made from one source, Akamai's Big Buck Bunny, by rewriting time: a
 * member's segments carry decode times (tfdt) of their own, so its media has holes or overlaps where the
 * reference has none, or its presentation is shorter. Since no byte count changes, every member's extended
 * manifest names the same ranges, and the members put identical response sizes on the wire by construction.
 * Whatever then differs between two members' traffic is timing, and the runtime has to keep it equal.
 *
 * The defended streams are written out here: two pieces and a padding cycle per segment, a buffer
 * directive on the last of them, and trailing padding for a member whose content ends early. Each defended
 * stream is checked by the Dodge module, which refuses an extended manifest it cannot carry out.
 */

// Downloaded once into the cache.
const SOURCES = {
    bbb: { url: 'https://dash.akamaized.net/akamai/bbb_30fps/', cachePath: 'akamai/bbb_30fps' },
    // A second title, from another encoder (24 fps, its own GOP structure and init segment), so a set's
    // members can differ the way two real titles do.
    tos: { url: 'https://media.axprod.net/TestVectors/v7-Clear/', cachePath: 'axinom/v7-clear' }
};

// Video segments are 4 s (120 ticks at 30, or 96 at 24), audio segments 192512 samples at 48 kHz (4.0107 s).
// `sourceFile` names a file in a source whose names do not follow fileName().
const REPRESENTATIONS = {
    'bbb_30fps_640x360_800k': {
        type: 'video', mimeType: 'video/mp4', codecs: 'avc1.64001e', bandwidth: 1013310,
        width: 640, height: 360, timescale: 30, segmentTicks: 120, ext: 'm4v', source: 'bbb'
    },
    'bbb_30fps_640x360_1000k': {
        type: 'video', mimeType: 'video/mp4', codecs: 'avc1.64001e', bandwidth: 1254758,
        width: 640, height: 360, timescale: 30, segmentTicks: 120, ext: 'm4v', source: 'bbb'
    },
    'bbb_30fps_1024x576_2500k': {
        type: 'video', mimeType: 'video/mp4', codecs: 'avc1.64001f', bandwidth: 3134488,
        width: 1024, height: 576, timescale: 30, segmentTicks: 120, ext: 'm4v', source: 'bbb'
    },
    'bbb_a64k': {
        type: 'audio', mimeType: 'audio/mp4', codecs: 'mp4a.40.5', bandwidth: 67071,
        audioSamplingRate: 48000, timescale: 48000, segmentTicks: 192512, ext: 'm4a', source: 'bbb'
    },
    // Declared at the 1000k representation's bandwidth (1117074 in its own MPD), as a set declares one ladder.
    'tos_852x480': {
        type: 'video', mimeType: 'video/mp4', codecs: 'avc1.640028', bandwidth: 1254758,
        width: 852, height: 480, frameRate: 24, sar: '640:639', timescale: 24, segmentTicks: 96, ext: 'm4v',
        source: 'tos',
        sourceFile: (number) => '3/' + (number === 0 ? 'init.mp4' : String(number).padStart(4, '0') + '.m4s')
    }
};

const VIDEO_LOW = 'bbb_30fps_640x360_800k';
const VIDEO_HIGH = 'bbb_30fps_640x360_1000k';
const VIDEO_TOP = 'bbb_30fps_1024x576_2500k';
const AUDIO = 'bbb_a64k';
const TOS_VIDEO = 'tos_852x480';

// The reference's length in segments of each representation. Long enough for the buffer to fill and then
// for several bursts in steady state with the test's 12 s buffer target. It is also how many of each
// representation's segments the cache holds: a longer set plays them in a loop.
const SEGMENTS = 16;

// The long set's length: 25 minutes, past dash.js's long-form threshold (10 minutes by default), from the cached
// segments played 23 times over and a bit, each pass with its decode times moved on by one pass's length.
const LONG_SEGMENTS = 375;

// Where a member's segments sit later than the reference's, in seconds, by media type and segment index.
// A segment moved later leaves a hole before it and overlaps the one after it by as much, which MSE resolves
// by dropping the overlapped frames: the hole is all that remains, as at a switch between encodes that do
// not share frame boundaries. Video holes the runtime closes before the append; audio holes it does not,
// so the playhead crosses them with a seek.
const HOLE_SECONDS = 0.2;
const HOLE_INDICES = [3, 6, 9, 12];

// The holes of a member `length` segments long: at HOLE_INDICES in every pass through the cached segments.
function holes(type, length = SEGMENTS) {
    const shifts = {};
    for (let index = 0; index < length; index++) {
        if (HOLE_INDICES.indexOf(index % SEGMENTS) >= 0) {
            shifts[index] = HOLE_SECONDS;
        }
    }
    return { [type]: shifts };
}

// A member's last audio segment PAST_END_SECONDS later, as in media whose timestamps run ahead of its segments'
// declared durations. With dash.js's append window off (`useAppendWindow: false`; on, it cuts media off at the
// period's end), its audio then ends PAST_END_SECONDS past where its plan's does, and once that segment is in, the end
// of the seek bar lies further past the plan's nominal end than the half second within which a seek resumes for the
// plan's last segment (END-14, SW-11).
const PAST_END_SECONDS = 0.4;

function pastEnd(shifts = {}) {
    return Object.assign({}, shifts, { audio: Object.assign({}, shifts.audio, { [SEGMENTS - 1]: PAST_END_SECONDS }) });
}

/**
 * Sets of members that share a plan. A set's `representations` are the ones every member's MPD declares and
 * every member's extended manifest defends. Per member, `home` is the representation it plays (the others are
 * there for quality overrides and padding), `plan` names the cycles of each segment (buildStreams), `shifts`
 * the member's own decode times, and `segments` its length. A member's own `representations`, where given, are
 * what its MPD declares instead of the set's: members that are different titles declare only their own. A set's
 * `planSegments` is its plan's length, SEGMENTS unless given. In a set of several periods (`periods`), a member's
 * `periodSegments`, where given, is its length in each period, and the set's `periodRepresentations`, where given,
 * what each period declares and defends in place of the set's `representations`, which then name every file a member
 * serves.
 */
const SETS = {
    // One video representation and audio, two pieces and a padding cycle per segment.
    base: {
        representations: [VIDEO_HIGH, AUDIO],
        members: {
            reference: { home: VIDEO_HIGH, plan: 'split-decoy' },
            'video-holes': { home: VIDEO_HIGH, plan: 'split-decoy', shifts: holes('video') },
            'audio-holes': { home: VIDEO_HIGH, plan: 'split-decoy', shifts: holes('audio') },
            // Its content ends four segments early and its plan carries the rest as trailing padding.
            short: { home: VIDEO_HIGH, plan: 'split-decoy', segments: SEGMENTS - 4 },
            // Its content ends eight segments early: 32 s of trailing padding, more than the buffer target, so
            // with its playhead at the end of its content the trailing credit is the whole level, within a segment
            // of the target.
            shorter: { home: VIDEO_HIGH, plan: 'split-decoy', segments: SEGMENTS - 8 }
        }
    },
    // The base set with every member's last audio segment PAST_END_SECONDS late, so that with the append window off a
    // seek of the viewer's to the end of the seek bar once that segment is in, while the video's plan still goes out,
    // lies past the plan.
    'past-end': {
        representations: [VIDEO_HIGH, AUDIO],
        members: {
            reference: { home: VIDEO_HIGH, plan: 'split-decoy', shifts: pastEnd() },
            'video-holes': { home: VIDEO_HIGH, plan: 'split-decoy', shifts: pastEnd(holes('video')) },
            'audio-holes': { home: VIDEO_HIGH, plan: 'split-decoy', shifts: pastEnd(holes('audio')) }
        }
    },
    // Two video representations whose segments differ about threefold in size, so a member can play either
    // one with one plan: at every segment, the plan puts the low representation's segment size and then the
    // high one's on the wire. Where the members differ is the append path, which is where real members of a
    // set differ too: how much is appended (about 0.7 MB more per segment at the high representation),
    // whether the buffer directive is on a real cycle or padding, and whether the segment goes in
    // through the quality-override sandwich (changeType, alt. init, media, changeType, home init).
    append: {
        representations: [VIDEO_LOW, VIDEO_TOP, AUDIO],
        members: {
            // Plays the low representation: its real segment first, the buffer directive on padding.
            low: { home: VIDEO_LOW, plan: 'low-then-high' },
            // Plays the high representation: padding first, the buffer directive on its real segment.
            high: { home: VIDEO_TOP, plan: 'low-then-high' },
            // Plays the high representation's home but appends the low one's segment through a quality
            // override, released by the buffer directive on padding.
            override: { home: VIDEO_TOP, plan: 'override-then-decoy' }
        }
    },
    // Two video representations far enough apart that a rate which steps up and down makes ABR switch, and a
    // plan that resumes two bursts back after a switch (prefetchBursts), so switches refetch segments the
    // buffer holds at another representation: the switch guard, upgrades, and the hole closer take part.
    abr: {
        representations: [VIDEO_LOW, VIDEO_TOP, AUDIO],
        prefetchBursts: 2,
        members: {
            reference: { home: VIDEO_LOW, plan: 'split-decoy' },
            'video-holes': { home: VIDEO_LOW, plan: 'split-decoy', shifts: holes('video') },
            // Its content ends four segments early, so it trails while the reference still switches.
            short: { home: VIDEO_LOW, plan: 'split-decoy', segments: SEGMENTS - 4 }
        }
    },
    // The abr set's reference and video-holes at twice the length, for the rate that dips and recovers: with the
    // throughput averaged arithmetically, ABR switches back up about 20 s after the rate does, past where 16 segments
    // end.
    'abr-dip': {
        representations: [VIDEO_LOW, VIDEO_TOP, AUDIO],
        prefetchBursts: 2,
        planSegments: 2 * SEGMENTS,
        members: {
            reference: { home: VIDEO_LOW, plan: 'split-decoy' },
            'video-holes': { home: VIDEO_LOW, plan: 'split-decoy', shifts: holes('video', 2 * SEGMENTS) }
        }
    },
    // The abr set with quality overrides: at every other segment, the top representation's plan plays the
    // low one's segment through a quality override, with a padding cycle of its own segment's size, and every
    // plan fetches both representations' inits in its prologue, so a switch refetches inits as well as bursts
    // and a shorter member trails through override slots.
    'select-abr': {
        representations: [VIDEO_LOW, VIDEO_TOP, AUDIO],
        prefetchBursts: 2,
        members: {
            reference: { home: VIDEO_LOW, plan: 'select' },
            short: { home: VIDEO_LOW, plan: 'select', segments: SEGMENTS - 4 }
        }
    },
    // The abr set without prefetchBursts: a switch resumes at the start of the cycle group its segment is in,
    // the default resume, rather than a number of bursts back.
    'abr-default': {
        representations: [VIDEO_LOW, VIDEO_TOP, AUDIO],
        members: {
            reference: { home: VIDEO_LOW, plan: 'split-decoy' },
            'video-holes': { home: VIDEO_LOW, plan: 'split-decoy', shifts: holes('video') },
            short: { home: VIDEO_LOW, plan: 'split-decoy', segments: SEGMENTS - 4 }
        }
    },
    // Two titles from two encoders, video only (their audio segments are not one length: 4.0107 s against
    // 3.968 s), under one plan built from both titles' sizes (the pair plan). Each member's MPD declares its own
    // title alone, so nothing but the plan is shared: frame rates (30 and 24), GOP structure, init segments, and
    // where each segment's frames begin are the titles' own.
    real: {
        representations: [VIDEO_HIGH, TOS_VIDEO],
        members: {
            bbb: { home: VIDEO_HIGH, plan: 'pair', representations: [VIDEO_HIGH] },
            tos: { home: TOS_VIDEO, plan: 'pair', representations: [TOS_VIDEO] }
        }
    },
    // Two periods of eight segments each, over the same files: dash.js loads the second while the first plays, and
    // each member's extended manifest has an entry per representation and period.
    periods: {
        representations: [VIDEO_HIGH, AUDIO],
        planSegments: 8,
        periods: 2,
        members: {
            reference: { home: VIDEO_HIGH, plan: 'split-decoy' },
            'video-holes': { home: VIDEO_HIGH, plan: 'split-decoy', shifts: holes('video', 8) },
            'audio-holes': { home: VIDEO_HIGH, plan: 'split-decoy', shifts: holes('audio', 8) }
        }
    },
    // The periods set with its second period from the second title, another encoder's: the video's codec string
    // (avc1.640028 against avc1.64001e), resolution, frame rate and init segment change at the period switch, where
    // dash.js keeps the SourceBuffer. Both codecs are of one family, so dash.js does not call changeType there.
    'periods-codec': {
        representations: [VIDEO_HIGH, TOS_VIDEO, AUDIO],
        periodRepresentations: [[VIDEO_HIGH, AUDIO], [TOS_VIDEO, AUDIO]],
        planSegments: 8,
        periods: 2,
        members: {
            reference: { home: VIDEO_HIGH, plan: 'split-decoy' },
            'video-holes': { home: VIDEO_HIGH, plan: 'split-decoy', shifts: holes('video', 8) },
            'audio-holes': { home: VIDEO_HIGH, plan: 'split-decoy', shifts: holes('audio', 8) }
        }
    },
    // The periods set with members whose first period is two segments short: declared at the set's length, so the
    // second period's media sits where the reference's does, and carried to its end by trailing padding, through
    // which the member's element stands at the end of its media.
    'periods-short': {
        representations: [VIDEO_HIGH, AUDIO],
        planSegments: 8,
        periods: 2,
        members: {
            reference: { home: VIDEO_HIGH, plan: 'split-decoy' },
            'short-first': { home: VIDEO_HIGH, plan: 'split-decoy', periodSegments: [6, 8] },
            'short-first-audio-holes': {
                home: VIDEO_HIGH, plan: 'split-decoy', periodSegments: [6, 8], shifts: holes('audio', 8)
            }
        }
    },
    // The periods-short set at sixteen segments a period, its shorter members' first period six short: long enough
    // that a seek of the viewer's into that period's trailing padding leaves some of the period's plan to go out.
    'periods-long-short': {
        representations: [VIDEO_HIGH, AUDIO],
        planSegments: 16,
        periods: 2,
        members: {
            reference: { home: VIDEO_HIGH, plan: 'split-decoy' },
            'short-first': { home: VIDEO_HIGH, plan: 'split-decoy', periodSegments: [10, 16] },
            'short-first-audio-holes': {
                home: VIDEO_HIGH, plan: 'split-decoy', periodSegments: [10, 16], shifts: holes('audio', 16)
            }
        }
    },
    // The periods set with members whose last period is two segments short, declared at their own length as a single
    // period's shorter member is, and carried to the set's by trailing padding after the end of their content.
    'periods-short-last': {
        representations: [VIDEO_HIGH, AUDIO],
        planSegments: 8,
        periods: 2,
        members: {
            reference: { home: VIDEO_HIGH, plan: 'split-decoy' },
            'short-last': { home: VIDEO_HIGH, plan: 'split-decoy', periodSegments: [8, 6] },
            'short-last-audio-holes': {
                home: VIDEO_HIGH, plan: 'split-decoy', periodSegments: [8, 6], shifts: holes('audio', 8)
            }
        }
    },
    // The base set at 25 minutes, past dash.js's long-form threshold, for a run outside the default one
    // (streams/dodge-timing-long.json). Its other member has holes in its video and ends four minutes early,
    // so it trails through the last four.
    long: {
        representations: [VIDEO_HIGH, AUDIO],
        planSegments: LONG_SEGMENTS,
        members: {
            reference: { home: VIDEO_HIGH, plan: 'split-decoy' },
            'short-holes': {
                home: VIDEO_HIGH, plan: 'split-decoy', segments: LONG_SEGMENTS - 60,
                shifts: holes('video', LONG_SEGMENTS)
            }
        }
    }
};

const RATES = {
    // A fast link, as on a testbed: transfer time is short.
    c100: { latencyMs: 5, steps: [[0, 100e6]] },
    // A slower link, on which a video piece is under way for about 200 ms, long enough for a seek to land in it.
    c10: { latencyMs: 5, steps: [[0, 10e6]] },
    // A rate that falls and recovers while the buffer fills and drains.
    step: { latencyMs: 20, steps: [[0, 20e6], [15, 2.5e6], [35, 40e6], [50, 4e6]] },
    // A rate that falls once a shorter member has released all its segments and the reference has not, far
    // enough for ABR to switch down (to 3 Mbit/s, the top representation declares 3.1) and not so far that
    // the refetch outlasts the buffer.
    'late-drop': { latencyMs: 20, steps: [[0, 40e6], [40, 3e6]] },
    // Enough for the top representation, then from 20 s for the low one only, then the top again from 40 s: the
    // buffer stays at its target through the dip, so the switch back up refetches segments buffered at the low
    // representation ahead of the playhead, and better copies go in with the level at the target. The vector that
    // plays it averages the throughput samples arithmetically: dash.js's default average weights each sample by its
    // download time, so the dip's slow downloads outweigh the short ones after it, and with that average no switch
    // back up came before the plan ended.
    dip: { latencyMs: 20, steps: [[0, 20e6], [20, 2.2e6], [40, 20e6]] },
    // A rate that falls below the video's while a shorter member stands at the end of its content and recovers
    // later: 300 kbit/s carries a segment of the 1000k representation's pieces in about 22 s and of audio in about
    // 1.2 s, and none of the pieces takes as long as dash.js's fragment request timeout. The reference's playhead
    // runs out of video and waits while the member trails.
    'trailing-wait': { latencyMs: 20, steps: [[0, 100e6], [10, 300e3], [60, 100e6]] }
};

// ****************************************************************************
// ISO BMFF: the decode time of a media segment
// ****************************************************************************

/**
 * The boxes that lie one after another in `bytes`, from `start` to `end`, in order.
 *
 * MP4 files, and the init and media segments of a DASH stream, are made of boxes (ISO BMFF, the ISO base media
 * file format). A box is a header followed by a payload. The header is:
 *
 * - 4 bytes: the size of the whole box in bytes, header included, as an unsigned big-endian integer. Two values
 *   are special: 1 means the size did not fit in 32 bits and follows as the next 8 bytes (a 16-byte header), and
 *   0 means the box runs to the end of whatever contains it.
 * - 4 bytes: the box's type, four ASCII characters such as 'moof' or 'mdat'.
 *
 * Boxes follow one another with no gap, so the next box starts where the size says this one ends. Some boxes
 * hold nothing but other boxes: a media segment's 'moof' holds a 'traf' for each track, and each 'traf' holds a
 * 'tfdt', the decode time at which that track's media in the segment starts. This function reads one level;
 * to go inside a box, call it again on the box's payload, from `offset + header` to `offset + size`.
 *
 * Each box comes back as { type, offset, size, header }: where it starts in `bytes`, its whole size, and the
 * length of its header, so its payload starts at `offset + header`. A size smaller than the header, or one that
 * runs past `end`, means the bytes are not a well-formed segment, and the function throws. Fewer than 8 bytes
 * left at the end, too short to be a header, are ignored.
 */
function _boxes(bytes, start, end) {
    const found = [];
    let offset = start;
    while (offset + 8 <= end) {
        let size = bytes.readUInt32BE(offset);
        const type = bytes.toString('latin1', offset + 4, offset + 8);
        let header = 8;
        if (size === 1) {
            size = Number(bytes.readBigUInt64BE(offset + 8));
            header = 16;
        } else if (size === 0) {
            size = end - offset;
        }
        if (size < header || offset + size > end) {
            throw new Error('Malformed box ' + type + ' at ' + offset);
        }
        found.push({ type, offset, size, header });
        offset += size;
    }
    return found;
}

/**
 * A copy of a media segment whose every track fragment starts `ticks` later. Only tfdt's value changes, a
 * field of fixed width, so the copy has the source's length and every range into it gives the same bytes.
 */
function shiftDecodeTime(bytes, ticks) {
    if (!ticks) {
        return bytes;
    }
    const copy = Buffer.from(bytes);
    let shifted = 0;
    _boxes(copy, 0, copy.length).filter((box) => box.type === 'moof').forEach((moof) => {
        _boxes(copy, moof.offset + moof.header, moof.offset + moof.size).filter((box) => box.type === 'traf')
            .forEach((traf) => {
                _boxes(copy, traf.offset + traf.header, traf.offset + traf.size).filter((box) => box.type === 'tfdt')
                    .forEach((tfdt) => {
                        const at = tfdt.offset + tfdt.header + 4;
                        if (copy[tfdt.offset + tfdt.header] === 1) {
                            copy.writeBigUInt64BE(copy.readBigUInt64BE(at) + BigInt(ticks), at);
                        } else {
                            copy.writeUInt32BE(copy.readUInt32BE(at) + ticks, at);
                        }
                        shifted++;
                    });
            });
    });
    if (shifted === 0) {
        throw new Error('No tfdt to shift');
    }
    return copy;
}

// ****************************************************************************
// Members, files, and plans
// ****************************************************************************

function member(setName, memberName) {
    const set = SETS[setName];
    const m = set && set.members[memberName];
    if (!m) {
        throw new Error('Unknown member ' + setName + '/' + memberName);
    }
    return Object.assign({ segments: set.planSegments || SEGMENTS, shifts: {}, representations: set.representations },
        m, { set, setName, name: memberName });
}

// Segment index (0-based, as cycles do it) to the template's $Number$ (startNumber 1); 0 is the init.
function fileName(representationId, number) {
    return representationId + '/' + representationId + '_' + number + '.' + REPRESENTATIONS[representationId].ext;
}

// Where file `number` of a representation (0 its init) lies in its source, relative to the source's URL and cache.
function sourceFile(representationId, number) {
    const r = REPRESENTATIONS[representationId];
    return r.sourceFile ? r.sourceFile(number) : fileName(representationId, number);
}

// The cached file that a set's segment `number` plays: a set longer than the cache plays it in a loop.
function sourceNumber(number) {
    return number === 0 ? 0 : (number - 1) % SEGMENTS + 1;
}

// Every file the sets play, as { source, file }.
function sourceFiles() {
    const files = [];
    const all = new Set();
    Object.keys(SETS).forEach((name) => SETS[name].representations.forEach((id) => all.add(id)));
    all.forEach((id) => {
        for (let number = 0; number <= SEGMENTS; number++) {
            files.push({ source: REPRESENTATIONS[id].source, file: sourceFile(id, number) });
        }
    });
    return files;
}

/**
 * The bytes a member serves for a file of the source: the source's, with the member's decode-time shift
 * applied to a media segment.
 */
function memberBytes(m, representationId, number, sourceBytes) {
    if (number === 0) {
        return sourceBytes;
    }
    const representation = REPRESENTATIONS[representationId];
    const seconds = (m.shifts[representation.type] || {})[number - 1] || 0;
    const pass = Math.floor((number - 1) / SEGMENTS);
    return shiftDecodeTime(sourceBytes,
        pass * SEGMENTS * representation.segmentTicks + Math.round(seconds * representation.timescale));
}

function _segmentSeconds(m) {
    const video = REPRESENTATIONS[m.representations.find((id) => REPRESENTATIONS[id].type === 'video')];
    return video.segmentTicks / video.timescale;
}

function _duration(m) {
    return m.segments * _segmentSeconds(m);
}

// A member's length in each period of its set: its `periodSegments`, or its length in every one.
function _periodSegments(m) {
    return m.periodSegments || Array.from({ length: m.set.periods || 1 }, () => m.segments);
}

// The representations each period of a member's set declares and defends.
function _periodRepresentations(m) {
    return m.set.periodRepresentations || Array.from({ length: m.set.periods || 1 }, () => m.representations);
}

function _adaptationSet(type, ids) {
    const first = REPRESENTATIONS[ids[0]];
    const template = '   <SegmentTemplate duration="' + first.segmentTicks + '" timescale="' + first.timescale +
        '" media="$RepresentationID$/$RepresentationID$_$Number$.' + first.ext + '" startNumber="1"' +
        ' initialization="$RepresentationID$/$RepresentationID$_0.' + first.ext + '"/>';
    const representations = ids.map((id) => {
        const r = REPRESENTATIONS[id];
        if (type === 'video') {
            return '   <Representation id="' + id + '" codecs="' + r.codecs + '" bandwidth="' + r.bandwidth +
                '" width="' + r.width + '" height="' + r.height + '" frameRate="' + (r.frameRate || 30) +
                '" sar="' + (r.sar || '1:1') + '"/>';
        }
        return '   <Representation id="' + id + '" codecs="' + r.codecs + '" bandwidth="' + r.bandwidth +
            '" audioSamplingRate="' + r.audioSamplingRate + '">\n' +
            '    <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011"' +
            ' value="2"/>\n   </Representation>';
    });
    return '  <AdaptationSet mimeType="' + first.mimeType + '" contentType="' + type + '" segmentAlignment="true"' +
        ' startWithSAP="1">\n' + (type === 'audio' ? '   <Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"/>\n' : '') +
        template + '\n' + representations.join('\n') + '\n  </AdaptationSet>';
}

function _adaptationSets(ids) {
    return ['video', 'audio'].map((type) => ids.filter((id) => REPRESENTATIONS[id].type === type))
        .map((typeIds, k) => typeIds.length ? _adaptationSet(k === 0 ? 'video' : 'audio', typeIds) + '\n' : '')
        .join('');
}

function buildMpd(m, baseUrl) {
    const periodCount = m.set.periods || 1;
    const periodRepresentations = _periodRepresentations(m);
    // A set of several periods plays the member's files again in each, from the period's start. Every period but the
    // last is declared at the set's length: a member whose period is shorter carries it to its end with trailing
    // padding, and where a period ends is where the next one's media sits.
    const periodSegments = _periodSegments(m);
    const durations = periodSegments.map((n, p) =>
        (p < periodCount - 1 ? (m.set.planSegments || SEGMENTS) : n) * _segmentSeconds(m));
    const starts = durations.map((_, p) => durations.slice(0, p).reduce((a, b) => a + b, 0));
    const periods = periodCount === 1 ? ' <Period>\n' + _adaptationSets(m.representations) + ' </Period>\n'
        : durations.map((duration, p) => ' <Period id="p' + p + '" start="PT' + starts[p] + 'S" duration="PT' +
            duration + 'S">\n' + _adaptationSets(periodRepresentations[p]) + ' </Period>\n').join('');
    const total = periodCount === 1 ? _duration(m) : durations.reduce((a, b) => a + b, 0);
    return '<?xml version="1.0" encoding="utf-8"?>\n' +
        '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT' +
        total + 'S" minBufferTime="PT2S" profiles="urn:mpeg:dash:profile:isoff-live:2011">\n' +
        ' <BaseURL>' + baseUrl + '</BaseURL>\n' + periods + '</MPD>\n';
}

function _range(start, endExclusive) {
    return start + '-' + (endExclusive - 1);
}

/**
 * The smallest segment of `representationId` among the member's own (index below its length) that holds at
 * least `length` bytes, lowest index on a tie: what a padding cycle of that length downloads when it cannot
 * use the real segment at a given index.
 */
function _decoyIndex(sizes, segments, length) {
    let best = -1;
    for (let i = 0; i < segments; i++) {
        if (sizes[i] >= length && (best < 0 || sizes[i] < sizes[best])) {
            best = i;
        }
    }
    if (best < 0) {
        throw new Error('No segment of ' + segments + ' holds a ' + length + '-byte padding cycle');
    }
    return best;
}

/**
 * Each representation's plan for a member. `sizes[id][i]` is segment i's size, `initSizes[id]` the init's.
 *
 * - split-decoy: per segment a first half, a padding cycle a third of the segment long, and the second half
 *   carrying the buffer directive. Past a shorter member's end, the same lengths as trailing padding.
 * 
 * - low-then-high: per segment the low representation's segment and then the high one's, the member's own
 *   real and the other a padding cycle, the buffer directive on the second.
 * 
 * - override-then-decoy: per segment the low representation's segment through a quality override, then a
 *   padding cycle the high one's size carrying the buffer directive.
 * 
 * - select: split-decoy at the representation's own sizes at even indices; at odd ones the low representation's
 *   segment (through a quality override in the top one's plan) and a padding cycle the top one's size carrying the
 *   buffer directive, as override-then-decoy and low-then-high. Past a shorter member's end, the same lengths as
 *   trailing padding, each against the home representation.
 *
 * - pair: for the set's two titles, per segment, the smaller of their two segments and then the difference. The
 *   title with the larger segment fetches it in those two pieces, the other its whole segment and a padding cycle
 *   the difference long, and the buffer directive is on the second. The two inits likewise: the difference, then
 *   the smaller.
 *
 * `sizes[id]` holds the cached segments' sizes; a set longer than the cache plays them in a loop.
 */
function buildStreams(m, sizes, initSizes) {
    const reference = m.set.planSegments || SEGMENTS;
    const size = (id, i) => sizes[id][i % SEGMENTS];
    // A representation's segment sizes over the member's own length, which padding cycles are taken from.
    const own = (id) => Array.from({ length: m.segments }, (_, i) => size(id, i));
    return m.representations.map((id) => {
        const r = REPRESENTATIONS[id];
        const stream = { label: id, init: [], data: [] };
        if (m.set.prefetchBursts !== undefined) {
            stream.prefetchBursts = m.set.prefetchBursts;
        }
        const other = m.plan === 'pair' ? m.set.representations.find((x) => x !== id) : null;
        if (other) {
            // The difference first, then the smaller init: whole for the title whose init is the smaller, after
            // a padding cycle of its own init the difference long; in two pieces for the other.
            const difference = Math.abs(initSizes[id] - initSizes[other]);
            const smaller = Math.min(initSizes[id], initSizes[other]);
            if (initSizes[id] <= initSizes[other]) {
                if (difference > 0) {
                    stream.init.push({ range: _range(0, difference), padding: true });
                }
                stream.init.push({ range: _range(0, smaller), buffer: true });
            } else {
                stream.init.push({ range: _range(0, difference) });
                stream.init.push({ range: _range(difference, initSizes[id]), buffer: true });
            }
        } else {
            // Every init segment of the media type, in the set's order whichever is home, so members that play
            // different representations fetch the same sizes in the same order; another representation's init is
            // cached for the quality overrides and padding cycles that use it.
            m.representations.filter((x) => REPRESENTATIONS[x].type === r.type).forEach((x) => {
                const cycle = { range: _range(0, initSizes[x]), buffer: true };
                if (x !== id) {
                    cycle.quality = x;
                }
                stream.init.push(cycle);
            });
        }

        const plan = r.type === 'audio' ? 'split-decoy' : m.plan;
        for (let i = 0; i < reference; i++) {
            if (plan === 'pair') {
                const mine = size(id, i);
                const smaller = Math.min(mine, size(other, i));
                const difference = Math.abs(mine - size(other, i));
                if (difference === 0) {
                    stream.data.push({ index: i, range: _range(0, mine), buffer: true });
                } else if (mine === smaller) {
                    stream.data.push({ index: i, range: _range(0, mine) });
                    stream.data.push({
                        index: _decoyIndex(own(id), m.segments, difference),
                        range: _range(0, difference), padding: true, buffer: true
                    });
                } else {
                    stream.data.push({ index: i, range: _range(0, smaller) });
                    stream.data.push({ index: i, range: _range(smaller, mine), buffer: true });
                }
            } else if (plan === 'split-decoy') {
                const s = size(id, i);
                const half = Math.floor(s / 2);
                const third = Math.floor(s / 3);
                if (i < m.segments) {
                    stream.data.push({ index: i, range: _range(0, half) });
                    stream.data.push({ index: i, range: _range(0, third), padding: true });
                    stream.data.push({ index: i, range: _range(half, s), buffer: true });
                } else {
                    const lengths = [half, third, s - half];
                    lengths.forEach((length, k) => {
                        const cycle = {
                            index: _decoyIndex(own(id), m.segments, length),
                            range: _range(0, length),
                            padding: true
                        };
                        if (k === lengths.length - 1) {
                            cycle.buffer = true;
                        }
                        stream.data.push(cycle);
                    });
                }
            } else if (plan === 'low-then-high') {
                const low = size(VIDEO_LOW, i);
                const high = size(VIDEO_TOP, i);
                if (id === VIDEO_LOW) {
                    stream.data.push({ index: i, range: _range(0, low) });
                    stream.data.push({
                        index: i, range: _range(0, high), padding: true, quality: VIDEO_TOP, buffer: true
                    });
                } else {
                    stream.data.push({ index: i, range: _range(0, low), padding: true, quality: VIDEO_LOW });
                    stream.data.push({ index: i, range: _range(0, high), buffer: true });
                }
            } else if (plan === 'override-then-decoy') {
                const low = size(VIDEO_LOW, i);
                const high = size(VIDEO_TOP, i);
                if (id === VIDEO_LOW) {
                    stream.data.push({ index: i, range: _range(0, low) });
                    stream.data.push({
                        index: i, range: _range(0, high), padding: true, quality: VIDEO_TOP, buffer: true
                    });
                } else {
                    stream.data.push({ index: i, range: _range(0, low), quality: VIDEO_LOW });
                    stream.data.push({ index: i, range: _range(0, high), padding: true, buffer: true });
                }
            } else if (plan === 'select') {
                const mine = size(id, i);
                const half = Math.floor(mine / 2);
                // [representation, start, end, padding] per piece; the last carries the buffer directive.
                const pieces = i % 2 === 0
                    ? [[id, 0, half, false], [id, 0, Math.floor(mine / 3), true], [id, half, mine, false]]
                    : [[VIDEO_LOW, 0, size(VIDEO_LOW, i), false], [id, 0, mine, true]];
                pieces.forEach(([rep, start, end, isDecoy], k) => {
                    const cycle = i < m.segments
                        ? { index: i, range: _range(start, end) }
                        : { index: _decoyIndex(own(rep), m.segments, end - start), range: _range(0, end - start) };
                    if (isDecoy || i >= m.segments) {
                        cycle.padding = true;
                    }
                    if (rep !== id) {
                        cycle.quality = rep;
                    }
                    if (k === pieces.length - 1) {
                        cycle.buffer = true;
                    }
                    stream.data.push(cycle);
                });
            } else {
                throw new Error('Unknown plan ' + plan);
            }
        }
        return stream;
    });
}

function buildExtendedManifest(m, baseUrl, sizes, initSizes) {
    const periodCount = m.set.periods || 1;
    const periodSegments = _periodSegments(m);
    const periodRepresentations = _periodRepresentations(m);
    return {
        start: { mpd: buildMpd(m, baseUrl), base_uri: baseUrl },
        // Several periods: one entry per representation and period, each period's plan over the member's length in
        // it, with trailing padding to the set's.
        streams: periodCount === 1 ? buildStreams(m, sizes, initSizes) : [].concat(...periodSegments.map((n, p) =>
            buildStreams(Object.assign({}, m, { segments: n, representations: periodRepresentations[p] }), sizes,
                initSizes).map((stream) => Object.assign({}, stream, { period: p }))))
    };
}

module.exports = {
    SOURCES,
    REPRESENTATIONS,
    SETS,
    RATES,
    SEGMENTS,
    LONG_SEGMENTS,
    VIDEO_LOW,
    VIDEO_HIGH,
    VIDEO_TOP,
    AUDIO,
    TOS_VIDEO,
    member,
    fileName,
    sourceFile,
    sourceNumber,
    sourceFiles,
    memberBytes,
    shiftDecodeTime,
    buildMpd,
    buildExtendedManifest
};
