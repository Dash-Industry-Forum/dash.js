import Constants from '../../src/Constants.js';
import {expect} from 'chai';
import Utils from '../../src/Utils.js';

import {
    checkIsNotProgressing,
    initializeDashJsAdapter,
    playForDuration
} from '../common/common.js';

import {
    checkDodgeNotActive,
    defendedSettings
} from '../common/dodge.js';

const TESTCASE = Constants.TESTCASES.DODGE.POLICY_SIDE_CHANNELS;

// What strict mode 'max' reports about the player's own settings, and leaves as they are, needs no playback; the unit
// suite covers it (POL-9). A side channel in the MPD does: a DRM-protected source plays under its warning in the
// default mode and is refused under 'max' (POL-3), the error log naming it (the vector's `refusal`), since another
// gate could refuse the same source first. The vector declares ClearKey, which every browser has: under a key system
// the browser lacks (Widevine in a fresh Firefox profile), dash.js removes the protected representations and the source
// is refused as one the device cannot decode (SRC-12) before the DRM warning could matter.
Utils.getTestvectorsForTestcase(TESTCASE).forEach((item) => {
    const mpd = item.url;

    describe(`${TESTCASE} - ${item.name} - ${mpd}`, () => {

        describe(`with the default strict mode`, () => {
            let playerAdapter;

            before(async () => {
                playerAdapter = initializeDashJsAdapter(item, mpd, {});

                // Wait for player to initialize and Dodge module to run registerExtensions
                await playForDuration(8000);
            })

            after(() => {
                if (playerAdapter) {
                    playerAdapter.destroy();
                }
            })

            it('Dodge defense should be active (DRM allowed with warning)', () => {
                const isActive = playerAdapter.isDodgeActive();
                expect(isActive).to.be.true;
            })
        })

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

            it(`The error log says why`, () => {
                const errors = playerAdapter.getLogEvents()[dashjs.Debug.LOG_LEVEL_ERROR] || []; // jshint ignore:line
                const message = `Expected an error naming ${item.refusal}, the log was ${JSON.stringify(errors)}`;
                expect(errors.some(line => line.indexOf(item.refusal) !== -1), message).to.be.true; // jshint ignore:line
            })
        })
    })
})
