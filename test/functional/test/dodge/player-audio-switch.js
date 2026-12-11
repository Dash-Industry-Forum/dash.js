import Constants from '../../src/Constants.js';
import { expect } from 'chai';
import Utils from '../../src/Utils.js';

import {
    initializeDashJsAdapter,
    playForDuration
} from '../common/common.js';

import {
    checkDodgeActive,
    defendedSettings
} from '../common/dodge.js';

const TESTCASE = Constants.TESTCASES.DODGE.PLAYER_AUDIO_SWITCH;

// A switch of the audio track (another language) during defended playback. dash.js replaces the audio buffer and
// asks for media at the playhead, as it does for a seek; the defense must serve the new track's plan from there.
const SWITCH_AT_S = 8;
const SWITCH_WITHIN_MS = 30000;
const PLAY_AFTER_MS = 20000;
// Playback may stand while the new track's first segment comes in.
const MIN_PROGRESS_S = 15;

Utils.getTestvectorsForTestcase(TESTCASE).forEach((item) => {
    const mpd = item.url;

    describe(`${TESTCASE} - ${item.name} - ${mpd}`, () => {
        let playerAdapter;
        let from;
        let to;
        let timeAtSwitch;

        before(async () => {
            playerAdapter = initializeDashJsAdapter(item, mpd, defendedSettings());
            await checkDodgeActive(playerAdapter);
            const deadline = Date.now() + SWITCH_WITHIN_MS;
            while (playerAdapter.getCurrentTime() < SWITCH_AT_S && Date.now() < deadline) {
                await playerAdapter.sleep(250);
            }
            from = playerAdapter.getCurrentTrackFor('audio');
            to = playerAdapter.getTracksFor('audio').find((track) => track.lang !== from.lang);
            timeAtSwitch = playerAdapter.getCurrentTime();
            playerAdapter.setCurrentTrack(to);
            await playForDuration(PLAY_AFTER_MS);
        })

        after(() => {
            if (playerAdapter) {
                playerAdapter.destroy();
            }
        })

        it(`The audio track is switched`, () => {
            expect(to, 'Expected a second audio track').to.exist;
            expect(playerAdapter.getCurrentTrackFor('audio').lang).to.equal(to.lang);
        })

        it(`Playback goes on after the switch`, () => {
            const progress = playerAdapter.getCurrentTime() - timeAtSwitch;
            expect(progress, `Expected playback to go on after the switch at ${timeAtSwitch.toFixed(1)} s`)
                .to.be.at.least(MIN_PROGRESS_S);
        })

        it(`Dodge defense is still active`, async () => {
            await checkDodgeActive(playerAdapter);
        })
    })
})
