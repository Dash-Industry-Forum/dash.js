import { getSwitchDryTimeInSeconds } from '../../../../src/dodge/plan/CyclePlan.js';

import { expect } from 'chai';

// ************************************************************************
// TESTS
// ************************************************************************

// A representation switch resumes the new representation at a burst boundary
// every member of an anonymity set shares, prefetchBursts bursts before the burst
// that releases the first segment not yet released, and nothing new reaches the
// buffer until that burst's buffer directive has gone out.
describe('Dodge switch cost', function () {
    // One burst a segment, each carrying the next segment's first piece: a piece is
    // fetched at most one burst before its segment's release (prefetchBursts 1). No init
    // cycles, but the array, as the registry holds every stream.
    function stream(ranges) {
        return {
            prefetchBursts: 1,
            init: [],
            data: [
                { index: 0, range: ranges[0] },
                { index: 1, range: '0-49999', buffer: [0] },
                { index: 1, range: '50000-99999' },
                { index: 2, range: '0-49999', buffer: [1] },
                { index: 2, range: '50000-99999' },
                { index: 3, range: '0-49999', buffer: [2] },
                { index: 3, range: '50000-99999' },
                { index: 4, range: '0-49999', buffer: [3] },
                { index: 4, range: ranges[1], buffer: [4] }
            ]
        };
    }
    const abrInputs = { throughputInKbit: 1600, latencyInMs: 12.5, waitInMs: 37.5 };

    it('fetches every cycle from the resume point to the buffer directive that releases the first segment not yet released', function () {
        // The cursor at 4: segments 0 and 1 released, 2 not. On the new representation
        // segment 2 is released at cycle 5 and resumed one burst back, at cycle 2:
        // cycles 2 to 5, four requests, 200 kB.
        const dry = getSwitchDryTimeInSeconds(stream(['0-99999', '50000-99999']), stream(['0-99999', '50000-99999']), 4, abrInputs);
        expect(dry).to.be.closeTo(4 * 0.05 + 200000 * 8 / 1600000, 1e-9);
    });

    it('reads the plan alone: members whose cycles differ in what is real and what is padding cost the same', function () {
        // Another member's plan: the same sizes at the same places, a padding cycle where this
        // one has segment 2's second piece.
        const padded = stream(['0-99999', '50000-99999']);
        padded.data[4] = { index: 0, range: '0-49999', padding: true };
        expect(getSwitchDryTimeInSeconds(stream(['0-99999', '50000-99999']), padded, 4, abrInputs))
            .to.equal(getSwitchDryTimeInSeconds(stream(['0-99999', '50000-99999']), stream(['0-99999', '50000-99999']), 4, abrInputs));
    });

    it('costs nothing to wait for once every segment is released, as in trailing padding', function () {
        expect(getSwitchDryTimeInSeconds(stream(['0-99999', '50000-99999']), stream(['0-99999', '50000-99999']), 9, abrInputs)).to.be.null; // jshint ignore:line
    });

    // A member in its trailing padding switches where a longer member of its set does, so
    // the guard prices its switch as the longer member's: a trailing buffer directive releases
    // a trailing index as the longer member's releases a segment (DefenseRegistry).
    it('prices a member in its trailing padding as a longer member at the same cursor, by the bursts they share', function () {
        const short = stream(['0-99999', '50000-99999']);
        short.data[5] = { index: 0, range: '0-49999', padding: true, buffer: [2] };
        short.data[6] = { index: 0, range: '50000-99999', padding: true };
        short.data[7] = { index: 1, range: '0-49999', padding: true, buffer: true };
        short.data[8] = { index: 1, range: '50000-99999', padding: true, buffer: true };
        const long = stream(['0-99999', '50000-99999']);
        expect(getSwitchDryTimeInSeconds(short, short, 6, abrInputs))
            .to.be.closeTo(4 * 0.05 + 200000 * 8 / 1600000, 1e-9);
        expect(getSwitchDryTimeInSeconds(short, short, 6, abrInputs))
            .to.equal(getSwitchDryTimeInSeconds(long, long, 6, abrInputs));
    });

    // A switch restarts the new representation's init sequence (SW-3), and its init
    // cycles go out before any data cycle: a plan that fetches lower rungs' inits as
    // alternates has many.
    it('counts the new representation\'s init cycles, which a switch fetches first', function () {
        const from = stream(['0-99999', '50000-99999']);
        const to = stream(['0-99999', '50000-99999']);
        const plain = getSwitchDryTimeInSeconds(from, to, 4, abrInputs);
        to.init = [{ range: '0-855' }, { range: '0-855', quality: 'other', buffer: true }];
        expect(getSwitchDryTimeInSeconds(from, to, 4, abrInputs))
            .to.be.closeTo(plain + 2 * 0.05 + 2 * 856 * 8 / 1600000, 1e-9);
    });

    it('does not guess the size of an init cycle without a range', function () {
        const to = stream(['0-99999', '50000-99999']);
        to.init = [{ buffer: true }];
        expect(getSwitchDryTimeInSeconds(stream(['0-99999', '50000-99999']), to, 4, abrInputs)).to.be.null; // jshint ignore:line
    });

    it('does not guess the size of a range without an end', function () {
        const open = stream(['0-99999', '50000-']);
        open.data[5] = { index: 3, range: '0-', buffer: [2] };
        expect(getSwitchDryTimeInSeconds(stream(['0-99999', '50000-99999']), open, 4, abrInputs)).to.be.null; // jshint ignore:line
    });

    // Open: a cycle without a range is a whole segment, whose size the plan does not
    // state, so the refetch is not priced, and the guard holds nothing. A set in which
    // one member fetches a segment whole where another fetches a padding cycle of the same
    // size would then be held differently at the same point. The validator accepts
    // such a cycle, though plans written with closed ranges throughout never have
    // one. Pinned as it is, so a change would be visible here.
    it('a whole-segment cycle without a range is not priced, where a ranged padding cycle of the same size is', function () {
        const whole = stream(['0-99999', '50000-99999']);
        whole.data[4] = { index: 2 };
        const padded = stream(['0-99999', '50000-99999']);
        padded.data[4] = { index: 0, range: '0-49999', padding: true };
        const from = stream(['0-99999', '50000-99999']);

        expect(getSwitchDryTimeInSeconds(from, whole, 4, abrInputs)).to.be.null; // jshint ignore:line
        expect(getSwitchDryTimeInSeconds(from, padded, 4, abrInputs)).to.be.a('number');
    });

    it('does not guess without a throughput', function () {
        const s = stream(['0-99999', '50000-99999']);
        expect(getSwitchDryTimeInSeconds(s, s, 4, Object.assign({}, abrInputs, { throughputInKbit: NaN }))).to.be.null;
        expect(getSwitchDryTimeInSeconds(s, s, 4, Object.assign({}, abrInputs, { throughputInKbit: 0 }))).to.be.null;
    });
});
