import C2paValidationCoordinator from '../../../../src/streaming/c2pa/C2paValidationCoordinator.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import {expect} from 'chai';

const context = {};

function createEngine({initValidation, throwOnInit, segmentOutcome, manifestBoxOutcome}) {
    const calls = {init: 0, vsi: 0, manifestBox: 0};
    const engine = {
        validateC2paInitSegment: async () => {
            calls.init++;
            if (throwOnInit) {
                throw new Error('No C2PA UUID box found in the provided bytes');
            }
            return initValidation;
        },
        validateC2paSegment: async () => {
            calls.vsi++;
            return segmentOutcome !== undefined ? segmentOutcome : null;
        },
        validateC2paManifestBoxSegment: async () => {
            calls.manifestBox++;
            return manifestBoxOutcome !== undefined ? manifestBoxOutcome : null;
        }
    };
    return {engine, calls};
}

function manifestBoxInitValidation() {
    return {
        manifest: {signatureInfo: {issuer: 'CN=Test Issuer'}, assertions: []},
        manifestId: 'urn:c2pa:manifest-0',
        sessionKeys: [],
        isValid: true,
        errorCodes: []
    };
}

function manifestBoxOutcomeFor({isValid, errorCodes, previousManifestId, nextManifestId}) {
    return {
        result: {
            manifest: {signatureInfo: {issuer: 'CN=Test Issuer'}, assertions: []},
            issuer: 'CN=Test Issuer',
            sequenceNumber: 289,
            previousManifestId,
            streamId: 'stream3',
            continuityMethod: 'manifest-id',
            bmffHashHex: 'beef',
            isValid,
            errorCodes
        },
        nextManifestId,
        nextState: {lastStreamId: 'stream3', lastSequenceNumber: 289}
    };
}

function vsiInitValidation(sessionKeys) {
    return {
        manifest: {signatureInfo: {issuer: 'CN=Test Issuer'}, assertions: []},
        manifestId: 'urn:c2pa:manifest-1',
        sessionKeys,
        isValid: true,
        errorCodes: []
    };
}

function vsiSegmentOutcome({isValid, errorCodes, seq = 289}) {
    return {
        result: {
            sequenceNumber: seq,
            manifestId: 'urn:c2pa:manifest-1',
            bmffHashHex: 'abcd',
            kidHex: 'key-1',
            sequenceResult: {isValid: true, reason: 'valid'},
            isValid,
            errorCodes
        },
        nextSequenceState: {lastSequenceNumber: seq, seenSequences: new Set([seq])}
    };
}

function vsiEngineReturningSequences(seqs) {
    const {engine, calls} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
    let index = 0;
    engine.validateC2paSegment = async () => {
        calls.vsi++;
        return vsiSegmentOutcome({isValid: true, errorCodes: [], seq: seqs[index++]});
    };
    return {engine, calls};
}

function createCoordinator({engine, method = 'auto', detector, isCryptoAvailable, loadEngine, getContinuityValidator}) {
    const events = [];
    const eventBus = {
        trigger: (type, payload, filters) => events.push({type, payload, filters})
    };
    const settings = {
        get: () => ({streaming: {c2pa: {method}}})
    };
    const coordinator = C2paValidationCoordinator(context).create({
        eventBus,
        settings,
        detector,
        isCryptoAvailable: isCryptoAvailable || (() => true),
        loadEngine: loadEngine || (() => Promise.resolve(engine)),
        getContinuityValidator
    });
    return {coordinator, events};
}

function eventsOfType(events, type) {
    return events.filter((event) => event.type === type).map((event) => event.payload);
}

function countingDetector(method) {
    const calls = {count: 0};
    const detector = {
        detect: () => {
            calls.count++;
            return {hasC2pa: method !== null, method};
        }
    };
    return {detector, calls};
}

function initInput(trackKey, mediaType) {
    return {kind: 'init', mediaType: mediaType || 'video', trackKey, bytes: new Uint8Array([1, 2, 3]), segmentNumber: NaN};
}

function mediaInput(trackKey, segmentNumber) {
    return {kind: 'media', mediaType: 'video', trackKey, bytes: new Uint8Array([4, 5, 6]), segmentNumber};
}

describe('C2paValidationCoordinator', function () {

    describe('init-segment classification', function () {

        it('should classify a §19.4 init with session keys as VSI', async () => {
            const {engine} = createEngine({
                initValidation: {
                    manifest: {signatureInfo: {issuer: 'CN=Test Issuer'}, assertions: []},
                    manifestId: 'urn:c2pa:manifest-1',
                    sessionKeys: [{kid: 'key-1'}, {kid: 'key-2'}],
                    isValid: true,
                    errorCodes: []
                }
            });
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));

            expect(events.length).to.equal(1);
            expect(events[0].type).to.equal(MediaPlayerEvents.C2PA_INIT_PROCESSED);
            expect(events[0].payload.trackKey).to.equal('stream3');
            expect(events[0].payload.method).to.equal('19.4');
            expect(events[0].payload.manifestId).to.equal('urn:c2pa:manifest-1');
            expect(events[0].payload.issuer).to.equal('CN=Test Issuer');
            expect(events[0].payload.sessionKeyCount).to.equal(2);
            expect(events[0].payload.isValid).to.equal(true);
        });

        it('should classify a §19.3 init without session keys as ManifestBox', async () => {
            const {engine} = createEngine({
                initValidation: {
                    manifest: {signatureInfo: {issuer: 'CN=Test Issuer'}, assertions: []},
                    manifestId: 'urn:c2pa:manifest-2',
                    sessionKeys: [],
                    isValid: true,
                    errorCodes: []
                }
            });
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));

            expect(events.length).to.equal(1);
            expect(events[0].payload.method).to.equal('19.3');
            expect(events[0].payload.sessionKeyCount).to.equal(0);
            expect(events[0].payload.manifestId).to.equal('urn:c2pa:manifest-2');
        });

        it('should map CML error codes to strings', async () => {
            const {engine} = createEngine({
                initValidation: {
                    manifest: {signatureInfo: {issuer: null}, assertions: []},
                    manifestId: 'urn:c2pa:manifest-3',
                    sessionKeys: [],
                    isValid: false,
                    errorCodes: ['livevideo.init.invalid']
                }
            });
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));

            expect(events[0].payload.errorCodes).to.deep.equal(['livevideo.init.invalid']);
            expect(events[0].payload.isValid).to.equal(false);
        });
    });

    describe('non-C2PA init in auto mode', function () {

        it('should emit a no-provenance event and skip the track\'s media segments', async () => {
            const {engine, calls} = createEngine({throwOnInit: true});
            const {coordinator, events} = createCoordinator({engine, method: 'auto'});

            await coordinator.handleSegment(initInput('stream3'));

            expect(events.length).to.equal(1);
            expect(events[0].type).to.equal(MediaPlayerEvents.C2PA_INIT_PROCESSED);
            expect(events[0].payload.method).to.be.null;
            expect(events[0].payload.sessionKeyCount).to.equal(0);
            expect(events[0].payload.isValid).to.equal(false);

            await coordinator.handleSegment(mediaInput('stream3', 289));
            await coordinator.handleSegment(mediaInput('stream3', 290));

            expect(events.length).to.equal(1);
            expect(calls.init).to.equal(1);
            expect(calls.vsi).to.equal(0);
            expect(calls.manifestBox).to.equal(0);
        });
    });

    describe('forcing a method after a track was classified as non-C2PA', function () {

        it('should validate the track\'s media segments once a method is forced', async () => {
            const {engine, calls} = createEngine({
                throwOnInit: true,
                manifestBoxOutcome: manifestBoxOutcomeFor({isValid: true, errorCodes: [], previousManifestId: null, nextManifestId: 'm1'})
            });
            let method = 'auto';
            const events = [];
            const coordinator = C2paValidationCoordinator(context).create({
                eventBus: {trigger: (type, payload) => events.push({type, payload})},
                settings: {get: () => ({streaming: {c2pa: {method}}})},
                isCryptoAvailable: () => true,
                loadEngine: () => Promise.resolve(engine)
            });

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));
            expect(calls.manifestBox).to.equal(0);

            method = '19.3';
            await coordinator.handleSegment(mediaInput('stream3', 290));

            expect(calls.manifestBox).to.equal(1);
            expect(eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED).map((record) => record.status)).to.deep.equal(['valid']);
        });
    });

    describe('segments whose signed sequence number is unknown', function () {

        it('should not report gaps from URL numbers that are timestamps', async () => {
            const {engine} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            engine.validateC2paSegment = async () => {
                const outcome = vsiSegmentOutcome({isValid: true, errorCodes: []});
                delete outcome.result.sequenceNumber;
                return outcome;
            };
            const {coordinator, events} = createCoordinator({engine});

            // $Time$-style URL numbers: 2 s segments at a 1000 timescale.
            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 1000));
            await coordinator.handleSegment(mediaInput('stream3', 3000));
            await coordinator.handleSegment(mediaInput('stream3', 5000));

            const records = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(records.map((record) => record.status)).to.deep.equal(['valid', 'valid', 'valid']);
            expect(records.map((record) => record.segmentNumber)).to.deep.equal([1000, 3000, 5000]);
        });

        it('should still report gaps in the signed sequence number', async () => {
            const {engine} = vsiEngineReturningSequences([10, 12]);
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 1000));
            await coordinator.handleSegment(mediaInput('stream3', 5000));

            const records = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(records.map((record) => [record.segmentNumber, record.status])).to.deep.equal([[10, 'valid'], [11, 'missing'], [12, 'valid']]);
        });
    });

    describe('a media type scanned again after being left out', function () {

        it('should start its active track from a fresh baseline', async () => {
            const {engine} = vsiEngineReturningSequences([10, 11, 18]);
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 1));
            await coordinator.handleSegment(mediaInput('stream3', 2));
            // Segments 12 to 17 were not scanned while video was left out of mediaTypes.
            coordinator.resetSequencesForMediaType('video');
            await coordinator.handleSegment(mediaInput('stream3', 3));

            const records = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(records.map((record) => record.status)).to.deep.equal(['valid', 'valid', 'valid']);
        });

        it('should reset after a segment that was still validating, not before it', async () => {
            const {engine} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            let releaseFirst;
            const firstGate = new Promise((resolve) => {
                releaseFirst = resolve;
            });
            engine.validateC2paSegment = async (bytes) => {
                if (bytes[0] === 1) {
                    await firstGate;
                }
                return vsiSegmentOutcome({isValid: true, errorCodes: [], seq: bytes[0]});
            };
            const {coordinator, events} = createCoordinator({engine});
            const segmentWithSeq = (seq) => Object.assign(mediaInput('stream3', NaN), {bytes: new Uint8Array([seq])});

            await coordinator.handleSegment(initInput('stream3'));
            const inFlight = coordinator.handleSegment(segmentWithSeq(1));
            await new Promise((resolve) => setTimeout(resolve, 0));
            // Segments 2 to 4 were not scanned while video was left out of mediaTypes.
            coordinator.resetSequencesForMediaType('video');
            releaseFirst();
            await inFlight;
            await coordinator.handleSegment(segmentWithSeq(5));

            const records = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(records.map((record) => [record.segmentNumber, record.status])).to.deep.equal([[1, 'valid'], [5, 'valid']]);
        });

        it('should ignore a media type with no active track', () => {
            const {engine} = createEngine({});
            const {coordinator} = createCoordinator({engine});

            expect(() => coordinator.resetSequencesForMediaType('audio')).to.not.throw();
        });
    });

    describe('event timestamps', function () {

        it('should stamp C2PA_ERROR with the injected clock', async () => {
            const {engine} = createEngine({});
            const events = [];
            const coordinator = C2paValidationCoordinator(context).create({
                eventBus: {trigger: (type, payload) => events.push({type, payload})},
                settings: {get: () => ({streaming: {c2pa: {method: '19.4'}}})},
                isCryptoAvailable: () => false,
                loadEngine: () => Promise.resolve(engine),
                now: () => 1234
            });

            await coordinator.handleSegment(mediaInput('stream3', 289));

            const error = eventsOfType(events, MediaPlayerEvents.C2PA_ERROR)[0];
            const record = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED)[0];
            expect(error.timestamp).to.equal(1234);
            expect(record.timestamp).to.equal(1234);
        });
    });

    describe('VSI (§19.4) media-segment validation', function () {

        it('should emit a valid SegmentRecord for a valid VSI segment', async () => {
            const {engine, calls} = createEngine({
                initValidation: vsiInitValidation([{kid: 'key-1'}]),
                segmentOutcome: vsiSegmentOutcome({isValid: true, errorCodes: []})
            });
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(calls.vsi).to.equal(1);
            expect(events.length).to.equal(2);
            const record = events[1];
            expect(record.type).to.equal(MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(record.payload.status).to.equal('valid');
            expect(record.payload.method).to.equal('19.4');
            expect(record.payload.segmentNumber).to.equal(289);
            expect(record.payload.keyId).to.equal('key-1');
            expect(record.payload.hash).to.equal('abcd');
            expect(record.payload.manifestId).to.equal('urn:c2pa:manifest-1');
            expect(record.payload.issuer).to.equal('CN=Test Issuer');
            expect(record.payload.errorCodes).to.deep.equal([]);
            expect(record.payload.timestamp).to.be.a('number');
        });

        it('should emit an invalid SegmentRecord with the CML error code for a tampered segment', async () => {
            const {engine} = createEngine({
                initValidation: vsiInitValidation([{kid: 'key-1'}]),
                segmentOutcome: vsiSegmentOutcome({isValid: false, errorCodes: ['livevideo.segment.invalid']})
            });
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            const record = events[1];
            expect(record.payload.status).to.equal('invalid');
            expect(record.payload.errorCodes).to.deep.equal(['livevideo.segment.invalid']);
        });

        it('should thread the sequence state returned by the engine into the next call', async () => {
            let seenSequenceState = 'unset';
            const {engine} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            engine.validateC2paSegment = async (bytes, sessionKeys, sequenceState) => {
                seenSequenceState = sequenceState;
                return vsiSegmentOutcome({isValid: true, errorCodes: []});
            };
            const {coordinator} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));
            expect(seenSequenceState).to.equal(undefined);

            await coordinator.handleSegment(mediaInput('stream3', 290));
            expect(seenSequenceState).to.deep.equal({lastSequenceNumber: 289, seenSequences: new Set([289])});
        });

        it('should not validate a track\'s first media segment before its own init has finished classifying', async () => {
            let resolveInit;
            const initGate = new Promise((resolve) => { resolveInit = resolve; });
            const {engine} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            engine.validateC2paInitSegment = async () => {
                await initGate;
                return vsiInitValidation([{kid: 'key-1'}]);
            };
            let seenSessionKeys = 'unset';
            engine.validateC2paSegment = async (bytes, sessionKeys) => {
                seenSessionKeys = sessionKeys;
                return vsiSegmentOutcome({isValid: true, errorCodes: []});
            };
            const {coordinator} = createCoordinator({engine});

            // The scanner never awaits a segment's own handler before forwarding the next
            // one (AC — never block the fetch-to-MSE path), so a track's first media
            // segment can genuinely arrive while its init classification is still pending.
            const initHandled = coordinator.handleSegment(initInput('stream3'));
            const mediaHandled = coordinator.handleSegment(mediaInput('stream3', 289));

            resolveInit();
            await Promise.all([initHandled, mediaHandled]);

            expect(seenSessionKeys).to.deep.equal([{kid: 'key-1'}]);
        });
    });

    describe('ManifestBox (§19.3) media-segment validation', function () {

        it('should emit a valid SegmentRecord for a valid ManifestBox segment', async () => {
            const {engine, calls} = createEngine({
                initValidation: manifestBoxInitValidation(),
                manifestBoxOutcome: manifestBoxOutcomeFor({
                    isValid: true,
                    errorCodes: [],
                    previousManifestId: 'urn:c2pa:manifest-0',
                    nextManifestId: 'urn:c2pa:manifest-1'
                })
            });
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(calls.manifestBox).to.equal(1);
            const record = events[1];
            expect(record.type).to.equal(MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(record.payload.status).to.equal('valid');
            expect(record.payload.method).to.equal('19.3');
            expect(record.payload.manifestId).to.equal('urn:c2pa:manifest-1');
            expect(record.payload.previousManifestId).to.equal('urn:c2pa:manifest-0');
            expect(record.payload.issuer).to.equal('CN=Test Issuer');
            expect(record.payload.hash).to.equal('beef');
            expect(record.payload.keyId).to.be.null;
        });

        it('should report a distinct continuityInvalid status for a broken manifest-id chain', async () => {
            const {engine} = createEngine({
                initValidation: manifestBoxInitValidation(),
                manifestBoxOutcome: manifestBoxOutcomeFor({
                    isValid: false,
                    errorCodes: ['livevideo.continuityMethod.invalid'],
                    previousManifestId: 'urn:c2pa:unexpected',
                    nextManifestId: 'urn:c2pa:manifest-1'
                })
            });
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            // The content hash itself matched — a broken/unsupported continuity method
            // doesn't mean the segment's bytes were tampered with, so it gets its own
            // status instead of the generic 'invalid'.
            expect(events[1].payload.status).to.equal('continuityInvalid');
            expect(events[1].payload.errorCodes).to.deep.equal(['livevideo.continuityMethod.invalid']);
        });

        it('should report a distinct continuityUnsupported status for an unsupported custom continuity method', async () => {
            const {engine} = createEngine({
                initValidation: manifestBoxInitValidation(),
                manifestBoxOutcome: manifestBoxOutcomeFor({
                    isValid: false,
                    errorCodes: ['livevideo.continuityMethod.invalid', 'livevideo.continuityMethod.unsupported'],
                    previousManifestId: null,
                    nextManifestId: 'urn:c2pa:manifest-1'
                })
            });
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(events[1].payload.status).to.equal('continuityUnsupported');
            expect(events[1].payload.errorCodes).to.deep.equal(['livevideo.continuityMethod.invalid', 'livevideo.continuityMethod.unsupported']);
        });

        it('should keep the generic invalid status when a content-hash failure is also present', async () => {
            const {engine} = createEngine({
                initValidation: manifestBoxInitValidation(),
                manifestBoxOutcome: manifestBoxOutcomeFor({
                    isValid: false,
                    errorCodes: ['livevideo.continuityMethod.invalid', 'livevideo.segment.invalid'],
                    previousManifestId: 'urn:c2pa:unexpected',
                    nextManifestId: 'urn:c2pa:manifest-1'
                })
            });
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            // A genuine content-hash failure is present too, so this is not purely a
            // continuity problem — it stays 'invalid', not 'continuityInvalid'.
            expect(events[1].payload.status).to.equal('invalid');
        });

        it('should thread lastManifestId across the chain starting from an unknown baseline', async () => {
            const seenLastManifestIds = [];
            const {engine} = createEngine({initValidation: manifestBoxInitValidation()});
            engine.validateC2paManifestBoxSegment = async (bytes, lastManifestId) => {
                seenLastManifestIds.push(lastManifestId);
                return manifestBoxOutcomeFor({
                    isValid: true,
                    errorCodes: [],
                    previousManifestId: lastManifestId,
                    nextManifestId: 'urn:c2pa:manifest-' + seenLastManifestIds.length
                });
            };
            const {coordinator} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));
            await coordinator.handleSegment(mediaInput('stream3', 290));

            // The init segment's own manifest is not part of the media-segment chain, so the
            // first media segment a track sees has no baseline to check against (null); the
            // chain only self-anchors from that segment's own manifest id onward.
            expect(seenLastManifestIds).to.deep.equal([null, 'urn:c2pa:manifest-1']);
        });

        it('should pass the registered continuity validator to the engine', async () => {
            const continuityValidator = {method: 'com.example.chain', validate: () => true};
            const seenOptions = [];
            const {engine} = createEngine({initValidation: manifestBoxInitValidation()});
            engine.validateC2paManifestBoxSegment = async (bytes, lastManifestId, state, options) => {
                seenOptions.push(options);
                return manifestBoxOutcomeFor({isValid: true, errorCodes: [], nextManifestId: 'urn:c2pa:manifest-1'});
            };
            const {coordinator} = createCoordinator({engine, getContinuityValidator: () => continuityValidator});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(seenOptions).to.have.lengthOf(1);
            expect(seenOptions[0].continuityValidator).to.equal(continuityValidator);
        });

        it('should pass no options to the engine when no continuity validator is registered', async () => {
            const seenOptions = [];
            const {engine} = createEngine({initValidation: manifestBoxInitValidation()});
            engine.validateC2paManifestBoxSegment = async (bytes, lastManifestId, state, options) => {
                seenOptions.push(options);
                return manifestBoxOutcomeFor({isValid: true, errorCodes: [], nextManifestId: 'urn:c2pa:manifest-1'});
            };
            const {coordinator} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(seenOptions).to.deep.equal([undefined]);
        });
    });

    describe('lean per-track sequence checks', function () {

        function segmentStatuses(events) {
            return events
                .filter((event) => event.type === MediaPlayerEvents.C2PA_SEGMENT_VALIDATED)
                .map((event) => [event.payload.segmentNumber, event.payload.status]);
        }

        it('should mark a duplicate signed sequence number as replayed', async () => {
            const {engine} = vsiEngineReturningSequences([10, 10]);
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 1000));
            await coordinator.handleSegment(mediaInput('stream3', 2000));

            expect(segmentStatuses(events)).to.deep.equal([[10, 'valid'], [10, 'replayed']]);
        });

        it('should mark a lower signed sequence number as reordered', async () => {
            const {engine} = vsiEngineReturningSequences([10, 9]);
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 1000));
            await coordinator.handleSegment(mediaInput('stream3', 2000));

            expect(segmentStatuses(events)).to.deep.equal([[10, 'valid'], [9, 'reordered']]);
        });

        it('should emit missing records for a gap and then validate the current segment', async () => {
            const {engine} = vsiEngineReturningSequences([10, 13]);
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 1000));
            await coordinator.handleSegment(mediaInput('stream3', 2000));

            expect(segmentStatuses(events)).to.deep.equal([
                [10, 'valid'],
                [11, 'missing'],
                [12, 'missing'],
                [13, 'valid']
            ]);
        });

        it('should keep sequence state independent per track', async () => {
            const {engine} = vsiEngineReturningSequences([10, 10]);
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(initInput('stream4'));
            await coordinator.handleSegment(mediaInput('stream3', 1000));
            await coordinator.handleSegment(mediaInput('stream4', 1000));

            expect(segmentStatuses(events)).to.deep.equal([[10, 'valid'], [10, 'valid']]);
        });

        it('should not enumerate a gap from an invalid segment claiming a forged sequence number', async () => {
            const {engine} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            const outcomes = [
                vsiSegmentOutcome({isValid: true, errorCodes: [], seq: 10}),
                vsiSegmentOutcome({isValid: false, errorCodes: ['livevideo.segment.invalid'], seq: 1000000000})
            ];
            let index = 0;
            engine.validateC2paSegment = async () => outcomes[index++];
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 1000));
            await coordinator.handleSegment(mediaInput('stream3', 2000));

            expect(segmentStatuses(events)).to.deep.equal([
                [10, 'valid'],
                [1000000000, 'invalid']
            ]);
        });

        it('should emit a single bounded record instead of enumerating a gap larger than the limit', async () => {
            const {engine} = vsiEngineReturningSequences([10, 500]);
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 1000));
            await coordinator.handleSegment(mediaInput('stream3', 2000));

            const validated = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            const rows = validated.map((record) => [record.segmentNumber, record.status, record.missingCount]);
            expect(rows).to.deep.equal([
                [10, 'valid', null],
                [NaN, 'missing', 489],
                [500, 'valid', null]
            ]);
        });

        it('should not report a gap when a track resumes after an ABR switch to a sibling representation', async () => {
            const {engine} = vsiEngineReturningSequences([10, 999, 50]);
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 1000));
            await coordinator.handleSegment(initInput('stream4'));
            await coordinator.handleSegment(mediaInput('stream4', 1000));
            await coordinator.handleSegment(mediaInput('stream3', 2000));

            // stream3 resumes at 50 (far past its last-seen 10) after the ABR switch to
            // stream4 and back; it must read as a fresh baseline, not a 39-segment gap.
            expect(segmentStatuses(events)).to.deep.equal([
                [10, 'valid'],
                [999, 'valid'],
                [50, 'valid']
            ]);
        });
    });

    describe('lifecycle', function () {

        function createValidVsiCoordinator() {
            const {engine} = createEngine({
                initValidation: vsiInitValidation([{kid: 'key-1'}]),
                segmentOutcome: vsiSegmentOutcome({isValid: true, errorCodes: []})
            });
            return createCoordinator({engine});
        }

        it('should not leak sequence state across sources after reset', async () => {
            const {coordinator, events} = createValidVsiCoordinator();

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            coordinator.reset();

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            const statuses = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED)
                .map((record) => record.status);
            expect(statuses).to.deep.equal(['valid', 'valid']);
        });

        it('should reset one track\'s sequence while keeping its classification', async () => {
            const {coordinator, events} = createValidVsiCoordinator();

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            coordinator.resetSequenceForTrack('stream3');

            await coordinator.handleSegment(mediaInput('stream3', 289));

            const statuses = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED)
                .map((record) => record.status);
            expect(statuses).to.deep.equal(['valid', 'valid']);
        });

        it('should reset every currently active track on a seek without losing classification', async () => {
            const {coordinator, events} = createValidVsiCoordinator();
            const audioMediaInput = (trackKey, segmentNumber) =>
                Object.assign({}, mediaInput(trackKey, segmentNumber), {mediaType: 'audio'});

            await coordinator.handleSegment(initInput('stream3', 'video'));
            await coordinator.handleSegment(initInput('stream-audio', 'audio'));
            await coordinator.handleSegment(mediaInput('stream3', 289));
            await coordinator.handleSegment(audioMediaInput('stream-audio', 500));

            coordinator.resetActiveSequences();

            // Re-observing the same sequence numbers reads as fresh baselines (valid), not
            // as replays, because the seek reset both active tracks' sequence state.
            await coordinator.handleSegment(mediaInput('stream3', 289));
            await coordinator.handleSegment(audioMediaInput('stream-audio', 500));

            const statuses = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED)
                .map((record) => record.status);
            expect(statuses).to.deep.equal(['valid', 'valid', 'valid', 'valid']);
        });
    });

    describe('error handling and unverified degradation', function () {

        it('should emit a single c2pa.engineUnavailable error when the engine fails to load, not once per track', async () => {
            const {coordinator, events} = createCoordinator({
                loadEngine: () => Promise.reject(new Error('network error'))
            });

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(initInput('stream4'));

            const errors = eventsOfType(events, MediaPlayerEvents.C2PA_ERROR);
            expect(errors.length).to.equal(1);
            expect(errors[0].errorCodes).to.deep.equal(['c2pa.engineUnavailable']);

            const initEvents = eventsOfType(events, MediaPlayerEvents.C2PA_INIT_PROCESSED);
            expect(initEvents.map((e) => e.method)).to.deep.equal([null, null]);
        });

        it('should emit unverified without calling the engine when Web Crypto is unavailable', async () => {
            const {engine, calls} = createEngine({
                segmentOutcome: vsiSegmentOutcome({isValid: true, errorCodes: []})
            });
            const {detector} = countingDetector('19.4');
            const {coordinator, events} = createCoordinator({
                engine,
                detector,
                isCryptoAvailable: () => false
            });

            await coordinator.handleSegment(mediaInput('stream3', 289));

            const records = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(records.length).to.equal(1);
            expect(records[0].status).to.equal('unverified');
            expect(records[0].errorCodes).to.deep.equal(['c2pa.cryptoUnavailable']);
            expect(calls.vsi).to.equal(0);

            const errors = eventsOfType(events, MediaPlayerEvents.C2PA_ERROR);
            expect(errors.length).to.equal(1);
            expect(errors[0].errorCodes).to.deep.equal(['c2pa.cryptoUnavailable']);
        });

        it('should report crypto unavailability on the init event without calling the engine', async () => {
            const {engine, calls} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            const {coordinator, events} = createCoordinator({engine, isCryptoAvailable: () => false});

            await coordinator.handleSegment(initInput('stream3'));

            expect(calls.init).to.equal(0);
            const initEvents = eventsOfType(events, MediaPlayerEvents.C2PA_INIT_PROCESSED);
            expect(initEvents[0].method).to.be.null;
            expect(initEvents[0].errorCodes).to.deep.equal(['c2pa.cryptoUnavailable']);
        });

        it('should surface an engine throw as unverified and a C2PA_ERROR, never throwing', async () => {
            const {engine} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            engine.validateC2paSegment = async () => {
                throw new Error('engine exploded');
            };
            const {coordinator, events} = createCoordinator({engine, isCryptoAvailable: () => true});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            const records = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(records[0].status).to.equal('unverified');
            expect(records[0].errorCodes).to.deep.equal(['c2pa.validationError']);
            const errors = eventsOfType(events, MediaPlayerEvents.C2PA_ERROR);
            expect(errors[0].message).to.equal('engine exploded');
        });
    });

    describe('forced-method routing', function () {

        it('should emit a mismatch diagnostic when forcing §19.4 on a §19.3 segment', async () => {
            const {engine, calls} = createEngine({
                initValidation: manifestBoxInitValidation(),
                segmentOutcome: null
            });
            const {detector, calls: detectorCalls} = countingDetector('19.3');
            const {coordinator, events} = createCoordinator({engine, method: '19.4', detector});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(detectorCalls.count).to.equal(0);
            expect(calls.vsi).to.equal(1);
            expect(events[1].payload.status).to.equal('invalid');
            expect(events[1].payload.method).to.equal('19.4');
            expect(events[1].payload.errorCodes).to.deep.equal(['c2pa.forcedMethodMismatch']);
        });

        it('should emit a mismatch diagnostic when forcing §19.3 on a §19.4 segment', async () => {
            const {engine} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            engine.validateC2paManifestBoxSegment = async () => {
                throw new Error('No C2PA UUID box found in the provided bytes');
            };
            const {detector, calls: detectorCalls} = countingDetector('19.4');
            const {coordinator, events} = createCoordinator({engine, method: '19.3', detector});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(detectorCalls.count).to.equal(0);
            expect(events[1].payload.status).to.equal('invalid');
            expect(events[1].payload.method).to.equal('19.3');
            expect(events[1].payload.errorCodes).to.deep.equal(['c2pa.forcedMethodMismatch']);
        });

        it('should report a forced §19.4 segment without prior init state as unverified', async () => {
            const {engine, calls} = createEngine({
                segmentOutcome: vsiSegmentOutcome({isValid: true, errorCodes: []})
            });
            const {coordinator, events} = createCoordinator({engine, method: '19.4'});

            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(calls.vsi).to.equal(0);
            const records = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(records.length).to.equal(1);
            expect(records[0].status).to.equal('unverified');
            expect(records[0].method).to.equal('19.4');
            expect(records[0].errorCodes).to.deep.equal(['c2pa.initSegmentMissing']);
        });

        it('should use the detector to classify a media segment when its track has no init classification', async () => {
            const {detector, calls: detectorCalls} = countingDetector('19.4');
            const {engine} = createEngine({segmentOutcome: vsiSegmentOutcome({isValid: true, errorCodes: []})});
            const {coordinator, events} = createCoordinator({engine, method: 'auto', detector});

            // No init segment was ever seen for this track (e.g. C2PA was enabled mid-stream).
            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(detectorCalls.count).to.equal(1);
            expect(events[0].payload.status).to.equal('unverified');
            expect(events[0].payload.method).to.equal('19.4');
        });

        it('should trust the track\'s init classification over the detector for its media segments', async () => {
            const {engine} = createEngine({
                initValidation: vsiInitValidation([{kid: 'key-1'}]),
                segmentOutcome: vsiSegmentOutcome({isValid: true, errorCodes: []})
            });
            // Deliberately returns a different method: if the detector were still consulted
            // despite a known init classification, this segment would validate as §19.3 instead.
            const {detector, calls: detectorCalls} = countingDetector('19.3');
            const {coordinator, events} = createCoordinator({engine, method: 'auto', detector});

            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(detectorCalls.count).to.equal(0);
            expect(events[1].payload.status).to.equal('valid');
            expect(events[1].payload.method).to.equal('19.4');
        });
    });

    describe('§19.4 segments whose init segment was never seen', function () {

        it('should report each segment as unverified without calling the engine', async () => {
            const {engine, calls} = createEngine({segmentOutcome: vsiSegmentOutcome({isValid: false, errorCodes: ['livevideo.segment.invalid']})});
            const {detector} = countingDetector('19.4');
            const {coordinator, events} = createCoordinator({engine, detector});

            await coordinator.handleSegment(mediaInput('stream3', 289));
            await coordinator.handleSegment(mediaInput('stream3', 290));

            expect(calls.vsi).to.equal(0);
            const records = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(records.map((record) => record.status)).to.deep.equal(['unverified', 'unverified']);
            records.forEach((record) => expect(record.errorCodes).to.deep.equal(['c2pa.initSegmentMissing']));
        });

        it('should emit C2PA_ERROR once per track, not once per segment', async () => {
            const {engine} = createEngine({});
            const {detector} = countingDetector('19.4');
            const {coordinator, events} = createCoordinator({engine, detector});
            const audio = (segmentNumber) => Object.assign(mediaInput('audio-track', segmentNumber), {mediaType: 'audio'});

            await coordinator.handleSegment(mediaInput('video-track', 1));
            await coordinator.handleSegment(mediaInput('video-track', 2));
            await coordinator.handleSegment(audio(1));
            await coordinator.handleSegment(audio(2));

            const errors = eventsOfType(events, MediaPlayerEvents.C2PA_ERROR);
            expect(errors.map((error) => error.trackKey)).to.deep.equal(['video-track', 'audio-track']);
            errors.forEach((error) => expect(error.errorCodes).to.deep.equal(['c2pa.initSegmentMissing']));
        });

        it('should validate normally once the track\'s init segment arrives', async () => {
            const {engine, calls} = createEngine({
                initValidation: vsiInitValidation([{kid: 'key-1'}]),
                segmentOutcome: vsiSegmentOutcome({isValid: true, errorCodes: []})
            });
            const {detector} = countingDetector('19.4');
            const {coordinator, events} = createCoordinator({engine, detector});

            await coordinator.handleSegment(mediaInput('stream3', 289));
            await coordinator.handleSegment(initInput('stream3'));
            await coordinator.handleSegment(mediaInput('stream3', 290));

            expect(calls.vsi).to.equal(1);
            const records = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(records.map((record) => record.status)).to.deep.equal(['unverified', 'valid']);
        });

        it('should report the missing init again for a new source after reset', async () => {
            const {engine} = createEngine({});
            const {detector} = countingDetector('19.4');
            const {coordinator, events} = createCoordinator({engine, detector});

            await coordinator.handleSegment(mediaInput('stream3', 289));
            coordinator.reset();
            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(eventsOfType(events, MediaPlayerEvents.C2PA_ERROR)).to.have.length(2);
        });

        it('should still validate §19.3 segments without an init, since they carry their own manifest', async () => {
            const {engine, calls} = createEngine({
                manifestBoxOutcome: manifestBoxOutcomeFor({isValid: true, errorCodes: [], previousManifestId: null, nextManifestId: 'm1'})
            });
            const {detector} = countingDetector('19.3');
            const {coordinator, events} = createCoordinator({engine, detector});

            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(calls.manifestBox).to.equal(1);
            expect(eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED)[0].status).to.equal('valid');
        });
    });

    describe('segments that overlap in time', function () {

        function deferred() {
            let resolve;
            const promise = new Promise((r) => {
                resolve = r;
            });
            return {promise, resolve};
        }

        function flush() {
            return new Promise((resolve) => setTimeout(resolve, 0));
        }

        function mediaWithByte(trackKey, value) {
            return Object.assign(mediaInput(trackKey, NaN), {bytes: new Uint8Array([value])});
        }

        it('should validate a ManifestBox segment against the manifest id left by the one before it', async () => {
            const {engine} = createEngine({initValidation: manifestBoxInitValidation()});
            const firstDone = deferred();
            const lastManifestIds = [];
            engine.validateC2paManifestBoxSegment = async (bytes, lastManifestId) => {
                lastManifestIds.push(lastManifestId);
                if (bytes[0] === 1) {
                    await firstDone.promise;
                }
                return manifestBoxOutcomeFor({isValid: true, errorCodes: [], previousManifestId: lastManifestId, nextManifestId: 'm' + bytes[0]});
            };
            const {coordinator} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            const first = coordinator.handleSegment(mediaWithByte('stream3', 1));
            const second = coordinator.handleSegment(mediaWithByte('stream3', 2));
            await flush();
            firstDone.resolve();
            await Promise.all([first, second]);

            expect(lastManifestIds).to.deep.equal([null, 'm1']);
        });

        it('should not report an earlier segment as reordered when a later one validates faster', async () => {
            const {engine} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            const firstDone = deferred();
            engine.validateC2paSegment = async (bytes) => {
                if (bytes[0] === 1) {
                    await firstDone.promise;
                }
                return vsiSegmentOutcome({isValid: true, errorCodes: [], seq: bytes[0]});
            };
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            const first = coordinator.handleSegment(mediaWithByte('stream3', 1));
            const second = coordinator.handleSegment(mediaWithByte('stream3', 2));
            await flush();
            firstDone.resolve();
            await Promise.all([first, second]);

            const records = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(records.map((record) => [record.segmentNumber, record.status])).to.deep.equal([[1, 'valid'], [2, 'valid']]);
        });

        it('should keep validating other tracks while one track is busy', async () => {
            const {engine} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            const videoDone = deferred();
            engine.validateC2paSegment = async (bytes) => {
                if (bytes[0] === 1) {
                    await videoDone.promise;
                }
                return vsiSegmentOutcome({isValid: true, errorCodes: [], seq: bytes[0]});
            };
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('video-track', 'video'));
            await coordinator.handleSegment(initInput('audio-track', 'audio'));
            const video = coordinator.handleSegment(mediaWithByte('video-track', 1));
            await coordinator.handleSegment(Object.assign(mediaWithByte('audio-track', 7), {mediaType: 'audio'}));

            const beforeVideo = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(beforeVideo.map((record) => record.mediaType)).to.deep.equal(['audio']);

            videoDone.resolve();
            await video;
        });

        it('should drop an init segment that was still validating when reset was called', async () => {
            const {engine} = createEngine({
                initValidation: vsiInitValidation([{kid: 'key-1'}]),
                segmentOutcome: vsiSegmentOutcome({isValid: true, errorCodes: []})
            });
            const initDone = deferred();
            const validateInit = engine.validateC2paInitSegment;
            engine.validateC2paInitSegment = async (bytes) => {
                await initDone.promise;
                return validateInit(bytes);
            };
            const {coordinator, events} = createCoordinator({engine});

            const staleInit = coordinator.handleSegment(initInput('stream3'));
            await flush();
            coordinator.reset();
            initDone.resolve();
            await staleInit;

            // The new source has not sent its init yet, so this media segment has no state.
            await coordinator.handleSegment(mediaInput('stream3', 289));

            expect(eventsOfType(events, MediaPlayerEvents.C2PA_INIT_PROCESSED)).to.have.length(0);
            expect(eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED)).to.have.length(0);
        });

        it('should drop a media segment that was still validating when reset was called', async () => {
            const {engine} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            const segmentDone = deferred();
            engine.validateC2paSegment = async () => {
                await segmentDone.promise;
                return vsiSegmentOutcome({isValid: true, errorCodes: [], seq: 289});
            };
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('stream3'));
            const staleMedia = coordinator.handleSegment(mediaInput('stream3', 289));
            await flush();
            coordinator.reset();
            segmentDone.resolve();
            await staleMedia;

            expect(eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED)).to.have.length(0);
        });

        it('should reset an abandoned track only after its in-flight segment finishes', async () => {
            const {engine} = createEngine({initValidation: vsiInitValidation([{kid: 'key-1'}])});
            const firstDone = deferred();
            engine.validateC2paSegment = async (bytes) => {
                if (bytes[0] === 10) {
                    await firstDone.promise;
                }
                return vsiSegmentOutcome({isValid: true, errorCodes: [], seq: bytes[0]});
            };
            const {coordinator, events} = createCoordinator({engine});

            await coordinator.handleSegment(initInput('low'));
            await coordinator.handleSegment(initInput('high'));
            // "high" was active last; switching to "low" resets "high", then back again.
            const low = coordinator.handleSegment(mediaWithByte('low', 10));
            const high = coordinator.handleSegment(mediaWithByte('high', 11));
            await flush();
            firstDone.resolve();
            await Promise.all([low, high]);
            // Resuming "low" after the switch away is a fresh baseline, not a gap.
            await coordinator.handleSegment(mediaWithByte('low', 20));

            const records = eventsOfType(events, MediaPlayerEvents.C2PA_SEGMENT_VALIDATED);
            expect(records.map((record) => record.status)).to.deep.equal(['valid', 'valid', 'valid']);
        });
    });
});
