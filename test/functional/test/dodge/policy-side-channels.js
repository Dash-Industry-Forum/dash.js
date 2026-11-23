import Constants from '../../src/Constants.js';
import {expect} from 'chai';
import Utils from '../../src/Utils.js';

import {
    initializeDashJsAdapter,
    playForDuration
} from '../common/common.js';

const TESTCASE = Constants.TESTCASES.DODGE.POLICY_SIDE_CHANNELS;

// What strict mode 'max' reports about the player's own settings, and leaves as they are, needs no playback; the unit
// suite covers it (POL-9). A side channel in the MPD does: a DRM-protected source has to play under its warning.
Utils.getTestvectorsForTestcase(TESTCASE).forEach((item) => {
    const mpd = item.url;

    describe(`${TESTCASE} - ${item.name} - ${mpd}`, () => {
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
})
