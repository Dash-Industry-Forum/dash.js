import Constants from '../../src/Constants.js';
import { expect } from 'chai';
import Utils from '../../src/Utils.js';

import {
    checkForEndedEvent,
    initializeDashJsAdapter
} from '../common/common.js';

import {
    checkDodgeActive,
    defendedSettings
} from '../common/dodge.js';

const TESTCASE = Constants.TESTCASES.DODGE.PLAYER_TEXT_OFF;

// A defended text track switched off during playback. dash.js stops reporting
// the text level once text is off, and the playhead clock a defended stream's
// level is measured against waited at text's last buffered end for the rest of
// the session: the video and audio levels stopped falling, no request went out,
// and playback stopped once the buffers ran out (PACE-11). The clock waits only
// for the media types the player plays.
const TEXT_OFF_AT_S = 6;
const TEXT_OFF_WITHIN_MS = 30000;

Utils.getTestvectorsForTestcase(TESTCASE).forEach((item) => {
    const mpd = item.url;

    describe(`${TESTCASE} - ${item.name} - ${mpd}`, () => {
        let playerAdapter;

        before(async () => {
            playerAdapter = initializeDashJsAdapter(item, mpd, defendedSettings());
            await checkDodgeActive(playerAdapter);
            const deadline = Date.now() + TEXT_OFF_WITHIN_MS;
            while (playerAdapter.getCurrentTime() < TEXT_OFF_AT_S && Date.now() < deadline) {
                await playerAdapter.sleep(250);
            }
            playerAdapter.setTextTrack(-1);
        })

        after(() => {
            if (playerAdapter) {
                playerAdapter.destroy();
            }
        })

        it(`Text is switched off`, () => {
            expect(playerAdapter.getCurrentTextTrackIndex()).to.equal(-1);
        })

        it(`Playback reaches the end of the content`, async () => {
            await checkForEndedEvent(playerAdapter);
        })
    })
})
