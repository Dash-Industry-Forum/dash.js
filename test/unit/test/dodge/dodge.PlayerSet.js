import {
    describeAround, describeDodge, describeElement, drawSet, firstDifference, installBrowser, playSet
} from '../../helpers/DodgePlayerSet.js';

import sinon from 'sinon';
import { expect } from 'chai';

// How far apart members' `ended` may come: the simulated element looks at its playhead every 5 ms.
const END_TOLERANCE_MS = 10;

// The real clock, for how long each set takes to play.
const realNow = performance.now.bind(performance);

// Members of an anonymity set, drawn from a seed, played side by side through dash.js's own player on a simulated
// browser (DodgePlayerSet): every member must send the same requests at the same moments, whatever its own length,
// encoding, holes and audio, through a rate the set shares and a viewer's seeks and pauses; and every member's
// playback must end, at the same moment (SET-1, SET-6).
describe('Dodge anonymity set in the player', function () {
    this.timeout(600000);
    let sandbox, clock, browser, members;

    beforeEach(function () {
        // A sandbox of its own: sinon's default one keeps every clock it fakes, and with each clock's pending timers
        // the members they would have run, a set's players and media in every test after it.
        sandbox = sinon.createSandbox();
        clock = sandbox.useFakeTimers({ now: 1700000000000,
            toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
        browser = installBrowser();
        members = [];
    });

    afterEach(function () {
        members.forEach((m) => m.destroy());
        browser.uninstall();
        sandbox.restore();
    });

    // Seeds to play: karma's client configuration may name others (playerSetFirstSeed and playerSetSeeds, or
    // playerSetSeedList), give the members settings of their own (playerSetSettings, as JSON), and play segments of
    // another duration (playerSetSegmentDuration, in seconds).
    const karmaConfig = (typeof window !== 'undefined' && window.__karma__ && window.__karma__.config) || {};
    const first = Number(karmaConfig.playerSetFirstSeed || 1);
    const count = Number(karmaConfig.playerSetSeeds || 20);
    const seeds = karmaConfig.playerSetSeedList ? String(karmaConfig.playerSetSeedList).split(',').map(Number) :
        Array.from({ length: count }, (_, i) => first + i);
    seeds.forEach((seed) => {
        it('seed ' + seed + ': every member sends the same requests at the same moments, and ends with the others', async function () {
            const set = drawSet(seed, { shape: karmaConfig.playerSetShape, isSpreadWide: !!karmaConfig.playerSetWide,
                segmentDuration: Number(karmaConfig.playerSetSegmentDuration) || undefined });
            const began = realNow();
            members = await playSet(clock, set, {
                logged: karmaConfig.playerSetLog ? String(karmaConfig.playerSetLog).split(',') : [],
                settings: karmaConfig.playerSetSettings ? JSON.parse(karmaConfig.playerSetSettings) : undefined
            });
            members.filter((m) => m.logs.length).forEach((m) => {
                console.log('PLAYERLOG ' + m.name + '\n' + m.logs.slice(-Number(karmaConfig.playerSetLogLines || 200))
                    .map((l) => (l.at - m.startedAt) + ' ' + l.message).join('\n'));
            });
            const summary = 'seed ' + seed + ' (' + set.shape + '; ' + set.members.map((m) => m.contentSeconds + ' s').join(', ') + '; ' +
                (set.startVideoKbps ? 'video from ' + set.startVideoKbps + ' kbit/s; ' : '') +
                JSON.stringify(set.pageSettings) + '; ' +
                set.network.description + '; ' + JSON.stringify(set.actions) + '; ' +
                Math.round(realNow() - began) + ' ms)';
            if (karmaConfig.playerSetVerbose) {
                console.log('PLAYERSET ' + summary + ' ' + JSON.stringify(members.map((m) => ({
                    requests: m.wire.length,
                    higher: m.wire.filter((w) => w.path.indexOf('/v2/') === 0).length,
                    internalSeeks: m.internalSeeks.length,
                    switches: m.switches.map((r) => (r.at - m.startedAt) + ':' + r.mediaType + ':' + r.from + ':' + r.queued),
                    switchReleases: m.switchReleases.map((r) => (r.at - m.startedAt) + ':' + r.index),
                    ended: m.endedAt === null ? null : m.endedAt - m.startedAt
                }))));
            }
            members.forEach((m) => {
                expect(m.errors.map((e) => String(e.error && (e.error.message || e.error.code))),
                    m.name + ' errors, ' + summary).to.deep.equal([]);
                // A switch drops what the outgoing representation had queued, and releases nothing (SW-5).
                expect(m.switchReleases.map((r) => r.index), m.name + ' released queued segments at a switch, ' +
                    summary).to.deep.equal([]);
                const last = m.events.length ? m.events[m.events.length - 1].at : Date.now();
                expect(m.endedAt, m.name + ' ended, ' + summary + '\n' + describeElement(m) + '\n' +
                    describeDodge(m) + '\n' + describeAround(m, last, 4000)).to.not.equal(null);
            });
            for (let k = 1; k < members.length; k++) {
                const difference = firstDifference(members[0], members[k]);
                const at = difference ? (difference.a || difference.b).at : 0;
                expect(difference, 'request ' + (difference && difference.index) + ', ' + summary + '\n' +
                    (difference ? describeAround(members[0], at) + '\n' + describeAround(members[k], at) : ''))
                    .to.equal(null);
                // The end of the plan puts each element at the end of its own media, whose `ended` the simulated
                // element fires at its next look: a tick apart at most (SET-6).
                expect(Math.abs(members[k].endedAt - members[0].endedAt), members[k].name + ' ended apart, ' + summary)
                    .to.be.at.most(END_TOLERANCE_MS);
            }
        });
    });
});
