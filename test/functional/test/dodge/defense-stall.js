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

const TESTCASE = Constants.TESTCASES.DODGE.DEFENSE_STALL;

// When a defense can no longer run its cycles, it has to stop rather than carry
// on: requests that are no longer under cycle control are the traffic pattern
// the whole system exists to suppress. An origin that ignores the Range header
// is such a case (STALL-4): DodgeHandler stalls the stream and
// DodgeScheduleControllerOverride declines to schedule it again.
//
// A download that fails is not (STALL-3): the cycle is requested again, built
// from the plan at the same place, after dash.js's retry interval, and the
// stream does not move on without it; once the origin serves it, the
// stream goes on.
//
// Both invariants are about what reaches the network, so they are asserted
// against the XHR log rather than against the request objects dash.js builds.
// For the stall, the checks are that the stalled media type goes quiet, that a
// seek does not restart it, and that the other media type is still able to
// request after that seek.

// Let the defense get going before breaking it, so the stall lands mid-stream.
const REQUESTS_BEFORE_FAULT = 4;

// Long enough for the retry policy to run out (3 attempts) and for several
// schedule ticks to have passed afterwards, counted from the first request the
// fault reached.
const STALL_SETTLE_MS = 15000;

// The fault lands on the request after the first REQUESTS_BEFORE_FAULT, which a
// plan of whole segments makes only once its buffer wants more: up to this long
// after the fault is armed.
const FAULT_WITHIN_MS = 30000;

// A stalled stream must stay quiet across this window, even across a seek.
const QUIET_WINDOW_MS = 8000;

const VIDEO_URL_MARK = 'bbb_30fps_';
const AUDIO_URL_MARK = 'bbb_a64k';

function requestsMatching(log, mark) {
    return log.filter((entry) => entry.url.indexOf(mark) !== -1);
}

// What identifies a cycle on the wire: the path, without the query the padding
// extends and without the mark the fault injection adds, and the Range header.
function cycleOf(entry) {
    return entry.url.split('?')[0].replace('.dodge-missing', '') + ' ' + entry.range;
}

Utils.getTestvectorsForTestcase(TESTCASE).forEach((item) => {
    const mpd = item.url;

    describe(`${TESTCASE} - a segment the origin does not serve - ${item.name} - ${mpd}`, () => {
        let playerAdapter;
        let faulted = [];

        before(async () => {
            playerAdapter = initializeDashJsAdapter(item, mpd, defendedSettings());
            playerAdapter.startWireRequestLog();
            await checkDodgeActive(playerAdapter);
            playerAdapter.startWireFaultInjection({
                kind: 'notFound',
                urlMatch: VIDEO_URL_MARK,
                skip: REQUESTS_BEFORE_FAULT
            });
            const deadline = Date.now() + FAULT_WITHIN_MS;
            while (playerAdapter.getWireFaultAppliedCount() === 0 && Date.now() < deadline) {
                await playerAdapter.sleep(250);
            }
            await playForDuration(STALL_SETTLE_MS);
            faulted = requestsMatching(playerAdapter.getWireRequestLog(), VIDEO_URL_MARK)
                .filter((entry) => entry.url.indexOf('.dodge-missing') !== -1);
        })

        after(() => {
            if (playerAdapter) {
                playerAdapter.destroy();
            }
        })

        it(`The fault was actually injected`, () => {
            expect(playerAdapter.getWireFaultAppliedCount()).to.be.above(0,
                'Expected the fault to have been carried out on at least one request');
        })

        it(`The failed cycle is requested again, and nothing after it`, () => {
            // HTTPLoader's own retries and the runtime's requests of the cycle
            // after them: well over one request, and every one of them the same
            // cycle.
            expect(faulted.length, 'Expected the failed cycle to be requested again').to.be.above(4);
            const cycles = new Set(faulted.map(cycleOf));
            expect([...cycles], 'Expected every request since the fault to be the failed cycle').to.have.lengthOf(1);
        })

        it(`The stream goes on once the origin serves the cycle`, async () => {
            const failedCycle = cycleOf(faulted[0]);
            const before = requestsMatching(playerAdapter.getWireRequestLog(), VIDEO_URL_MARK).length;
            playerAdapter.stopWireFaultInjection();
            await playForDuration(QUIET_WINDOW_MS);
            const after = requestsMatching(playerAdapter.getWireRequestLog(), VIDEO_URL_MARK).slice(before);
            expect(after.length, 'Expected video requests once the cycle was served').to.be.above(1);
            expect(cycleOf(after[0]), 'Expected the failed cycle to be the first served').to.equal(failedCycle);
            expect(after.some((entry) => cycleOf(entry) !== failedCycle),
                'Expected the stream to move on past the failed cycle').to.be.true;
        })

        it(`The failure is reported in the log`, () => {
            const warnings = playerAdapter.getLogEvents()[dashjs.Debug.LOG_LEVEL_WARNING] || []; // jshint ignore:line
            expect(warnings.some((message) => message.indexOf('requesting the same cycle again') !== -1),
                'Expected the failure to be explained in the log, saw ' + JSON.stringify(warnings)).to.be.true;
        })
    })
});

[
    {
        kind: 'ignoreRange',
        label: 'an origin that ignores the Range header',
        // Only reproduces anything on a defense that asks for part of a
        // segment. When every cycle asks for a whole one there is no Range
        // header to drop, so an origin that ignores Range answers byte for byte
        // what was expected and there is nothing for the runtime to detect.
        // The vectors that qualify say so in the stream configuration.
        requiresPartialRanges: true
    }
].forEach((fault) => {

    Utils.getTestvectorsForTestcase(TESTCASE).forEach((item) => {
        const mpd = item.url;

        if (fault.requiresPartialRanges && !item.dodgePartialRanges) {
            return;
        }

        describe(`${TESTCASE} - ${fault.label} - ${item.name} - ${mpd}`, () => {
            let playerAdapter;
            let videoAtStall = 0;
            let audioBeforeSeek = 0;

            before(async () => {
                playerAdapter = initializeDashJsAdapter(item, mpd, defendedSettings());

                // Order matters: the log wraps first so it records the faulted
                // request as it actually went out.
                playerAdapter.startWireRequestLog();

                await checkDodgeActive(playerAdapter);

                playerAdapter.startWireFaultInjection({
                    kind: fault.kind,
                    urlMatch: VIDEO_URL_MARK,
                    skip: REQUESTS_BEFORE_FAULT
                });

                await playForDuration(STALL_SETTLE_MS);

                const log = playerAdapter.getWireRequestLog();
                videoAtStall = requestsMatching(log, VIDEO_URL_MARK).length;
            })

            after(() => {
                if (playerAdapter) {
                    playerAdapter.destroy();
                }
            })

            it(`The fault was actually injected`, () => {
                // Without this the quiet assertions below would pass on a run
                // where nothing ever matched and nothing ever broke.
                expect(playerAdapter.getWireFaultCount()).to.be.above(REQUESTS_BEFORE_FAULT,
                    'Expected the fault rule to have matched more requests than it let through');
                expect(playerAdapter.getWireFaultAppliedCount()).to.be.above(0,
                    'Expected the fault to have been carried out on at least one request');
            })

            it(`The stalled media type stops reaching the wire`, async () => {
                await playForDuration(QUIET_WINDOW_MS);

                const log = playerAdapter.getWireRequestLog();
                const now = requestsMatching(log, VIDEO_URL_MARK).length;
                expect(now).to.equal(videoAtStall,
                    `Expected no further video requests after the stall, saw ${now - videoAtStall} more. ` +
                    'A stalled stream that keeps requesting is fetching outside cycle control');
            })

            it(`A seek does not restart the stalled stream`, async () => {
                // StreamProcessor restarts the schedule timer on a seek for any
                // media type, and on every fragment completion for text, which
                // is why the stall is enforced in _shouldClearScheduleTimer
                // rather than at the point of failure.
                const before = requestsMatching(playerAdapter.getWireRequestLog(), VIDEO_URL_MARK).length;
                audioBeforeSeek = requestsMatching(playerAdapter.getWireRequestLog(), AUDIO_URL_MARK).length;

                playerAdapter.seek(Math.round(playerAdapter.getDuration() * 0.5));
                await playForDuration(QUIET_WINDOW_MS);

                const after = requestsMatching(playerAdapter.getWireRequestLog(), VIDEO_URL_MARK).length;
                expect(after).to.equal(before,
                    `Expected the seek not to restart the stalled stream, saw ${after - before} video requests`);
            })

            it(`The stall is scoped to one media type`, () => {
                // Audio goes quiet shortly after video does, but not because it
                // is stalled. ScheduleController._getBufferTargetForAudio caps
                // the audio buffer target at the video buffer level plus one
                // second whenever there is a video track, so audio stops
                // asking for segments once video stops filling its buffer.
                // Comparing when each type last reached the wire therefore
                // races the video retry tail.
                //
                // The seek above flushes the video buffer, which drops that cap
                // back to a single segment and re-opens audio scheduling. Audio
                // that is itself stalled stays quiet through that; audio that
                // was only following video's buffer level requests again.
                const audioAfterSeek = requestsMatching(playerAdapter.getWireRequestLog(), AUDIO_URL_MARK).length;
                expect(audioAfterSeek).to.be.above(audioBeforeSeek,
                    'Expected audio to request again after the seek, so the stall is scoped to one media ' +
                    `type (audio requests before the seek ${audioBeforeSeek}, after ${audioAfterSeek})`);
            })

            it(`The stall is reported in the error log`, () => {
                const errors = playerAdapter.getLogEvents()[dashjs.Debug.LOG_LEVEL_ERROR] || []; // jshint ignore:line
                const explained = errors.some((message) =>
                    message.indexOf('stalling') !== -1 || message.indexOf('Stalling') !== -1);
                expect(explained,
                    'Expected the stall to be explained in the error log, saw ' + JSON.stringify(errors)).to.be.true;
            })
        })
    })
})
