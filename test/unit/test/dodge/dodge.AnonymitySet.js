import {
    buildMedia, buildPeriodSetManifests, buildSetManifests, createSession, frames, TIMESCALE
} from '../../helpers/DodgeSession.js';
import { releaseDodgeContexts } from '../../helpers/DodgeContexts.js';
import DodgeBolaRuleOverride from '../../../../src/dodge/overrides/DodgeBolaRuleOverride.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';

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

    async function play(members, ms = PLAY_MS, shape = 'whole', onCreated = () => {}) {
        const manifests = buildSetManifests(members, { shape });
        sessions = members.map((m, i) => createSession(Object.assign({
            name: m.name,
            media: m.media,
            audio: m.audio,
            manifest: manifests[i],
            segmentDuration: SEGMENT,
            alternates: m.alternates
        }, m.session || {})));
        onCreated(sessions);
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

    // What BolaRule's handler for a loaded segment receives in a member, with the module's override in front of it
    // as dash.js registers it (SW-10): the buffer directives DodgeHandler reports and dash.js's MEDIA_FRAGMENT_LOADED,
    // which BolaRule hands to the same handler, wherever the override lets it through.
    function hearBola(session) {
        const heard = [];
        const parent = {
            _onMediaFragmentLoaded: (e) => heard.push({
                type: e.chunk.representation.mediaInfo ? e.chunk.representation.mediaInfo.type : e.chunk.mediaType,
                start: e.chunk.start, duration: e.chunk.duration, representation: e.chunk.representation.id
            }),
            reset: () => {}
        };
        const override = DodgeBolaRuleOverride.call({ context: session.context, parent });
        EventBus(session.context).getInstance().on(Events.MEDIA_FRAGMENT_LOADED,
            (e) => override._onMediaFragmentLoaded(e), {});
        return heard;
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

        // PACE-15. A ManagedMediaSource's streaming signal reads the real buffered ranges: the member without holes is
        // asked for no more data once the next 7 s are buffered, and for more only once fewer than 3 s are, where the
        // holes of the other's break its ranges.
        it('holes, under a ManagedMediaSource that asks for no more data once the next seconds are buffered', async function () {
            const signal = { managedMediaSource: { lowSeconds: 3, highSeconds: 7 } };
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), session: signal },
                { name: 'b', media: title(B_SIZES, { reordered: [2, 5] }), session: signal }
            ]);

            expect(a.streamingSignals.length, 'never asked for no more data').to.be.above(0);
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

        // dash.js's release of the cycle group from the other representation would set BOLA's representation to it.
        it('let BOLA hear the same buffer directives, each with the representation the stream plays', async function () {
            let heard;
            await play(members(), PLAY_MS, 'whole', (created) => {
                heard = created.map(hearBola);
            });

            expect(heard[0].length, 'BOLA heard nothing').to.be.above(8);
            expect(heard[0].every((h) => h.representation === 'video')).to.equal(true);
            expect(heard[1]).to.deep.equal(heard[0]);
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

    // dash.js prunes the media behind the playhead every bufferPruningInterval, at moments of each member's own:
    // its playhead, and what it keeps behind it (bufferToKeep, a setting of the page). A pruning must move nothing a
    // defended stream sends (PACE-14).
    describe('two members, one keeping less of its media behind the playhead', function () {

        it('send the same traffic while the one prunes and the other does not', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES) },
                // A pruning every second that takes 200 ms, as a removal can on a busy device: the ticks of the scheduler
                // that come during one are many.
                {
                    name: 'b', media: title(B_SIZES), session: {
                        removeLatencyMs: 200,
                        settings: { streaming: { buffer: { bufferToKeep: 2, bufferPruningInterval: 1 } } }
                    }
                }
            ]);

            expect(b.sourceBuffer.operations.filter((o) => o.op === 'remove').length, 'b never pruned').to.be.above(0);
            expect(a.sourceBuffer.operations.filter((o) => o.op === 'remove').length).to.equal(0);
            expectSameTraffic(a, b);
        });
    });

    // dash.js answers a SourceBuffer that has no room by lowering its buffer targets for good, at a moment set by the
    // member's own bytes; a defended stream appends the segment again once the media behind the playhead is cleared,
    // its targets and its plan's timing kept (REL-11). Clearing the media behind the playhead leaves float error of
    // a few ulp in the level of the member that cleared it, which only a tie of the level and the target, as a fake
    // clock's round numbers make, could turn into another request time; the target here is one the levels never meet.
    describe('two members, one whose SourceBuffer runs out of room', function () {

        it('send the same traffic, and the one short of room appends every segment', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), session: { bufferTarget: 7.93 } },
                { name: 'b', media: title(B_SIZES), session: { bufferTarget: 7.93, quotaSeconds: 10 } }
            ]);

            expect(b.sourceBuffer.operations.filter((o) => o.op === 'quota').length, 'the SourceBuffer never filled')
                .to.be.above(0);
            expectSameTraffic(a, b);
            expect(appendedSegments(b).length).to.equal(12);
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

        // The seek across the hole stands the real playhead still (PLAY-1), which the playhead clock does not, so
        // at the end of the plan, b's real playhead is still short of the end of its media: left to end there, b would
        // end after a. An internal seek puts b's element at the end of its media where the clock gets to the end of
        // the plan (END-12).
        it('both end playback where the plan ends, one\'s playhead behind the clock by a seek across a hole in its audio', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), audio: title(A_AUDIO) },
                { name: 'b', media: title(B_SIZES), audio: title(B_AUDIO, { seconds: { 4: 1.92 }, starts: { 5: 10 } }) }
            ], 40000);

            expect(b.playhead.seeks.length).to.equal(1);
            expect(a.endedAt, 'a never ended').to.not.equal(null);
            expect(b.endedAt - T0).to.equal(a.endedAt - T0);
            // a's real playhead is at the end of its media already but for the rounding of its steps: put a
            // millisecond past it too.
            expect(a.internalSeeks.every((k) => k.to - k.from < 0.002), JSON.stringify(a.internalSeeks))
                .to.be.true; // jshint ignore:line
            expect(b.internalSeeks.length).to.equal(1);
            expect(b.internalSeeks[0].from).to.be.closeTo(24 - 0.14, 0.01);
            expect(b.internalSeeks[0].internal).to.be.true; // jshint ignore:line
            // Put at the end before the media source ends, which ends it in the same task.
            expect(b.internalSeeks[0].readyState).to.equal('open');
            expect(b.endOfStreamAt - T0).to.equal(b.endedAt - T0);
            expectSameTraffic(a, b);
        });

        // A page that starts playback late finds the whole plan buffered. The media source's end waits for the end of
        // the plan all the same, so that b's element is put at the end of its media while it is open (END-12).
        it('both end playback where the plan ends with the whole plan buffered before playback starts', async function () {
            const late = { bufferTarget: 30, playAfterMs: 10000 };
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), audio: title(A_AUDIO), session: late },
                { name: 'b', media: title(B_SIZES), audio: title(B_AUDIO, { seconds: { 4: 1.92 }, starts: { 5: 10 } }),
                    session: late }
            ], 50000);

            expect(a.wire[a.wire.length - 1].at - T0, 'the plan not buffered before playback').to.be.below(10000);
            expect(a.endedAt, 'a never ended').to.not.equal(null);
            expect(b.endOfStreamAt - T0).to.equal(a.endOfStreamAt - T0);
            expect(b.internalSeeks.length).to.equal(1);
            expect(b.internalSeeks[0].readyState).to.equal('open');
            expect(a.endedAt - T0).to.equal(a.endOfStreamAt - T0);
            expect(b.endedAt - T0).to.equal(a.endedAt - T0);
            expectSameTraffic(a, b);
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
        
        // The network slows while the shorter member stands at the end of its content, below the video's rate and
        // above the audio's. The longer member's playhead runs out of video and waits, its levels standing where they
        // were. The shorter member's trailing credit stands for the media the longer member has (END-8): its playhead
        // clock plays through that credit as the longer member's plays through its media, and waits where the
        // longer member's does, so the shorter member's audio padding goes out as the longer member's audio does.
        // Seen in Chrome on corpus titles with a 60 s drop to 600 kbit/s in the trailing padding, when the credit was
        // drained by the time the playhead stood still: the two shortest members of a set of ten sent 81 to 90 audio
        // requests in that minute while the others sent none.
        it('the shorter trails in both media types through a wait of the longer\'s for video', async function () {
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

        // The same wait, from just after the shorter member's last content request: its audio padding comes in
        // before its first video padding, so its two media types reach the clock with credit and without.
        it('the shorter trails in both media types through a wait that begins before its first video padding is in', async function () {
            const longer = A_SIZES.concat(A_SIZES, A_SIZES.slice(0, 6));
            const longerAudio = longer.map((z, i) => (i % 3 ? 1200 : 1600));
            const slowFrom = T0 + 9000;
            const slowTo = T0 + 40000;
            const slow = { bitsPerSecond: (at) => (at >= slowFrom && at < slowTo ? 10000 : 100e6) };
            const [a, b] = await play([
                { name: 'a', media: title(longer), audio: title(longerAudio), session: slow },
                { name: 'b', media: title(B_SIZES.slice(0, 8)), audio: title(B_AUDIO.slice(0, 8)), session: slow }
            ], 150000);

            expect(b.wire.filter((r) => r.trail && r.mediaType === 'audio' && r.at >= slowFrom).length).to.be.above(0);
            expectSameTraffic(a, b);
        });

        // A wait for video inside both members' content, while the shorter member's audio already trails: its audio
        // content is all in and its last video segment is still on the slow network. Both playheads wait for video
        // there, the longer member's audio level standing above the audio scheduler's target (one audio segment,
        // fragmentDuration, as the video level is near zero). The shorter member's audio level is the same only if
        // its audio keeps the duration variance its segments banked (PACE-6): these segments are a little shorter
        // than the MPD says, as Chrome measures the corpus's appends, and the level stands within that variance of
        // the target.
        function waitInContent(slowFromMs) {
            const shortSeconds = (n) => {
                const seconds = {};
                for (let i = 0; i < n; i++) {
                    seconds[i] = 1.98;
                }
                return { seconds };
            };
            const longer = A_SIZES.concat(A_SIZES, A_SIZES.slice(0, 6));
            const longerAudio = longer.map((z, i) => (i % 3 ? 1200 : 1600));
            const slow = { bitsPerSecond: (at) => (at >= T0 + slowFromMs && at < T0 + 60000 ? 10000 : 100e6) };
            return play([
                { name: 'a', media: title(longer, shortSeconds(30)), audio: title(longerAudio, shortSeconds(30)),
                    session: slow },
                { name: 'b', media: title(B_SIZES.slice(0, 8), shortSeconds(8)),
                    audio: title(B_AUDIO.slice(0, 8), shortSeconds(8)), session: slow }
            ], 150000);
        }

        [4000, 8000].forEach((slowFromMs) => {
            it(`the shorter's audio trails through a wait of both for video inside their content, from ${slowFromMs / 1000} s`, async function () {
                const [a, b] = await waitInContent(slowFromMs);

                // The shorter member's audio trails from its last content request (END-1).
                const lastAudioContent = b.wire.filter((r) => !r.trail && r.mediaType === 'audio').pop();
                const lastVideoContent = b.wire.filter((r) => !r.trail && r.mediaType === 'video').pop();
                expect(lastAudioContent.at, 'the shorter member\'s audio did not trail before its video content was in')
                    .to.be.below(lastVideoContent.done);
                expect(a.playhead.starvedMs, 'the longer member never waited for media').to.be.above(1000);
                expectSameTraffic(a, b);
            });
        });

        // The same wait for video, for a shorter member whose audio content ends apart from its video: one media type
        // trails while the other's content is still to play, and the clock waits at whichever end comes first, as a
        // longer member's waits with both media types in content.
        function playEndsApart(audioSegments, audioSeconds) {
            const longer = A_SIZES.concat(A_SIZES, A_SIZES.slice(0, 6));
            const longerAudio = longer.map((z, i) => (i % 3 ? 1200 : 1600));
            const shorterAudio = B_SIZES.concat(B_SIZES).map((z, i) => (i % 3 ? 1600 : 1200)).slice(0, audioSegments);
            const slow = { bitsPerSecond: (at) => (at >= T0 + 9000 && at < T0 + 40000 ? 10000 : 100e6) };
            return play([
                { name: 'a', media: title(longer), audio: title(longerAudio), session: slow },
                { name: 'b', media: title(B_SIZES.slice(0, 8)), audio: title(shorterAudio, { seconds: audioSeconds }),
                    session: slow }
            ], 150000);
        }

        it('the shorter trails through a wait for video, its audio content ending half a second before its video', async function () {
            const [a, b] = await playEndsApart(8, { 7: 1.5 });
            expectSameTraffic(a, b);
        });

        it('the shorter trails through a wait for video, its audio content a segment longer than its video', async function () {
            const [a, b] = await playEndsApart(9, {});
            expectSameTraffic(a, b);
        });
    });

    // STALL-3: a request that fails after dash.js's retries is requested again after the retry interval, built
    // from the plan at the same place, until one is answered; the plan then goes on from where it stood. Members
    // under the same outage send the same requests through it.
    describe('two members through an outage', function () {

        it('send the same requests through it, and every cycle is answered once it is over', async function () {
            const isDown = (at) => at >= T0 + 6000 && at < T0 + 10000;
            const members = [
                { name: 'a', media: title(A_SIZES), session: { isDown } },
                { name: 'b', media: title(B_SIZES), session: { isDown } }
            ];
            const [a, b] = await play(members, 60000);

            expect(a.wire.filter((r) => r.failed).length, 'no request failed').to.be.above(2);
            expectSameTraffic(a, b);
            const plan = buildSetManifests(members)[0].streams[0];
            expect(a.wire.filter((r) => !r.failed).length).to.equal(plan.init.length + plan.data.length);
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

        // The shorter member's trailing padding releases no segment, so heard from its releases, BOLA would stop
        // hearing it where it goes on hearing the longer member (SW-10).
        it('BOLA hears the same buffer directives, at the same positions, while the shorter trails', async function () {
            let heard;
            await play(members(), PLAY_MS, 'whole', (created) => {
                heard = created.map(hearBola);
            });

            expect(heard[0].length, 'BOLA heard nothing').to.be.above(8);
            expect(heard[0][heard[0].length - 1].start, 'the longer member never got past the shorter\'s end')
                .to.be.at.least(8 * SEGMENT);
            expect(heard[1]).to.deep.equal(heard[0]);
        });

        // A page acts on the element's `ended`, to play the next video, say. The shorter member's last trailing padding
        // is in a buffer target before the longer member's playhead gets to the end of its media, and the longer
        // member's last segment runs short of the MPD's segment duration: ended where each member's own media and plan
        // were done, a page acting on it acted at a time that showed where the member's content ends. Both end where the
        // playhead clock gets to the end of the plan (END-12).
        it('both end playback where the plan ends', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES, { seconds: { 11: 1.2 } }) },
                { name: 'b', media: title(B_SIZES.slice(0, 8)) }
            ], 40000);

            expect(a.endedAt, 'a never ended').to.not.equal(null);
            expect(b.endedAt, 'b never ended').to.not.equal(null);
            expect(b.endedAt - T0).to.equal(a.endedAt - T0);
            expectSameTraffic(a, b);
        });

        it('both end playback where the plan ends, with audio as well', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES, { seconds: { 11: 1.2 } }),
                    audio: title(A_SIZES.map((z, i) => (i % 3 ? 1200 : 1600)), { seconds: { 11: 1.2 } }) },
                { name: 'b', media: title(B_SIZES.slice(0, 8)),
                    audio: title(B_SIZES.slice(0, 8).map((z, i) => (i % 3 ? 1600 : 1200))) }
            ], 40000);

            expect(a.endedAt, 'a never ended').to.not.equal(null);
            expect(b.endedAt, 'b never ended').to.not.equal(null);
            expect(b.endedAt - T0).to.equal(a.endedAt - T0);
            expectSameTraffic(a, b);
        });

        // The longer member's real playhead runs behind the playhead clock by what its seeks across holes cost it
        // (PLAY-1), so it gets to the end of its media after the clock gets to the end of the plan: left to end there,
        // it would end after the shorter. An internal seek puts its element at the end of its media where the clock
        // gets there, the rest of it unshown (END-12).
        it('both end playback where the plan ends, the longer\'s playhead behind the clock by its seeks across holes', async function () {
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES, { reordered: [2, 5] }) },
                { name: 'b', media: title(B_SIZES.slice(0, 8)) }
            ], 40000);

            expect(a.playhead.seeks.length).to.equal(2);
            expect(a.endedAt, 'a never ended').to.not.equal(null);
            expect(b.endedAt - T0).to.equal(a.endedAt - T0);
            expect(a.internalSeeks.length).to.equal(1);
            expect(a.internalSeeks[0].from).to.be.closeTo(24 - 2 * 0.14, 0.01);
            // b's real playhead is at the end of its media already but for the rounding of its steps: put a
            // millisecond past it too.
            expect(b.internalSeeks.every((k) => k.to - k.from < 0.002), JSON.stringify(b.internalSeeks))
                .to.be.true; // jshint ignore:line
            expectSameTraffic(a, b);
        });

        // WebKit's element ends where its playhead gets to the media source's duration, the media source open or not.
        // dash.js sets the duration the MPD gives, each member's own length, where the shorter member's media ends:
        // its element ended there, a third of the plan early, with its trailing padding still to go out (END-14).
        it('both end playback where the plan ends, in an element that ends where its playhead gets to the duration', async function () {
            const webKit = { endsAtDuration: true };
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), session: webKit },
                { name: 'b', media: title(B_SIZES.slice(0, 8)), session: webKit }
            ], 40000);

            expect(a.endedAt, 'a never ended').to.not.equal(null);
            expect(b.endedAt, 'b never ended').to.not.equal(null);
            expect(b.endedAt - T0).to.equal(a.endedAt - T0);
            expect(b.endedAt).to.equal(b.endOfStreamAt);
            expectSameTraffic(a, b);
        });

        it('both end playback where the plan ends, in an element that ends where its playhead gets to the duration, with audio as well', async function () {
            const webKit = { endsAtDuration: true };
            const [a, b] = await play([
                { name: 'a', media: title(A_SIZES), audio: title(A_SIZES.map((z, i) => (i % 3 ? 1200 : 1600))),
                    session: webKit },
                { name: 'b', media: title(B_SIZES.slice(0, 8)),
                    audio: title(B_SIZES.slice(0, 8).map((z, i) => (i % 3 ? 1600 : 1200))), session: webKit }
            ], 40000);

            expect(a.endedAt, 'a never ended').to.not.equal(null);
            expect(b.endedAt, 'b never ended').to.not.equal(null);
            expect(b.endedAt - T0).to.equal(a.endedAt - T0);
            expect(b.endedAt).to.equal(b.endOfStreamAt);
            expectSameTraffic(a, b);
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

    // SET-7. dash.js goes on to the next period where its check every 200 ms finds the real playhead past the
    // period's end, which a member's seeks across holes put behind the playhead clock; the period ends where the
    // clock gets to its end instead (END-13), and the next period, loaded into the same SourceBuffers once the first
    // finished buffering, sends the same traffic in every member.
    describe('two members of a source of two periods', function () {

        // Periods of eight segments, 16 s: a test plays both through in about 40 s of the fake clock, which keeps
        // each well within the 30 s a browser may go without reporting to karma.
        const A_VIDEO = A_SIZES.slice(0, 8);
        const B_VIDEO = B_SIZES.slice(0, 8);
        const A_AUDIO = A_VIDEO.map((z, i) => (i % 3 ? 1200 : 1600));
        const B_AUDIO = B_VIDEO.map((z, i) => (i % 3 ? 1600 : 1200));

        async function playPeriods(members, ms) {
            const manifests = buildPeriodSetManifests(members);
            sessions = members.map((m, i) => createSession(Object.assign({
                name: m.name,
                periods: m.periods,
                manifest: manifests[i],
                segmentDuration: SEGMENT
            }, m.session || {})));
            for (const s of sessions) {
                await s.start();
            }
            await clock.tickAsync(ms);
            return sessions;
        }

        it('send the same traffic through both periods', async function () {
            const [a, b] = await playPeriods([
                { name: 'a', periods: [{ media: title(A_VIDEO), audio: title(A_AUDIO) },
                    { media: title(B_VIDEO), audio: title(B_AUDIO) }] },
                { name: 'b', periods: [{ media: title(B_VIDEO), audio: title(B_AUDIO) },
                    { media: title(A_VIDEO), audio: title(A_AUDIO) }] }
            ], 45000);

            expect(a.wire.filter((r) => r.streamId === 'stream_1').length).to.be.above(8);
            expect(a.periodSwitches.map((p) => p.to)).to.deep.equal(['stream_1']);
            expectSameTraffic(a, b);
            expect(b.periodSwitches[0].at - T0).to.equal(a.periodSwitches[0].at - T0);
            expect(a.endedAt, 'a never ended').to.not.equal(null);
            expect(b.endedAt - T0).to.equal(a.endedAt - T0);
        });

        it('go on to the second period at the same moment, one\'s playhead behind the clock by a seek across a hole in its audio', async function () {
            const [a, b] = await playPeriods([
                { name: 'a', periods: [{ media: title(A_VIDEO), audio: title(A_AUDIO) },
                    { media: title(B_VIDEO), audio: title(B_AUDIO) }] },
                { name: 'b', periods: [{ media: title(B_VIDEO),
                    audio: title(B_AUDIO, { seconds: { 4: 1.92 }, starts: { 5: 10 } }) },
                { media: title(A_VIDEO), audio: title(A_AUDIO) }] }
            ], 45000);

            expect(b.playhead.seeks.length).to.equal(1);
            expect(a.periodSwitches.length).to.equal(1);
            expect(b.periodSwitches.length).to.equal(1);
            expect(b.periodSwitches[0].at - T0).to.equal(a.periodSwitches[0].at - T0);
            // At the period's end by the clock, a's real playhead is there too, and b's still short of it by what its
            // seek cost.
            expect(a.periodSwitches[0].playhead).to.be.closeTo(16, 0.01);
            expect(b.periodSwitches[0].playhead).to.be.closeTo(16 - 0.14, 0.01);
            expectSameTraffic(a, b);
            expect(b.endedAt - T0).to.equal(a.endedAt - T0);
        });

        // The first period has finished buffering where its last segment's append ends, and the second loads from
        // then: a member whose last segment is larger takes longer to append it. The second period's first requests
        // go out the wait after the first period's last response, as any request after a response does.
        // A second period short enough to be buffered whole while the first plays. The media source's end waits for the
        // end of the plan all the same, so that b's element is put at the end of its media while it is open (END-12).
        it('end playback where the plan ends with a second period buffered whole while the first plays', async function () {
            const [a, b] = await playPeriods([
                { name: 'a', periods: [{ media: title(A_VIDEO), audio: title(A_AUDIO) },
                    { media: title(B_VIDEO.slice(0, 2)), audio: title(B_AUDIO.slice(0, 2)) }] },
                { name: 'b', periods: [{ media: title(B_VIDEO), audio: title(B_AUDIO) },
                    { media: title(A_VIDEO.slice(0, 2)),
                        audio: title(A_AUDIO.slice(0, 2), { seconds: { 0: 1.92 }, starts: { 1: 2 } }) }] }
            ], 30000);

            const lastRequestAt = Math.max(...a.wire.filter((r) => r.streamId === 'stream_1').map((r) => r.at));
            expect(lastRequestAt, 'the second period not buffered while the first plays')
                .to.be.below(a.periodSwitches[0].at);
            expect(a.endedAt, 'a never ended').to.not.equal(null);
            expect(b.endedAt - T0).to.equal(a.endedAt - T0);
            expect(a.endOfStreamAt - T0).to.equal(a.endedAt - T0);
            expect(b.endOfStreamAt - T0).to.equal(b.endedAt - T0);
            const atEnd = b.internalSeeks.filter((k) => k.at === b.endedAt);
            expect(atEnd.length).to.equal(1);
            expect(atEnd[0].readyState).to.equal('open');
            expectSameTraffic(a, b);
        });

        it('load the second period at the same moment where the first period\'s last appends take different times', async function () {
            const appendLatencyMs = (bytes) => bytes / 500;
            const [a, b] = await playPeriods([
                { name: 'a', periods: [{ media: title(A_VIDEO), audio: title(A_AUDIO) },
                    { media: title(B_VIDEO), audio: title(B_AUDIO) }], session: { appendLatencyMs } },
                { name: 'b', periods: [{ media: title(B_VIDEO), audio: title(B_AUDIO) },
                    { media: title(A_VIDEO), audio: title(A_AUDIO) }], session: { appendLatencyMs } }
            ], 45000);

            expect(a.wire.filter((r) => r.streamId === 'stream_1').length).to.be.above(8);
            expectSameTraffic(a, b);
        });

        // A wait of 5 ms and a millisecond per 1,000 bytes appended: b's last segment of the first period (9,000 bytes)
        // takes longer to append than the wait, a's (3,000) does not, so b's second period comes into being after the
        // moment its first tick is due. It ticks a margin past that moment in both (END-13).
        it('load the second period at the same moment where one\'s last append of the first outlasts the wait', async function () {
            const session = { appendLatencyMs: (bytes) => bytes / 1000, settings: { dodge: { scheduleWaitBase: 5 } } };
            const [a, b] = await playPeriods([
                { name: 'a', periods: [{ media: title(A_VIDEO), audio: title(A_AUDIO) },
                    { media: title(B_VIDEO), audio: title(B_AUDIO) }], session },
                { name: 'b', periods: [{ media: title(B_VIDEO), audio: title(B_AUDIO) },
                    { media: title(A_VIDEO), audio: title(A_AUDIO) }], session }
            ], 45000);

            expect(A_VIDEO[7]).to.equal(SMALL);
            expect(B_VIDEO[7]).to.equal(BIG);
            expect(a.wire.filter((r) => r.streamId === 'stream_1').length).to.be.above(8);
            expectSameTraffic(a, b);
        });

        // A member whose first period's media is shorter is declared at the set's length (the MPD the extended
        // manifest carries says so), and sends trailing padding to the end of it; its element stands at the end of its
        // media while the playhead clock plays through the padding, and is put at the second period's start where the
        // period ends.
        it('go on to the second period at the same moment where one\'s first period is shorter, declared at the set\'s length', async function () {
            const [a, b] = await playPeriods([
                { name: 'a', periods: [{ media: title(A_VIDEO), audio: title(A_AUDIO) },
                    { media: title(B_VIDEO), audio: title(B_AUDIO) }] },
                { name: 'b', periods: [
                    { media: title(B_VIDEO.slice(0, 6)), audio: title(B_AUDIO.slice(0, 6)), duration: 16 },
                    { media: title(A_VIDEO), audio: title(A_AUDIO) }] }
            ], 45000);

            expect(a.periodSwitches.length).to.equal(1);
            expect(b.periodSwitches.length).to.equal(1);
            expect(b.periodSwitches[0].at - T0).to.equal(a.periodSwitches[0].at - T0);
            expect(b.periodSwitches[0].playhead).to.be.closeTo(12, 0.01);
            const seeks = b.internalSeeks.map((k) => ({ at: k.at - T0, to: k.to, internal: k.internal }));
            expect(seeks[0]).to.deep.equal({ at: b.periodSwitches[0].at - T0, to: 16, internal: true });
            expectSameTraffic(a, b);
            expect(a.endedAt, 'a never ended').to.not.equal(null);
            expect(b.endedAt - T0).to.equal(a.endedAt - T0);
            // The only other is the end of the plan's, a millisecond past the end of the media (END-12).
            expect(seeks.slice(1).every((k) => k.at === b.endedAt - T0), JSON.stringify(seeks))
                .to.be.true; // jshint ignore:line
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
