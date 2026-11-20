import Constants from '../../src/Constants.js';
import {expect} from 'chai';
import Utils from '../../src/Utils.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';

import {
    checkIsPlaying,
    checkEventHasBeenTriggered,
    checkNoCriticalErrors,
    initializeDashJsAdapter
} from '../common/common.js';

import {
    checkDodgeActive,
} from '../common/dodge.js';

/**
 * Every video init request on the wire has to come from an init cycle. More requests
 * than cycles likely means the sequence was served twice, which is what happens when the
 * alternate init append in the REL-6 sandwich leaves the ScheduleController holding the
 * alternate representation and a schedule tick rewinds the init cycles.
 */
function verifyInitCyclesRequestedOnce(traffic, extendedManifest) {
    const initRequests = traffic.filter(
        t => t.mediaType === 'video' && t.type === 'InitializationSegment'
    );

    const homeRepresentationId = initRequests
        .map(r => r.homeRepresentationId)
        .find(id => id);
    const stream = extendedManifest.streams.find(s => s.label === homeRepresentationId);
    expect(stream, `No defended stream found for home representation ${homeRepresentationId}`).to.not.be.undefined;

    const seq = initRequests.map(r => `${r.representationId}:${r.range || 'full'}`).join(' | ');
    expect(initRequests.length,
        `Expected ${stream.init.length} video init requests (one per init cycle), got ${initRequests.length}: [${seq}]`
    ).to.equal(stream.init.length);
}

const TESTCASE = Constants.TESTCASES.DODGE.PLAYER_QUALITY_OVERRIDE;

Utils.getTestvectorsForTestcase(TESTCASE).forEach((item) => {
    const mpd = item.url;

    describe(`${TESTCASE} - ${item.name} - ${mpd}`, () => {
        let playerAdapter;
        let extendedManifest;
        let trafficPromise;

        before(async () => {
            const response = await fetch(mpd);
            extendedManifest = await response.json();

            playerAdapter = initializeDashJsAdapter(item, mpd, {
                streaming: {
                    abr: {
                        autoSwitchBitrate: {
                            video: false,
                            audio: false
                        }
                    }
                },
                dodge: {
                    strictMode: false
                }
            });

            trafficPromise = playerAdapter.collectDodgeTraffic(
                Constants.TEST_TIMEOUT_THRESHOLDS.DODGE_TRAFFIC_COLLECTION
            );

            playerAdapter.registerEvent(MediaPlayerEvents.PLAYBACK_ENDED);
        })

        after(() => {
            if (playerAdapter) {
                playerAdapter.destroy();
            }
        })

        it(`Checking playing state`, async () => {
            await checkIsPlaying(playerAdapter, true);
        })

        it(`Dodge defense is active`, async () => {
            await checkDodgeActive(playerAdapter);
        })

        it(`Init cycles include alternate representation pre-fetch`, async () => {
            const traffic = await trafficPromise;

            const initRequests = traffic.filter(
                t => t.mediaType === 'video' && t.type === 'InitializationSegment'
            );

            expect(initRequests.length).to.be.at.least(2, 'Expected at least 2 video init requests (home + alternate)');

            const altInits = initRequests.filter(r => r.homeRepresentationId !== null);
            expect(altInits.length).to.be.at.least(1, 'Expected at least one init request with homeRepresentationId (alternate representation pre-fetch)');

            const altInit = altInits[0];
            expect(altInit.representationId).to.not.equal(altInit.homeRepresentationId, 'Alternate init representationId should differ from homeRepresentationId');

            const primaryStream = extendedManifest.streams.find(s =>
                s.label === altInit.homeRepresentationId
            );
            expect(primaryStream, 'homeRepresentationId should match a stream label in the extended manifest').to.not.be.undefined;

            const qualityInitCycle = primaryStream.init.find(c => c.quality);
            expect(qualityInitCycle, 'Primary stream should have an init cycle with quality override').to.not.be.undefined;
            expect(altInit.representationId).to.equal(qualityInitCycle.quality, 'Alternate init representationId should match the quality field in the manifest');
        })

        it(`Init cycles are requested once, not replayed mid-sandwich`, async () => {
            verifyInitCyclesRequestedOnce(await trafficPromise, extendedManifest);
        })

        it(`Quality override cycles fetch from alternate representation`, async () => {
            const traffic = await trafficPromise;

            const videoRequests = traffic.filter(
                t => t.mediaType === 'video' && t.type === 'MediaSegment'
            );

            expect(videoRequests.length).to.be.at.least(3, 'Expected at least 3 video data cycle requests');

            const primaryStream = extendedManifest.streams.find(s =>
                s.label === videoRequests[0].representationId &&
                s.data[0] && s.data[0].range === videoRequests[0].range
            );
            expect(
                primaryStream, `videoRequests[0] (repId=${videoRequests[0].representationId}, range=${videoRequests[0].range}) does not match any stream's cycle 0`
            ).to.not.be.undefined;

            // Walk the primary stream's data[] cycle-by-cycle and match each
            // against the corresponding recorded request. For override cycles,
            // check representationId + range + URL all reference the alt rep.
            let overridesSeen = 0;
            const cycleCount = Math.min(primaryStream.data.length, videoRequests.length);
            for (let i = 0; i < cycleCount; i++) {
                const req = videoRequests[i];
                const cycle = primaryStream.data[i];

                if (cycle.quality) {
                    overridesSeen++;

                    expect(req.representationId).to.equal(
                        cycle.quality,
                        `Cycle ${i}: request should target alternate representation ${cycle.quality} (got ${req.representationId})`
                    );
                    expect(req.range).to.equal(
                        cycle.range,
                        `Cycle ${i} (quality=${cycle.quality}): range should match the alternate representation's segment`
                    );

                    const url = req.requestRef ? req.requestRef.url : req.url;
                    expect(url).to.include(
                        cycle.quality,
                        `Cycle ${i}: URL should reference alternate representation ${cycle.quality}`
                    );
                } else {
                    expect(req.representationId).to.equal(
                        primaryStream.label,
                        `Cycle ${i}: home cycle should target primary representation ${primaryStream.label} (got ${req.representationId})`
                    );
                    if (cycle.range) {
                        expect(req.range).to.equal(
                            cycle.range,
                            `Cycle ${i}: range should match the primary representation's segment`
                        );
                    }
                }
            }

            expect(overridesSeen).to.be.at.least(1, 'Expected at least one quality override cycle to be verified');
        })

        it(`Playback completes past quality override segments`, () => {
            checkEventHasBeenTriggered(playerAdapter, MediaPlayerEvents.PLAYBACK_ENDED);
        })

        it(`Expect no critical errors to be thrown`, () => {
            checkNoCriticalErrors(playerAdapter);
        })
    })

    // The same invariant with no scheduling delay. The sandwich appends a sibling
    // representation's init segment, and that append starts the schedule timer; at
    // zero delay the timer reliably fires while the sandwich is still running, so a
    // regression here shows every run rather than only on a slow append. The suite
    // above keeps the default random walk, which is what deployments actually use.
    describe(`${TESTCASE} - ${item.name} - ${mpd} - no scheduling delay`, () => {
        let playerAdapter;
        let extendedManifest;
        let trafficPromise;

        before(async () => {
            const response = await fetch(mpd);
            extendedManifest = await response.json();

            playerAdapter = initializeDashJsAdapter(item, mpd, {
                streaming: {
                    abr: {
                        autoSwitchBitrate: {
                            video: false,
                            audio: false
                        }
                    }
                },
                dodge: {
                    strictMode: false,
                    scheduleWaitBase: 0,
                    scheduleWaitRandom: 0
                }
            });

            trafficPromise = playerAdapter.collectDodgeTraffic(
                Constants.TEST_TIMEOUT_THRESHOLDS.DODGE_TRAFFIC_COLLECTION
            );
        })

        after(() => {
            if (playerAdapter) {
                playerAdapter.destroy();
            }
        })

        it(`Checking playing state`, async () => {
            await checkIsPlaying(playerAdapter, true);
        })

        it(`Init cycles are requested once, not replayed mid-sandwich`, async () => {
            verifyInitCyclesRequestedOnce(await trafficPromise, extendedManifest);
        })

        it(`Expect no critical errors to be thrown`, () => {
            checkNoCriticalErrors(playerAdapter);
        })
    })
})
