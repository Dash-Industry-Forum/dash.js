import Constants from '../../src/Constants.js';
import {expect} from 'chai';
import Utils from '../../src/Utils.js';

import {
    checkIsNotProgressing,
    initializeDashJsAdapter,
    playForDuration
} from '../common/common.js';

const TESTCASE = Constants.TESTCASES.DODGE.POLICY_SOURCE_REFUSED;

// How long the source is given to load and be refused, and long enough that a segment request escaping
// before the refusal would land inside the window.
const LOAD_ATTEMPT_MS = 8000;

// Mirrors src/dodge/errors/DodgeErrors.js. The functional tests run against the built bundle rather than
// the sources, so the value is repeated here.
const DODGE_STRICT_MODE_ERROR_CODE = 300;

/**
 * Sources the runtime refuses for what their MPD says, under the default strict mode. The unit suite pins each
 * rule; this test pins what reaches an application in a browser: a strict mode error on the player, an error log
 * that says why, and nothing on the wire. Each vector names, in `refusal`, the part of the log that says why.
 *
 * - An MPD that asks to be refreshed (SRC-11): dash.js would refetch it at an interval the title chooses.
 * - An MPD with a representation this browser cannot decode (SRC-12): dash.js would drop it, and the title
 *   would play another ladder than its set.
 * - An MPD with a sidecar text track the extended manifest has no stream entry for (SRC-9): its one request
 *   would be blocked, and the subtitle would be missing with no error.
 */
Utils.getTestvectorsForTestcase(TESTCASE).forEach((item) => {
    const mpd = item.url;

    describe(`${TESTCASE} - ${item.name} - ${mpd}`, () => {
        let playerAdapter;
        let trafficPromise;

        before(async () => {
            playerAdapter = initializeDashJsAdapter(item, mpd);
            trafficPromise = playerAdapter.collectDodgeTraffic(LOAD_ATTEMPT_MS);
            await playForDuration(LOAD_ATTEMPT_MS);
        })

        after(() => {
            if (playerAdapter) {
                playerAdapter.destroy();
            }
        })

        it(`Playback should not progress`, async () => {
            await checkIsNotProgressing(playerAdapter);
        })

        it(`The refusal is reported to the application as a Dodge strict mode error`, () => {
            const codes = playerAdapter.getErrorEvents().map(e => e.error && e.error.code);
            expect(codes).to.include(DODGE_STRICT_MODE_ERROR_CODE,
                'Expected a Dodge strict mode error on the player, saw ' + JSON.stringify(codes));
        })

        it(`The error log says why`, () => {
            const errors = playerAdapter.getLogEvents()[dashjs.Debug.LOG_LEVEL_ERROR] || []; // jshint ignore:line
            const message = `Expected an error naming ${item.refusal}, the log was ${JSON.stringify(errors)}`;
            expect(errors.some(line => line.indexOf(item.refusal) !== -1), message).to.be.true; // jshint ignore:line
        })

        it(`No segments are requested`, async () => {
            const traffic = await trafficPromise;
            expect(traffic.length).to.equal(0, 'Expected no segment requests from a refused source');
        })
    })
})
