import Constants from '../../src/Constants.js';
import Utils from '../../src/Utils.js';
import { expect } from 'chai';

import {
    bufferDirectiveDifference,
    coinTossDirectives,
    endedMs,
    longestStillMs,
    plateauParity,
    periodSwitchesMs,
    playbackEndedEvents,
    playSession,
    representationSequence,
    sameSizes,
    sendDeltas,
    summarize,
    wireSequence
} from '../common/dodge-timing.js';

/**
 * Members of an anonymity set must be indistinguishable by when their requests go out, not only by their
 * sizes. This test plays members that differ outside their extended manifests' defended streams (holes in
 * the video or the audio, a presentation that ends early, how big a segment is and the path it takes into
 * the SourceBuffer, and two different titles) under identical, controlled network conditions, and compares
 * them request-by-request, through what a viewer and a page do: seeks, quality switches, and a plan
 * delivered in batches while it plays.
 *
 * Run it on its own, not with the other functional tests, one browser at a time: it compares
 * sessions to the millisecond, and anything else running on the machine adds noise to them.
 *
 *   npx karma start test/functional/config/karma.functional.conf.cjs \
 *       --configfile=local-timing --streamsfile=dodge-timing
 *
 * --configfile=local-timing-firefox runs it in Firefox, with Safe Browsing off: Firefox checks a URL whose hash
 * prefix is on its lists with a request to Google before it hands the response to the page, and with padded URLs,
 * each one new, that is about one request in 600, 47 to 69 ms late, wherever the draw puts it.
 * --streamsfile=dodge-timing-long runs a set of two 25-minute members instead (about two hours), past dash.js's
 * long-form threshold, which the default run's one-minute members do not reach.
 *
 * The stream file turns on a local origin (test/functional/lib/dodge-timing/origin.cjs) that serves
 * Akamai's Big Buck Bunny and Axinom's Tears of Steel from a cache (DODGE_TIMING_CACHE, downloaded on first use)
 * at a paced rate, rewritten per member. DODGE_TIMING_OUT, if set, is where the origin writes each session's full
 * record. The default run takes about 70 minutes.
 *
 * A vector names its set and members, the rate, and how long the reference plays (`durationS`, and `playS` where seeks
 * or pauses make a session longer), and may add a viewer's seeks (`seeks`) and pauses (`pauses`), a plan delivered as a
 * seed and batches (`progressive`), settings for every member or one (`settings`, `memberSettings`), and, for members
 * that are different titles, `representationsByRole` (compare which representation each request goes to as the member's
 * own or another, since they share none). A set of several periods names their number (`periods`), and each member must
 * go on to the next period when the reference does.
 *
 * With the schedule's random wait off, the defended schedule is deterministic, so a leak shows as a
 * difference rather than as a shifted distribution. Three comparisons, each against what two sessions of
 * the reference differ by in the same run (the calibration pair):
 *
 * - The buffer level, in every vector. Where the buffered media ends against the wall clock since playback
 *   began must move by the same steps at the same points in every member, up to the first stall.
 * 
 * - Every request's send time, in a vector with `compareSendTimes`. dash.js's scheduler looks at the
 *   buffer level every 500 ms, which turns a small difference in the level into either nothing or half a
 *   second, and which can make two sessions of one member drift apart. Such a vector shortens the poll
 *   (streaming.scheduling.defaultTimeout) so that a burst follows the level within a few milliseconds.
 * 
 * - The delay from each buffer directive's response to the next request, in a vector with `compareBufferDirectives`,
 *   which keeps dash.js's poll. Whatever runs between a response and the timer that sends the next request (the
 *   release's append, the hole closer, a quality override's SourceBuffer operations) shows here. At dash.js's
 *   poll, that delay sets the phase of every poll that follows, so it moves the next burst as well.
 *
 * A positive control, the reference and a member with holes played as plain MPDs, has to exceed the
 * tolerance by a large margin in the same run, which shows the comparison can see a leak of the size
 * that matters on this machine.
 */

const TESTCASE = Constants.TESTCASES.DODGE.DEFENSE_TIMING;

// TOLERANCE_FACTOR and CONTROL_MARGIN are thresholds on timing differences from opposite sides.
//
// TOLERANCE_FACTOR is the ceiling for defended members ('Each member sends every request when the reference
// does'). The tolerance is TOLERANCE_FACTOR times the calibration pair's largest send-time difference (what two
// sessions of the reference differ by in this run), and never less than MIN_TOLERANCE_MS. A member fails when any
// of its requests leaves further than that from the reference's in every one of its repetitions (_inEveryRepetition).
// The tolerance grows with the run's noise.
const TOLERANCE_FACTOR = 2;

// CONTROL_MARGIN is the floor for the positive control ('The positive control, played undefended, differs
// by much more than the tolerance'). The undefended pair must differ by more than CONTROL_MARGIN times the
// tolerances the members are held to: this run's send-time tolerance and LEVEL_TOLERANCE_MS for the level.
// That shows the comparison, as calibrated in this run, can see a leak; a noisy calibration pair raises
// the control's bar along with the members' tolerance.
const CONTROL_MARGIN = 3;

// The smallest tolerance on a send-time difference. In experiments with Dodge under different bandwidth
// conditions, only timing differences of about 60 ms or more have identified members of a set.
const MIN_TOLERANCE_MS = 25;

// The level: the largest difference between two members' plateaus, and the largest movement within one.
// What two sessions of one member show is about a millisecond (the clock's start and the event loop).
const LEVEL_TOLERANCE_MS = 10;

// The delay after a buffer directive: a member's mean difference from the reference fails when it is both this
// large and this many standard errors from zero. A millisecond per buffer directive, accumulated into the
// scheduler's poll phase, has been enough to identify members of a set.
const BUFFER_DIRECTIVE_TOLERANCE_MS = 0.5;
const BUFFER_DIRECTIVE_T = 4;

// Flips, buffer directives after which a member's next burst left a poll before or after the reference's. Where
// the level reaches the target within a millisecond or so of a poll, the side a session falls on is chance: there
// the reference's repetitions, or the member's, disagree among themselves, and those buffer directives are set
// aside. A member fails with more than FLIP_ALLOWANCE flips at the rest, which one buffer directive a poll
// from the reference's in each of three repetitions exceeds.
const FLIP_ALLOWANCE = 2;

// How many calibration pairs (the reference against itself in consecutive sessions) set a vector's tolerances: the
// reference is played this many times and once more, beside its members' repetitions where it has fewer. One pair
// let a quiet run set a tolerance tight enough for the run's own noise to fail members: one gave 25.6 ms where the
// same vector's earlier runs gave 28 to 104.
const CALIBRATION_PAIRS = 3;

// The warm-up before a run's first vector lasts this long, in as many uncompared sessions as that takes. Besides
// the first session's slow start, Firefox holds an occasional request 200 to 300 ms between the page's send and its
// arrival at the test origin, but only in its first minute: in 58 runs of this suite (1,799 sessions) every such
// hold came within 57 s of the run's first session. In a compared reference session, a hold delays that session's
// later requests by as much, the calibration pair takes the delay into the tolerance, and the positive control falls
// short of a bar three times that.
const WARM_UP_S = 120;

// A still longer than this is a frozen picture.
const FROZEN_MS = 3000;

const MEDIA_TYPES = ['video', 'audio'];

const DEFAULT_SETTINGS = {
    streaming: {
        abr: { autoSwitchBitrate: { video: false, audio: false } },
        // A short target puts most of the presentation in steady state, where the scheduler's poll and the
        // buffer level decide every burst.
        buffer: { bufferTimeDefault: 12, bufferTimeAtTopQuality: 12 }
    },
    dodge: { scheduleWaitRandom: 0 }
};

function _merge(target, source) {
    Object.keys(source || {}).forEach((key) => {
        if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
            target[key] = _merge(target[key] && typeof target[key] === 'object' ? target[key] : {}, source[key]);
        } else {
            target[key] = source[key];
        }
    });
    return target;
}

function _settings(timing, member) {
    const settings = _merge({}, DEFAULT_SETTINGS);
    _merge(settings, timing.settings);
    _merge(settings, (timing.memberSettings || {})[member]);
    return settings;
}

function _pollMs(timing) {
    const scheduling = timing.settings && timing.settings.streaming && timing.settings.streaming.scheduling;
    return scheduling && scheduling.defaultTimeout !== undefined ? scheduling.defaultTimeout : 500;
}

// Expect no failures, except that failures of open members alone mark the test pending.
function _expectNone(test, timing, failures, message) {
    const open = timing.openMembers || {};
    const closed = failures.filter((f) => !open[f.label]);
    if (failures.length > 0 && closed.length === 0) {
        _report('open', { failures: failures.map((f) => f.text), reasons: failures.map((f) => open[f.label]) });
        test.skip();
    }
    expect(closed.map((f) => f.text), message + closed.map((f) => f.text).join('; ')).to.be.empty;
}

// The failures a member shows in every one of its repetitions, for one media type. A browser delays a session now and
// then, the reference's as often as a member's: after about one seek in seven Chrome hands a response to the page 20
// to 40 ms after the origin has written it, or takes as long over a switch to another period, and everything that
// session sends after it follows by as much. Held to a tolerance set by three calibration pairs, such a session failed
// one comparison or another in every full run in Chrome (in 11 runs of 1 to 8 December, the level check failed 35 of
// 485 vector runs, 32 of them in one repetition alone). A difference the member brings with it is there in each of its
// sessions. Each failure carries the pair's member, media type and repetition; `compared` counts the comparisons made
// for each member and media type.
function _inEveryRepetition(failures, compared) {
    const byKey = new Map();
    failures.forEach((f) => {
        const key = f.label + ' ' + f.type;
        if (!byKey.has(key)) {
            byKey.set(key, []);
        }
        byKey.get(key).push(f);
    });
    const kept = [];
    byKey.forEach((list, key) => {
        if (new Set(list.map((f) => f.repetition)).size >= (compared.get(key) || 0)) {
            kept.push({ label: list[0].label, text: list.map((f) => f.text).join('; ') });
        }
    });
    return kept;
}

function _report(label, value) {
    // One line per figure, so a run's log can be read back without the browser.
    console.log('DODGE-TIMING ' + label + ' ' + JSON.stringify(value));
}

function _round(value) {
    return typeof value === 'number' ? Math.round(value * 10) / 10 : value;
}

let warmUpScheduled = false;

// filtered so it doesn't run with the other functional tests
Utils.getTestvectorsForTestcase(TESTCASE).filter((item) => item.timing).forEach((item) => {
    const timing = item.timing;
    const pollMs = _pollMs(timing);

    describe(`${TESTCASE} - ${item.name}`, function () {
        this.timeout(((timing.playS || timing.durationS) + 90) * 1000);

        const plan = [];
        const referenceSessions = Math.max(timing.repetitions, CALIBRATION_PAIRS + 1);
        for (let r = 0; r < referenceSessions; r++) {
            plan.push({ member: timing.reference, kind: 'defended', repetition: r });
            if (r >= timing.repetitions) {
                continue;
            }
            timing.members.forEach((member) => plan.push({ member, kind: 'defended', repetition: r }));
            // plainControl names the member of the positive control. It and the reference are played again as
            // plain MPDs, without their extended manifests, so nothing hides how they differ (here, the member's
            // holes), and their timing must differ by far more than the tolerance.
            if (timing.plainControl) {
                plan.push({ member: timing.reference, kind: 'plain', repetition: r });
                plan.push({ member: timing.plainControl, kind: 'plain', repetition: r });
            }
        }
        const records = [];
        const find = (member, kind, repetition) => records.find((record, k) => record &&
            plan[k].member === member && plan[k].kind === kind && plan[k].repetition === repetition);

        // Every pair the test compares: the reference against itself in consecutive repetitions, which is
        // the noise floor, and each member against the reference of its own repetition.
        const pairs = (kind = 'defended') => {
            const list = [];
            for (let r = 0; r < referenceSessions; r++) {
                const reference = find(timing.reference, kind, r);
                if (r > 0) {
                    list.push({ label: 'calibration', calibration: true, repetition: r,
                        a: find(timing.reference, kind, r - 1), b: reference });
                }
                timing.members.forEach((member) => {
                    list.push({ label: member, calibration: false, repetition: r, a: reference,
                        b: find(member, kind, r) });
                });
            }
            return list.filter((p) => p.a && p.b);
        };

        // This run's send-time tolerance: TOLERANCE_FACTOR times the calibration pair's largest send-time
        // difference, never less than MIN_TOLERANCE_MS. The members are held to it, and the positive control
        // has to exceed it CONTROL_MARGIN times over.
        const sendTolerance = () => {
            let calibrationMs = 0;
            pairs().filter((pair) => pair.calibration).forEach((pair) => {
                MEDIA_TYPES.forEach((type) => {
                    const deltas = sendDeltas(wireSequence(pair.a, type), wireSequence(pair.b, type));
                    calibrationMs = Math.max(calibrationMs, summarize(deltas).max);
                });
            });
            return { calibrationMs, toleranceMs: Math.max(MIN_TOLERANCE_MS, TOLERANCE_FACTOR * calibrationMs) };
        };

        const _options = (member, kind) => ({
            set: timing.set,
            member,
            kind,
            rate: timing.rate,
            settings: _settings(timing, member),
            durationS: timing.durationS,
            playS: timing.playS,
            seek: timing.seek,
            seeks: timing.seeks,
            pauses: timing.pauses,
            progressive: timing.progressive
        });

        if (!warmUpScheduled) {
            warmUpScheduled = true;
            // The first session in a fresh browser starts slowly (the audio output, the decoders, etc.),
            // which would be reflected in the first comparison.
            it('Warm-up sessions (not compared)', async function () {
                this.timeout((WARM_UP_S + (timing.playS || timing.durationS) + 90) * 1000);
                const startMs = performance.now();
                let elapsedS = 0;
                while (elapsedS < WARM_UP_S) {
                    const limitS = Math.max(10, Math.ceil(WARM_UP_S - elapsedS));
                    const options = Object.assign(_options(timing.reference, 'defended'), { limitS });
                    const record = await playSession(item, options);
                    expect(record.requests.length, 'A warm-up session sent nothing').to.be.above(0);
                    elapsedS = (performance.now() - startMs) / 1000;
                }
            });
        }

        plan.forEach((session, k) => {
            it(`Session ${k + 1}: ${session.kind} ${session.member} (repetition ${session.repetition + 1})`, async () => {
                const record = await playSession(item, _options(session.member, session.kind));
                records[k] = record;
                _report('session', {
                    vector: item.name, member: session.member, kind: session.kind, repetition: session.repetition,
                    sessionId: record.sessionId, requests: record.requests.length, ended: record.ended,
                    stillMs: Math.round(longestStillMs(record)), errors: record.errors
                });
                expect(record.requests.length, 'The session sent nothing').to.be.above(0);
                expect(record.ended, 'The session did not reach the end of its presentation').to.be.true;
                expect(record.errors, 'The player reported errors').to.be.empty;
                // A seek made while a request was under way (`underway`) cuts that request off, and the stream sends
                // it again first after the seek, its init cycles aside, as it sends a failed one again (SW-11,
                // STALL-3). Not sent then, its segment went in without it, and dash.js's own end of the stream
                // fetched it again only seconds later.
                record.events.filter((e) => e.name === 'SEEK' && e.underway).forEach((seek) => {
                    const fileOf = (r) => (r.path || '').split('/').pop();
                    const file = fileOf(seek.underway);
                    const label = `${file} ${seek.underway.range}`;
                    const isCut = (r) => fileOf(r) === file && r.range === seek.underway.range;
                    expect(seek.underway.open, `${label} was answered before the seek`).to.be.true;
                    const cut = record.requests.find((r) => isCut(r) && r.sendMs < seek.ms);
                    expect(cut.status || 0, `${label} was answered after the seek`).to.equal(0);
                    const extension = '.' + file.split('.').pop();
                    const next = record.requests.find((r) => r.sendMs > seek.ms && fileOf(r).endsWith(extension) &&
                        !/_0\.\w+$/.test(fileOf(r)));
                    expect(!!next && isCut(next), `${label}, cut off by the seek, was not the stream's first request ` +
                        `after it (${next ? fileOf(next) + ' ' + next.range : 'none'})`).to.be.true;
                });
                // A switch the page made at a seek (`switchAfter`) is to send its first request once dash.js has
                // handled the seek, as one ABR decides in the moment between them does, or the vector does not test
                // that case.
                record.events.filter((e) => e.name === 'SEEK' && e.switchAfter).forEach((seek) => {
                    expect(seek.switchedTo, 'The page found no other video representation to switch to').to.exist;
                    const seeking = record.events.find((e) => e.name === 'PLAYBACK_SEEKING' && e.ms >= seek.ms);
                    const first = record.requests.find((r) => r.sendMs >= seek.ms &&
                        (r.path || '').split('/').pop().startsWith(seek.switchedTo + '_'));
                    expect(!!seeking && !!first && first.sendMs > seeking.ms, `The switch to ${seek.switchedTo} ` +
                        'sent its first request before dash.js handled the seek, or none').to.be.true;
                });
            });
        });

        it('The members put the same response sizes on the wire, in the same order, per media type', () => {
            pairs().forEach((pair) => {
                MEDIA_TYPES.forEach((type) => {
                    const sizes = sameSizes(wireSequence(pair.a, type), wireSequence(pair.b, type));
                    expect(sizes.equal, `${pair.label}'s ${type} response sizes differ: ${JSON.stringify(sizes)}`)
                        .to.be.true;
                });
            });
        });

        it('The members fetch the same representations at the same requests', () => {
            pairs().forEach((pair) => {
                MEDIA_TYPES.forEach((type) => {
                    const a = representationSequence(pair.a, type, !!timing.representationsByRole);
                    const b = representationSequence(pair.b, type, !!timing.representationsByRole);
                    const at = a.findIndex((id, i) => id !== b[i]);
                    expect(at, `${pair.label}'s ${type} representations part at request ${at}: ` +
                        `${a.slice(Math.max(0, at - 2), at + 3)} against ${b.slice(Math.max(0, at - 2), at + 3)}`)
                        .to.equal(-1);
                });
            });
        });

        it('The members\' buffer levels move by the same steps at the same points', function () {
            const failures = [];
            // After a seek of the viewer's, every session's level is measured from the response that releases
            // the target's segment, whose arrival varies by some milliseconds in every session, the reference's
            // included; so too after a switch to another period that resets the element, and after a pause, whose
            // length is the browser's moment of `pause` and `play` as well as the test's. There, the members are
            // held to TOLERANCE_FACTOR times what the calibration pair differs by, as send times are.
            let calibrationAfterSeekMs = 0;
            pairs().filter((pair) => pair.calibration).forEach((pair) => {
                MEDIA_TYPES.forEach((type) => {
                    calibrationAfterSeekMs = Math.max(calibrationAfterSeekMs,
                        plateauParity(pair.a, pair.b, type).afterSeekValueMs);
                });
            });
            const afterSeekToleranceMs = Math.max(LEVEL_TOLERANCE_MS, TOLERANCE_FACTOR * calibrationAfterSeekMs);
            // A calibration pair over a tolerance shows a noisy session of the reference's, not a difference between
            // members: it is reported and fails nothing (_inEveryRepetition).
            const compared = new Map();
            pairs().forEach((pair) => {
                MEDIA_TYPES.forEach((type) => {
                    const parity = plateauParity(pair.a, pair.b, type);
                    _report('level', { vector: item.name, pair: pair.label, type, n: parity.n, counts: parity.counts,
                        valueMs: _round(parity.valueMs), afterSeekValueMs: _round(parity.afterSeekValueMs),
                        afterSeekToleranceMs: _round(afterSeekToleranceMs), spreadMs: _round(parity.spreadMs),
                        at: parity.at, streamId: parity.streamId, untilMs: _round(parity.untilMs) });
                    if (pair.calibration) {
                        return;
                    }
                    // Compared as far as both sessions go: a member whose content ends early ends its session
                    // when its trailing padding is done, while the reference plays on. A plateau missing in the
                    // middle shows as a difference of a whole segment.
                    const key = pair.label + ' ' + type;
                    compared.set(key, (compared.get(key) || 0) + 1);
                    if (parity.valueMs > LEVEL_TOLERANCE_MS || parity.spreadMs > LEVEL_TOLERANCE_MS ||
                            parity.afterSeekValueMs > afterSeekToleranceMs) {
                        failures.push({ label: pair.label, type, repetition: pair.repetition,
                            text: `${pair.label} ${type} (repetition ${pair.repetition + 1}): ` +
                                JSON.stringify(parity) });
                    }
                });
            });
            _expectNone(this, timing, _inEveryRepetition(failures, compared), 'Buffer levels differ: ');
        });

        it('Each member sends the request after a buffer directive as long after its response as the reference does', function () {
            const failures = [];
            // Only at dash.js's own poll: the next request then leaves on the first tick after the buffer
            // directive unless the level calls for the next burst later, so the delay is the wait plus what ran
            // before the timer was armed. With a poll of a few milliseconds it is mostly where the level crossed
            // the target, and the comparison is reported but not asserted.
            const asserted = !!timing.compareBufferDirectives;
            // Pooled over the repetitions: what a member's media does to a buffer directive is the same every time.
            const byLabel = new Map();
            pairs().forEach((pair) => {
                byLabel.set(pair.label, (byLabel.get(pair.label) || []).concat([[pair.a, pair.b]]));
            });
            const sessionsOf = (member) => {
                const sessions = [];
                for (let r = 0; r < timing.repetitions; r++) {
                    sessions.push(find(member, 'defended', r));
                }
                return sessions.filter(Boolean);
            };
            const flips = new Map();
            byLabel.forEach((sessionPairs, label) => {
                MEDIA_TYPES.forEach((type) => {
                    const setAside = coinTossDirectives(sessionsOf(timing.reference), type, pollMs);
                    if (label !== 'calibration') {
                        coinTossDirectives(sessionsOf(label), type, pollMs).forEach((cycle) => setAside.add(cycle));
                    }
                    const d = bufferDirectiveDifference(sessionPairs, type, pollMs, setAside);
                    flips.set(label + ' ' + type, d.flips);
                    _report('buffer-directive', { vector: item.name, pair: label, type, n: d.n, flips: d.flips,
                        setAside: [...setAside].sort((x, y) => x - y), meanMs: _round(d.meanMs), seMs: _round(d.seMs),
                        sdMs: _round(d.sdMs) });
                    if (asserted && d.n > 1 && Math.abs(d.meanMs) > BUFFER_DIRECTIVE_TOLERANCE_MS &&
                            Math.abs(d.meanMs) > BUFFER_DIRECTIVE_T * d.seMs) {
                        failures.push({ label, text: `${label} ${type}: ${d.meanMs.toFixed(2)} ms ` +
                            `per buffer directive (standard error ${d.seMs.toFixed(2)}, ${d.n} buffer directives)` });
                    }
                });
            });
            // Flips are left out of the mean above; a member with more of them than FLIP_ALLOWANCE, where neither
            // its repetitions nor the reference's disagree, puts its bursts a poll from the reference's.
            byLabel.forEach((sessionPairs, label) => {
                if (label === 'calibration' || !asserted) {
                    return;
                }
                MEDIA_TYPES.forEach((type) => {
                    const memberFlips = flips.get(label + ' ' + type) || 0;
                    if (memberFlips > FLIP_ALLOWANCE) {
                        failures.push({ label, text: `${label} ${type}: ${memberFlips} buffer directives a poll ` +
                            `from the reference's` });
                    }
                });
            });
            _expectNone(this, timing, failures, 'Delays after buffer directives differ: ');
        });

        it('Each member sends every request when the reference does', function () {
            const reports = pairs().map((pair) => {
                const report = { pair: pair.label, calibration: pair.calibration, repetition: pair.repetition,
                    types: {} };
                MEDIA_TYPES.forEach((type) => {
                    const deltas = sendDeltas(wireSequence(pair.a, type), wireSequence(pair.b, type));
                    report.types[type] = { summary: summarize(deltas), deltas: deltas.map(Math.round) };
                });
                _report('wire', Object.assign({ vector: item.name, pollMs }, report));
                return report;
            });
            const { calibrationMs, toleranceMs } = sendTolerance();
            _report('tolerance', { vector: item.name, pollMs, calibrationMs: _round(calibrationMs), toleranceMs: _round(toleranceMs) });
            if (!timing.compareSendTimes) {
                // At dash.js's own poll, two sessions of one member already differ by whole polls now and
                // then; the level and buffer directive comparisons above are what this vector asserts.
                return;
            }
            const failures = [];
            const compared = new Map();
            reports.filter((r) => !r.calibration).forEach((report) => {
                MEDIA_TYPES.forEach((type) => {
                    const key = report.pair + ' ' + type;
                    compared.set(key, (compared.get(key) || 0) + 1);
                    if (report.types[type].summary.max > toleranceMs) {
                        failures.push({ label: report.pair, type, repetition: report.repetition,
                            text: `${report.pair} ${type} (repetition ${report.repetition + 1}): ` +
                                `${report.types[type].summary.max.toFixed(1)} ms` });
                    }
                });
            });
            _expectNone(this, timing, _inEveryRepetition(failures, compared),
                `Requests went out at different times (tolerance ${toleranceMs.toFixed(1)} ms): `);
        });

        // A page acts on the end of playback, to play the next video, say: on dash.js's PLAYBACK_ENDED or on the
        // element's own `ended`. A member whose content ends early has sent its trailing padding a buffer target before
        // the reference's playhead gets to the end of its media, and a member's playhead runs behind the others' by
        // what its own seeks across holes and stalls cost it; every member's end comes where the plan's does.
        it('Each member ends playback when the reference does', function () {
            const { toleranceMs } = sendTolerance();
            const failures = [];
            pairs().forEach((pair) => {
                const deltaMs = endedMs(pair.b) - endedMs(pair.a);
                const elementDeltaMs = endedMs(pair.b, 'ELEMENT_ENDED') - endedMs(pair.a, 'ELEMENT_ENDED');
                const endedEvents = [pair.a, pair.b].map((r) => playbackEndedEvents(r).length);
                _report('ended', { vector: item.name, pair: pair.label, deltaMs: _round(deltaMs),
                    elementDeltaMs: _round(elementDeltaMs), toleranceMs: _round(toleranceMs), endedEvents });
                const isWithin = Math.abs(deltaMs) <= toleranceMs && Math.abs(elementDeltaMs) <= toleranceMs;
                if (!pair.calibration && !isWithin) {
                    failures.push({ label: pair.label, text: `${pair.label}: ${deltaMs.toFixed(1)} ms, the element's ` +
                        `${elementDeltaMs.toFixed(1)} ms` });
                }
            });
            _expectNone(this, timing, failures,
                `Playback ended at different times (tolerance ${toleranceMs.toFixed(1)} ms): `);
        });

        // A page hears a period's end (PERIOD_SWITCH_STARTED, and PLAYBACK_ENDED with isLast false), and where the next
        // period's buffers are not kept its first requests wait for it. dash.js ends a period where its 200 ms check
        // finds the real playhead past the period's end, which a member's playhead reaches by its own seeks across
        // holes; every member's period ends where the playhead clock gets there (END-13).
        if (timing.periods > 1) {
            it('Each member goes on to the next period when the reference does', function () {
                const { toleranceMs } = sendTolerance();
                const failures = [];
                pairs().forEach((pair) => {
                    const a = periodSwitchesMs(pair.a);
                    const b = periodSwitchesMs(pair.b);
                    const deltasMs = a.map((ms, i) => b[i] - ms);
                    _report('period-switch', { vector: item.name, pair: pair.label, switches: [a.length, b.length],
                        deltasMs: deltasMs.map(_round), toleranceMs: _round(toleranceMs) });
                    // A seek of the viewer's into another period goes there with a switch of its own.
                    const isWithin = a.length >= timing.periods - 1 && b.length === a.length &&
                        deltasMs.every((d) => Math.abs(d) <= toleranceMs);
                    if (!pair.calibration && !isWithin) {
                        failures.push({ label: pair.label, text: `${pair.label}: ${a.length} and ${b.length} ` +
                            `switches, ${deltasMs.map((d) => d.toFixed(1)).join(', ')} ms` });
                    }
                });
                _expectNone(this, timing, failures,
                    `The members went on to the next period at different times (tolerance ${toleranceMs.toFixed(1)} ms): `);
            });
        }

        // The element ends by itself where the plan does, and dash.js's PLAYBACK_ENDED comes from that, once (besides
        // those it fires at the end of each period before the last).
        // A vector with expectUpgradeAfterS has its rate dip and recover once playback is under way, so that a switch's
        // refetch puts a better copy in place of a buffered segment with the level near its target, the case where
        // the level read during that append is bridged (SW-7). Without one, the vector shows nothing of it.
        if (timing.expectUpgradeAfterS !== undefined) {
            it(`A better copy goes in after ${timing.expectUpgradeAfterS} s of playback in every defended session`, () => {
                const without = records.filter((record, k) => plan[k].kind === 'defended' &&
                    !record.upgrades.some((u) => u.playheadS >= timing.expectUpgradeAfterS))
                    .map((record) => record.member + ' ' + JSON.stringify(record.upgrades));
                expect(without, 'Sessions with no better copy after the dip').to.be.empty;
            });
        }

        it('Each defended session\'s element ends, and dash.js signals it once', () => {
            records.forEach((record, k) => {
                if (plan[k].kind !== 'defended') {
                    return;
                }
                const names = record.events.map((e) => e.name);
                expect(names.filter((n) => n === 'ELEMENT_ENDED').length, `${plan[k].member}'s element did not end`)
                    .to.equal(1);
                expect(playbackEndedEvents(record).length, `${plan[k].member}: PLAYBACK_ENDED`)
                    .to.equal(1);
            });
        });

        if (timing.plainControl) {
            it('The positive control, played undefended, differs by much more than the tolerance', () => {
                const { toleranceMs } = sendTolerance();
                for (let r = 0; r < timing.repetitions; r++) {
                    const a = find(timing.reference, 'plain', r);
                    const b = find(timing.plainControl, 'plain', r);
                    const deltas = sendDeltas(wireSequence(a, 'video'), wireSequence(b, 'video'));
                    const level = plateauParity(a, b, 'video');
                    _report('control', { vector: item.name, repetition: r, summary: summarize(deltas),
                        toleranceMs: _round(toleranceMs), levelMs: _round(level.valueMs),
                        levelSpreadMs: _round(level.spreadMs), deltas: deltas.map(Math.round) });
                    expect(summarize(deltas).max, `The undefended pair was not told apart by timing (tolerance ` +
                        `${toleranceMs.toFixed(1)} ms)`).to.be.above(CONTROL_MARGIN * toleranceMs);
                    expect(Math.max(level.valueMs, level.spreadMs), 'The undefended pair\'s levels were not told apart')
                        .to.be.above(CONTROL_MARGIN * LEVEL_TOLERANCE_MS);
                }
            });
        }

        // dash.js's own end of playback puts the element at the stream's end, a seek, and the plan is over by then.
        it('No defended session sends a request once its playback has ended', () => {
            records.forEach((record, k) => {
                if (plan[k].kind !== 'defended') {
                    return;
                }
                const ended = playbackEndedEvents(record)[0];
                const late = ended ? record.requests.filter((r) => r.sendMs > ended.ms) : [];
                expect(late.map((r) => r.path), `${plan[k].member} sent requests after its playback ended`)
                    .to.deep.equal([]);
            });
        });

        // A vector that sets `stalls` has its members' playheads stand on purpose: the rate falls below the media's,
        // or a member's earlier period is shorter than its set's and its element stands at the end of that period's
        // media through its padding. There, a still counts only while the playhead moves on.
        // Every session that froze is named, not only the first: in a vector of several members, a member that froze
        // after another had hid behind it.
        it('No defended session froze the picture', function () {
            const failures = [];
            records.forEach((record, k) => {
                const stillMs = longestStillMs(record, { whilePlaying: !!timing.stalls });
                if (plan[k].kind === 'defended' && stillMs >= FROZEN_MS) {
                    failures.push({ label: plan[k].member, text: `${plan[k].member} stood still ${Math.round(stillMs)} ms` });
                }
            });
            _expectNone(this, timing, failures, 'Sessions froze the picture: ');
        });

        // At 100 Mbit/s nothing makes the reference's playhead wait: it plays the whole of its content, and its media
        // comes faster than it plays. Where a vector sets `stalls` for its members, a reference whose playhead waited
        // at a viewer's seek for the rest of the period went unnoticed.
        if (timing.stalls && timing.rate === 'c100') {
            it('No defended reference session\'s playhead stood still', function () {
                const failures = [];
                records.forEach((record, k) => {
                    const stillMs = longestStillMs(record);
                    if (plan[k].kind === 'defended' && plan[k].member === timing.reference && stillMs >= FROZEN_MS) {
                        failures.push({ label: plan[k].member, text: `${plan[k].member} stood still ${Math.round(stillMs)} ms` });
                    }
                });
                _expectNone(this, timing, failures, 'Reference sessions stood still: ');
            });
        }
    });
});
