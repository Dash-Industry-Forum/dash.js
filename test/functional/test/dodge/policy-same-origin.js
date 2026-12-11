import Constants from '../../src/Constants.js';
import {expect} from 'chai';
import Utils from '../../src/Utils.js';

import {
    checkIsNotProgressing,
    initializeDashJsAdapter,
    playForDuration
} from '../common/common.js';

import {
    checkDodgeActive,
    checkDodgeNotActive,
    defendedSettings
} from '../common/dodge.js';

const TESTCASE = Constants.TESTCASES.DODGE.POLICY_SAME_ORIGIN;

// Mirrors src/dodge/errors/DodgeErrors.js. The functional tests run against the built bundle rather than
// the sources, so the value is repeated here.
const DODGE_STRICT_MODE_ERROR_CODE = 300;

/**
 * A defended source whose media is on the page's own origin (POL-10): the browser adds the page's URL as Referer and
 * its cookies to every such request, after the padding has measured it. The suite's own media cache is on the test
 * page's origin, so every vector here is such a source: refused under 'max', played with a warning under the default
 * strict mode.
 */
Utils.getTestvectorsForTestcase(TESTCASE).forEach((item) => {
    const mpd = item.url;

    describe(`${TESTCASE} - ${item.name} - ${mpd}`, () => {

        describe(`with strictMode max`, () => {
            let playerAdapter;

            before(async () => {
                playerAdapter = initializeDashJsAdapter(item, mpd, defendedSettings({ dodge: { strictMode: 'max' } }));
                await playForDuration(5000);
            })

            after(() => {
                if (playerAdapter) {
                    playerAdapter.destroy();
                }
            })

            it(`Dodge defense should not be active (the source is rejected)`, () => {
                checkDodgeNotActive(playerAdapter);
            })

            it(`Playback should not progress`, async () => {
                await checkIsNotProgressing(playerAdapter);
            })

            it(`The refusal is reported as a Dodge strict mode error that names the page's origin`, () => {
                const codes = playerAdapter.getErrorEvents().map(e => e.error && e.error.code);
                expect(codes).to.include(DODGE_STRICT_MODE_ERROR_CODE,
                    'Expected a Dodge strict mode error on the player, saw ' + JSON.stringify(codes));
                const errors = playerAdapter.getLogEvents()[dashjs.Debug.LOG_LEVEL_ERROR] || []; // jshint ignore:line
                expect(errors.some(line => line.indexOf(window.location.origin) !== -1),
                    'Expected an error naming ' + window.location.origin + ', the log was ' + JSON.stringify(errors))
                    .to.be.true; // jshint ignore:line
            })
        })

        describe(`with the default strict mode`, () => {
            let playerAdapter;

            before(async () => {
                playerAdapter = initializeDashJsAdapter(item, mpd, defendedSettings());
                await playForDuration(8000);
            })

            after(() => {
                if (playerAdapter) {
                    playerAdapter.destroy();
                }
            })

            it(`Dodge defense should be active (warning only, not blocked)`, async () => {
                await checkDodgeActive(playerAdapter);
            })
        })
    })
})
