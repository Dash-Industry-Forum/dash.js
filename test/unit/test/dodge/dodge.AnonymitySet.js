import { buildMedia, buildSetManifests, createSession, frames, TIMESCALE } from '../../helpers/DodgeSession.js';
import { releaseDodgeContexts } from '../../helpers/DodgeContexts.js';

import sinon from 'sinon';
import { expect } from 'chai';

// ************************************************************************
// TESTS
// ************************************************************************

/**
 * Members of an anonymity set, played side-by-side through the runtime's own
 * classes (helpers/DodgeSession.js) under one fake clock, and compared request
 * for request. Every member carries a plan of the same request sizes; what
 * differs is the media: segment sizes (which of its requests are real and
 * which are padding cycles, and whether a buffer directive carries its segment),
 * segment durations, holes and the seeks across them, the length of the
 * title, when the element reports its time, the representation a cycle group
 * is fetched from, and the URLs it fetches. None of that may reach
 * what the member puts on the wire or when.
 *
 * Each describe varies one way members differ; the last varies them all at once.
 */
describe('Dodge anonymity set', function () {

    const SEGMENT = 2;
    // Two members' segment sizes, out of step: at every index, one member's
    // segment is real in the larger request and the other's in the smaller,
    // so each member's buffer directives alternate between a real request
    // and a padding cycle.
    const BIG = 9000;
    const SMALL = 3000;
    const A_SIZES = [BIG, SMALL, BIG, SMALL, BIG, SMALL, BIG, SMALL, BIG, SMALL, BIG, SMALL];
    const B_SIZES = [SMALL, BIG, SMALL, BIG, SMALL, BIG, SMALL, BIG, SMALL, BIG, SMALL, BIG];
    // Long enough to fill the buffer target, play in steady state, and send
    // the last request.
    const PLAY_MS = 30000;
    const T0 = 1000000;

    let clock, sessions;

    beforeEach(function () {
        clock = sinon.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        sessions = [];
    });

    afterEach(function () {
        sessions.forEach((s) => s.stop());
        clock.restore();
        releaseDodgeContexts();
    });

    /**
     * A title: segment i is `bytes[i]` bytes and `seconds[i]` long (SEGMENT
     * where not given), starts at `starts[i]` seconds where given (a hole or an
     * overlap before it), and opens with a reordered frame where `reordered`
     * holds i.
     */
    function title(bytes, { seconds = {}, starts = {}, reordered = [] } = {}) {
        return buildMedia({
            segments: bytes.map((b, i) => Object.assign(
                frames(b, seconds[i] !== undefined ? seconds[i] : SEGMENT, { reordered: reordered.indexOf(i) >= 0 }),
                starts[i] !== undefined ? { tfdt: Math.round(starts[i] * TIMESCALE) } : {}))
        });
    }

    async function play(members, ms = PLAY_MS, shape = 'whole') {
        const manifests = buildSetManifests(members, { shape });
        sessions = members.map((m, i) => createSession(Object.assign({
            name: m.name,
            media: m.media,
            audio: m.audio,
            manifest: manifests[i],
            segmentDuration: SEGMENT,
            alternates: m.alternates
        }, m.session || {})));
        for (const s of sessions) {
            await s.start();
        }
        await clock.tickAsync(ms);
        return sessions;
    }

    // What an observer of the connection sees of each request: when it went
    // out, how large it was, and how large its response was.
    function traffic(session) {
        return session.wire.map((r) => ({ at: r.at - T0, wireSize: r.wireSize, responseBytes: r.responseBytes }));
    }

    // The first request where two members differ, so that a failure says where.
    function firstDifference(a, b) {
        const ta = traffic(a);
        const tb = traffic(b);
        for (let i = 0; i < Math.max(ta.length, tb.length); i++) {
            if (JSON.stringify(ta[i]) !== JSON.stringify(tb[i])) {
                return { request: i, [a.name]: ta[i], [b.name]: tb[i] };
            }
        }
        return null;
    }

    function expectSameTraffic(a, b) {
        expect(a.wire.length, 'a session that went nowhere').to.be.above(8);
        const difference = firstDifference(a, b);
        expect(difference, JSON.stringify(difference)).to.equal(null);
    }

    // What ABR is shown at each of its checks while the plan has requests left:
    // when, and the level it reads. After the last request, a check can change
    // nothing on the wire (SW-8 holds every switch once every segment is
    // released), and a member whose playhead lost time to seeks finds
    // its buffering complete a tick later than one whose did not.
    function abrInputs(session) {
        const last = session.wire[session.wire.length - 1].at;
        return session.abrChecks.filter((c) => c.at <= last)
            .map((c) => ({ at: c.at - T0, level: Number(c.level.toFixed(9)) }));
    }

    function expectSameAbrInputs(a, b) {
        expect(abrInputs(a).length, 'ABR never consulted').to.be.above(4);
        expect(abrInputs(b), JSON.stringify([abrInputs(a), abrInputs(b)])).to.deep.equal(abrInputs(a));
    }

    function appendedSegments(session) {
        return session.sourceBuffer.operations.filter((o) => o.op === 'media');
    }

    describe('one member', function () {

        it('sends its plan, init first, and buffers every segment in order', async function () {
            const media = title([BIG, SMALL, BIG, SMALL]);
            const [s] = await play([{ name: 'a', media }]);

            expect(s.wire.map((r) => [r.kind, r.responseBytes, r.padding])).to.deep.equal([
                ['init', media.init.length, false],
                ['media', BIG, false],
                ['media', SMALL, false],
                ['media', BIG, false],
                ['media', SMALL, false]
            ]);
            expect(appendedSegments(s).map((o) => o.start)).to.deep.equal([0, 2, 4, 6]);
        });

        it('fills its buffer to the target, then sends a cycle group as the playhead uses one', async function () {
            const [s] = await play([{ name: 'a', media: title(A_SIZES.concat(A_SIZES)) }], 40000);
            const directiveTimes = s.wire.filter((r) => r.buffer === true && r.kind === 'media').map((r) => r.at);

            for (let i = 7; i < 12; i++) {
                expect(directiveTimes[i] - directiveTimes[i - 1]).to.be.within(1500, 2500);
            }
        });
    });

    describe('two members whose segments differ in size', function () {

        it('send the same requests, of the same sizes, in the same order, at the same times', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES) },
                { name: 'b', media: title(B_SIZES) }
            ]);

            expectSameTraffic(a, b);
        });

        it('every request of either member is one wire size, whatever its URL and range', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES) },
                { name: 'a-member-with-a-much-longer-name', media: title(B_SIZES) }
            ]);

            expect(new Set(a.wire.concat(b.wire).map((r) => r.wireSize)).size).to.equal(1);
        });

        it('show ABR the same buffer level at the same moments', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES) },
                { name: 'b', media: title(B_SIZES) }
            ]);

            expectSameAbrInputs(a, b);
        });
    });

    describe('two members whose segments are fetched in pieces', function () {

        // Uneven sizes, so pieces overlap and members need different numbers of them.
        const A_UNEVEN = A_SIZES.map((z, i) => z + 37 * i);
        const B_UNEVEN = B_SIZES.map((z, i) => z - 29 * i);

        it('send the same traffic when each segment is fetched in pieces among padding cycles', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_UNEVEN) },
                { name: 'b', media: title(B_UNEVEN, { seconds: { 2: 1.96, 5: 2.04 } }) }
            ], PLAY_MS, 'pieces');

            expect(a.wire.filter((r) => !r.padding && r.kind === 'media').length).to.be.above(12);
            expect(appendedSegments(a).length).to.equal(12);
            expect(appendedSegments(b).length).to.equal(12);
            expectSameTraffic(a, b);
            expectSameAbrInputs(a, b);
        });

        it('send the same traffic when each burst carries an early piece of the next segment', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_UNEVEN) },
                { name: 'b', media: title(B_UNEVEN, { seconds: { 2: 1.96, 5: 2.04 } }) }
            ], PLAY_MS, 'early');

            expect(a.wire.filter((r) => Array.isArray(r.buffer)).length).to.be.above(8);
            expect(appendedSegments(a).map((o) => Math.round(o.start))).to.deep.equal(A_UNEVEN.map((z, i) => 2 * i));
            expect(appendedSegments(b).length).to.equal(12);
            expectSameTraffic(a, b);
            expectSameAbrInputs(a, b);
        });
    });

    describe('two members whose media differ in time', function () {

        it('segments that run longer or shorter than the MPD says', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES) },
                { name: 'b', media: title(B_SIZES, { seconds: { 1: 1.92, 2: 2.08, 4: 1.96, 6: 2.12, 7: 1.88 } }) }
            ]);

            expectSameTraffic(a, b);
            expectSameAbrInputs(a, b);
        });

        it('a hole before a segment, which the hole closer closes', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES) },
                { name: 'b', media: title(B_SIZES, { seconds: { 3: 1.88 }, starts: { 4: 8 } }) }
            ]);

            expect(b.sourceBuffer.buffered.length).to.equal(1);
            expect(b.playhead.seeks).to.deep.equal([]);
            expectSameTraffic(a, b);
            expectSameAbrInputs(a, b);
        });

        it('holes the hole closer leaves, which playback waits out and seeks across', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES) },
                { name: 'b', media: title(B_SIZES, { reordered: [2, 5] }) }
            ]);

            expect(b.playhead.seeks.length).to.equal(2);
            expectSameTraffic(a, b);
            expectSameAbrInputs(a, b);
        });

        it('an element that reports its time at other moments', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), session: { timeUpdatePhaseMs: 250 } },
                { name: 'b', media: title(B_SIZES), session: { timeUpdatePhaseMs: 130 } }
            ]);

            expectSameTraffic(a, b);
            expectSameAbrInputs(a, b);
        });
    });

    describe('two members, one fetching a cycle group from another representation', function () {

        function members() {
            const low = title(A_SIZES.map(() => 2000));
            return [
                {
                    name: 'a', media: title(A_SIZES), overrides: { 4: { id: 'video_low', media: low } },
                    alternates: [{ id: 'video_low', bandwidth: 1000000, media: low }]
                },
                {
                    name: 'b', media: title(B_SIZES),
                    alternates: [{ id: 'video_low', bandwidth: 1000000, media: low }]
                }
            ];
        }

        it('send the same traffic, the quality override and its sandwich of appends included', async function () {
            const [a, b] = await play(members());

            expect(a.sourceBuffer.operations.filter((o) => o.op === 'changeType').length).to.equal(2);
            expectSameTraffic(a, b);
        });

        it('show ABR the same buffer level at the same moments', async function () {
            const [a, b] = await play(members());

            expectSameAbrInputs(a, b);
        });
    });

    describe('two members, one taking its padding cycles from another representation', function () {

        it('send the same traffic', async function () {
            const low = title(A_SIZES.map(() => 12000));
            const [a, b] = await play([
                {
                    name: 'a', media: title(A_SIZES), paddingFrom: { id: 'video_low', media: low },
                    alternates: [{ id: 'video_low', bandwidth: 1000000, media: low }]
                },
                { name: 'b', media: title(B_SIZES), alternates: [{ id: 'video_low', bandwidth: 1000000, media: low }] }
            ]);

            expect(a.wire.filter((r) => r.padding && r.representation === 'video_low').length).to.be.above(5);
            expectSameTraffic(a, b);
            expectSameAbrInputs(a, b);
        });
    });

    describe('two members on a network too slow to keep up', function () {

        it('stall at the same point of the plan and send the same traffic', async function () {
            // 9,000 bytes take 3.6 s at 20 kbit/s, longer than the 2 s they play.
            const slow = { bitsPerSecond: 20000 };
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), session: slow },
                { name: 'b', media: title(B_SIZES, { seconds: { 1: 1.92, 2: 2.08, 5: 1.94 } }), session: slow }
            ], 60000);

            expect(a.playhead.starvedMs).to.be.above(1000);
            expect(b.playhead.starvedMs).to.be.above(1000);
            expectSameTraffic(a, b);
            expectSameAbrInputs(a, b);
        });
    });

    describe('two members with audio as well', function () {

        const A_AUDIO = A_SIZES.map((z, i) => (i % 3 ? 1200 : 1600));
        const B_AUDIO = B_SIZES.map((z, i) => (i % 3 ? 1600 : 1200));

        it('send the same traffic of both media types', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), audio: title(A_AUDIO) },
                { name: 'b', media: title(B_SIZES), audio: title(B_AUDIO) }
            ]);

            expect(a.wire.filter((r) => r.mediaType === 'audio').length).to.be.above(8);
            expectSameTraffic(a, b);
            expectSameAbrInputs(a, b);
        });

        it('a hole in the audio, which nothing closes and playback waits out and seeks across', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), audio: title(A_AUDIO) },
                { name: 'b', media: title(B_SIZES), audio: title(B_AUDIO, { seconds: { 4: 1.92 }, starts: { 5: 10 } }) }
            ]);

            expect(b.playhead.seeks.length).to.equal(1);
            expectSameTraffic(a, b);
            expectSameAbrInputs(a, b);
        });

        it('audio segments that run longer or shorter than the MPD says', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), audio: title(A_AUDIO) },
                { name: 'b', media: title(B_SIZES), audio: title(B_AUDIO, { seconds: { 2: 2.05, 3: 1.95, 6: 1.98 } }) }
            ]);

            expectSameTraffic(a, b);
            expectSameAbrInputs(a, b);
        });

        // A trailing padding response adds a segment to the mock buffer and
        // reports the new level at once (END-7), as an appended segment's level
        // is reported (PACE-6). The audio scheduler's target is the video level
        // last reported plus a second: with the credit reported only at the next
        // level update, an audio tick between the shorter member's video buffer
        // directive and that report would read the level before the credit, find
        // audio full and poll again, and that audio burst would go out 500 ms
        // after the longer member's.
        it('the shorter trails in both media types while the longer plays', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), audio: title(A_AUDIO) },
                { name: 'b', media: title(B_SIZES.slice(0, 8)), audio: title(B_AUDIO.slice(0, 8)) }
            ]);

            expect(b.wire.filter((r) => r.trail && r.mediaType === 'audio').length).to.be.above(0);
            expectSameTraffic(a, b);
        });
        
        it.skip('the shorter trails in both media types through a wait of the longer\'s for video', async function () {
            // The longer member plays 60 s, the shorter 16; the network slows from 20 s to 40 s, well into the
            // shorter's trailing padding.
            const longer = A_SIZES.concat(A_SIZES, A_SIZES.slice(0, 6));
            const longerAudio = longer.map((z, i) => (i % 3 ? 1200 : 1600));
            const slowFrom = T0 + 20000;
            const slowTo = T0 + 40000;
            // 10 kbit/s: a segment's video (3,000 or 9,000 bytes) takes 2.4 or 7.2 s, its audio (1,200 or 1,600) 1.0
            // or 1.3 s.
            const slow = { bitsPerSecond: (at) => (at >= slowFrom && at < slowTo ? 10000 : 100e6) };
            let waitedMs = null;
            setTimeout(() => {
                waitedMs = sessions[0].playhead.starvedMs;
            }, slowTo - T0);
            const [a, b] = await play([
                { name: 'a', media: title(longer), audio: title(longerAudio), session: slow },
                { name: 'b', media: title(B_SIZES.slice(0, 8)), audio: title(B_AUDIO.slice(0, 8)), session: slow }
            ], 150000);

            expect(waitedMs, 'the longer member never waited for media').to.be.above(1000);
            expect(b.wire.filter((r) => r.trail && r.mediaType === 'audio' && r.at >= slowFrom).length).to.be.above(0);
            expectSameTraffic(a, b);
        });
    });

    describe('two members of different length', function () {

        function members() {
            return [
                { name: 'a', media: title(A_SIZES) },
                { name: 'b', media: title(B_SIZES.slice(0, 8)) }
            ];
        }

        it('the shorter trails while the longer plays, and their traffic is the same to its end', async function () {
            const [a, b] = await play(members());

            expect(b.wire.filter((r) => r.trail).length).to.be.above(0);
            expectSameTraffic(a, b);
            expect(appendedSegments(a).length).to.equal(12);
            expect(appendedSegments(b).length).to.equal(8);
        });

        // A member banks what its segments run longer or shorter than the MPD says (PACE-6), and
        // carries it into its trailing phase, so its level is the longer member's at every moment
        // (END-8). The phase begins when the last content cycle is requested, before that segment
        // is appended, and that append is not a seek out of the phase (END-9). A 20 ms poll shows
        // a shift of any size, where dash.js's 500 ms shows one only when it crosses a poll.
        [{ 6: 2.1, 7: 2.1 }, { 6: 1.9, 7: 1.9 }].forEach((seconds) => {
            const how = seconds[7] > SEGMENT ? 'longer' : 'shorter';
            it(`the shorter trails while the longer plays, its last segments ${how} than the MPD says`, async function () {
                const poll = { settings: { streaming: { scheduling: { defaultTimeout: 20 } } } };
                const [a, b] = await play([
                    { name: 'a', media: title(A_SIZES), session: poll },
                    { name: 'b', media: title(B_SIZES.slice(0, 8), { seconds }), session: poll }
                ]);

                expect(b.wire.filter((r) => r.trail).length).to.be.above(0);
                expectSameTraffic(a, b);
            });
        });

        // Every data buffer directive turns ABR's quality check on, whether or
        // not it releases a segment (SW-2). In the shorter member's trailing
        // phase, the directive that releases the longer member's next segment
        // releases nothing, so a check only where a segment is released would
        // consult ABR in one member and not the other, and under a varying rate
        // the longer could switch, and refetch, where the shorter could not.
        it('ABR is consulted at the same buffer directives while the shorter trails', async function () {
            const [a, b] = await play(members());

            expectSameAbrInputs(a, b);
        });
    });

    // What a member appends after a buffer directive is its own: its segment's
    // bytes, the hole closer's rewrite, the quality override's sandwich of
    // three appends, or, in the trailing phase, nothing. For a defended stream,
    // the response re-arms the schedule timer, and an append's completion does
    // not (StreamProcessor._onBytesAppended); and the level counts a released
    // segment from its response (PACE-13), so the time an append takes moves
    // neither the next request nor what the next tick reads. In the tests
    // above, appends take no time; here, they do.
    describe('the time a member\'s appends take', function () {

        it('does not move its requests when its segments are larger', async function () {
            // 1 ms per 3,000 bytes appended.
            const perBytes = { appendLatencyMs: (n) => n / 3000 };
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES.map(() => BIG)), session: perBytes },
                { name: 'b', media: title(B_SIZES.map((z, i) => (i === B_SIZES.length - 1 ? BIG : SMALL))), session: perBytes }
            ]);

            expectSameTraffic(a, b);
        });

        it('does not move its requests when it overrides quality', async function () {
            const perAppend = { appendLatencyMs: () => 3 };
            const low = title(A_SIZES.map(() => 2000));
            const [a, b] = await play([
                {
                    name: 'a', media: title(A_SIZES), overrides: { 4: { id: 'video_low', media: low } },
                    alternates: [{ id: 'video_low', bandwidth: 1000000, media: low }], session: perAppend
                },
                {
                    name: 'b', media: title(B_SIZES),
                    alternates: [{ id: 'video_low', bandwidth: 1000000, media: low }], session: perAppend
                }
            ]);

            expectSameTraffic(a, b);
        });

        it('does not move its requests while it trails and the other appends', async function () {
            const perAppend = { appendLatencyMs: () => 3 };
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), session: perAppend },
                { name: 'b', media: title(B_SIZES.slice(0, 8)), session: perAppend }
            ]);

            expectSameTraffic(a, b);
        });

        // A wait of 5 ms and a millisecond per 1,000 bytes: the larger segment's append (9 ms) outlasts the wait,
        // the smaller one's (3 ms) does not, and at every index after the first one member releases each. Their
        // first segments are the same size, so the element starts playing at the same moment in both; the last
        // test gives one member a first segment that takes longer.
        const outlasting = { settings: { dodge: { scheduleWaitBase: 5 } }, appendLatencyMs: (n) => n / 1000 };
        const A_SAME_FIRST = [SMALL].concat(A_SIZES.slice(1));

        it('sends the request after a buffer directive the wait after its response, however long the append',
            async function () {
                const [s] = await play([
                    { name: 'a', media: title(A_SIZES),
                        session: { settings: { dodge: { scheduleWaitBase: 5 } }, appendLatencyMs: () => 40 } }
                ], 4000);
                // While the buffer fills to its target (four segments), every tick fetches: the next request goes
                // out the wait after the response.
                const gaps = [];
                for (let i = 1; i < 5; i++) {
                    gaps.push(s.wire[i].at - s.wire[i - 1].done);
                }

                expect(gaps).to.deep.equal([5, 5, 5, 5]);
            });

        it('sends one request at a time when an append outlasts the wait', async function () {
            // Both members' appends outlast a 2 ms wait, the one released by a padding cycle's buffer
            // directive included.
            const outlastingBoth = { settings: { dodge: { scheduleWaitBase: 2 } }, appendLatencyMs: (n) => n / 1000 };
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), session: outlastingBoth },
                { name: 'b', media: title(B_SIZES), session: outlastingBoth }
            ]);

            [a, b].forEach((s) => {
                const overlapping = s.wire.filter((r, i) => i > 0 && r.at < s.wire[i - 1].done);
                expect(overlapping.map((r) => r.index), s.name).to.deep.equal([]);
            });
        });

        it('does not move its requests when its append outlasts the wait and the other\'s does not', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SAME_FIRST), session: outlasting },
                { name: 'b', media: title(B_SIZES), session: outlasting }
            ]);

            expectSameTraffic(a, b);
        });

        it('shows ABR the same buffer level at the same moments when its append outlasts the wait', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SAME_FIRST), session: outlasting },
                { name: 'b', media: title(B_SIZES), session: outlasting }
            ]);

            expectSameAbrInputs(a, b);
        });

        // The element starts playing once its first segment has gone in, a moment each member's own append sets;
        // the playhead clock the level is measured against starts where playback is asked for, a moment the plan
        // sets (PACE-11). Started where the element starts, a member whose first segment takes longer to append
        // runs its clock that much behind, and with A_SIZES against B_SIZES request 23 goes out 500 ms apart.
        it('does not move its requests when its first segment takes longer to append', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), session: outlasting },
                { name: 'b', media: title(B_SIZES), session: outlasting }
            ]);

            expectSameTraffic(a, b);
        });
    });

    describe('two members differing in everything at once', function () {

        it('send the same traffic and show ABR the same thing until the shorter trails', async function () {
            const low = title(A_SIZES.map(() => 2000));
            const [a, b] = await play([
                {
                    name: 'a', media: title(A_SIZES, { seconds: { 2: 1.96, 6: 2.04 }, reordered: [9] }),
                    overrides: { 7: { id: 'video_low', media: low } },
                    alternates: [{ id: 'video_low', bandwidth: 1000000, media: low }],
                    session: { timeUpdatePhaseMs: 40 }
                },
                {
                    name: 'a-member-with-a-longer-name',
                    media: title(B_SIZES.slice(0, 10), { seconds: { 3: 1.9 }, starts: { 4: 8 }, reordered: [6] }),
                    alternates: [{ id: 'video_low', bandwidth: 1000000, media: low }]
                }
            ]);

            expectSameTraffic(a, b);
            const firstTrailing = b.wire.find((r) => r.trail).at - T0;
            const untilTrailing = (s) => abrInputs(s).filter((c) => c.at < firstTrailing);
            expect(untilTrailing(b)).to.deep.equal(untilTrailing(a));
        });
    });
});
