import { getSwitchDryTimeInSeconds } from '../../../../src/dodge/utils/SwitchCost.js';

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
    // fetched at most one burst before its segment's release (prefetchBursts 1).
    function stream(ranges) {
        return {
            prefetchBursts: 1,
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

    it('reads the plan alone: members whose cycles differ in what is real and what is a decoy cost the same', function () {
        // Another member's plan: the same sizes at the same places, a decoy where this
        // one has segment 2's second piece.
        const decoys = stream(['0-99999', '50000-99999']);
        decoys.data[4] = { index: 0, range: '0-49999', padding: true };
        expect(getSwitchDryTimeInSeconds(stream(['0-99999', '50000-99999']), decoys, 4, abrInputs))
            .to.equal(getSwitchDryTimeInSeconds(stream(['0-99999', '50000-99999']), stream(['0-99999', '50000-99999']), 4, abrInputs));
    });

    it('costs nothing to wait for once every segment is released, as in trailing padding', function () {
        expect(getSwitchDryTimeInSeconds(stream(['0-99999', '50000-99999']), stream(['0-99999', '50000-99999']), 9, abrInputs)).to.be.null; // jshint ignore:line
    });

    it('does not guess the size of a range without an end', function () {
        const open = stream(['0-99999', '50000-']);
        open.data[5] = { index: 3, range: '0-', buffer: [2] };
        expect(getSwitchDryTimeInSeconds(stream(['0-99999', '50000-99999']), open, 4, abrInputs)).to.be.null; // jshint ignore:line
    });

    it('does not guess without a throughput', function () {
        const s = stream(['0-99999', '50000-99999']);
        expect(getSwitchDryTimeInSeconds(s, s, 4, Object.assign({}, abrInputs, { throughputInKbit: NaN }))).to.be.null;
        expect(getSwitchDryTimeInSeconds(s, s, 4, Object.assign({}, abrInputs, { throughputInKbit: 0 }))).to.be.null;
    });
});
