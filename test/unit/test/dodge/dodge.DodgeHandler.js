import { DodgeHandler } from '../../../../src/dodge/index.js';
import DashParser from '../../../../src/dash/parser/DashParser.js';
import DebugMock from '../../mocks/DebugMock.js';
import DefenseRegistry from '../../../../src/dodge/DefenseRegistry.js';
import DodgeErrors from '../../../../src/dodge/errors/DodgeErrors.js';
import DodgeEvents from '../../../../src/dodge/events/DodgeEvents.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import Settings from '../../../../src/core/Settings.js';
import { getDodgeSettings } from '../../../../src/dodge/utils/PlayerServices.js';
import Debug from '../../../../src/core/Debug.js';
import DodgeScheduleControllerOverride from '../../../../src/dodge/overrides/DodgeScheduleControllerOverride.js';
import { createDodgeContext, releaseDodgeContexts } from '../../helpers/DodgeContexts.js';
import { mediaPlayerMock, streamControllerMock } from '../../helpers/DodgePlayerMocks.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';

import sinon from 'sinon';
import { expect } from 'chai';

Events.extend(DodgeEvents);
Events.extend(MediaPlayerEvents);

function makeValidManifest() {
    return {
        start: {
            mpd: '<MPD/>',
            base_uri: 'https://example.com/'
        },
        streams: [{
            label: 'video_1000k',
            init: [{ range: '0-855' }],
            data: [
                { index: 0, range: '0-43999' },
                { index: 0, range: '44000-', buffer: true }
            ]
        }]
    };
}

// ****************************************************************************
// TESTS
// ****************************************************************************

describe('DodgeHandler', function () {
    let context, dodgeHandler;

    beforeEach(function () {
        context = createDodgeContext();

        const eventBus = EventBus(context).getInstance();
        const settings = Settings(context).getInstance();

        dodgeHandler = DodgeHandler(context).create({
            eventBus,
            events: Events,
            settings,
            streamController: streamControllerMock(),
            mediaPlayer: mediaPlayerMock(context)
        });
    });

    afterEach(function () {
        dodgeHandler.reset();
        releaseDodgeContexts();
    });
    
    describe('shouldPadRequest', function () {
        const manifestRequest = { type: HTTPRequest.MPD_TYPE };
        const mediaRequest = { type: HTTPRequest.MEDIA_SEGMENT_TYPE };

        function setStrictMode(strictMode) {
            Settings(context).getInstance().update({ dodge: { strictMode } });
        }

        it('a plain source: neither the manifest nor a segment is padded', function () {
            expect(dodgeHandler.shouldPadRequest(manifestRequest)).to.be.false;
            expect(dodgeHandler.shouldPadRequest(mediaRequest)).to.be.false;
            expect(dodgeHandler.shouldPadRequest({ type: HTTPRequest.INIT_SEGMENT_TYPE })).to.be.false;
        });

        it('while an extended manifest is in force: every request is padded', function () {
            dodgeHandler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()));

            expect(dodgeHandler.shouldPadRequest(manifestRequest)).to.be.true;
            expect(dodgeHandler.shouldPadRequest(mediaRequest)).to.be.true;
            expect(dodgeHandler.shouldPadRequest({ type: HTTPRequest.INDEX_SEGMENT_TYPE })).to.be.true;
            expect(dodgeHandler.shouldPadRequest(undefined)).to.be.true;
        });

        it('once the source is torn down: nothing is padded', function () {
            dodgeHandler.registerEvents();
            dodgeHandler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()));

            EventBus(context).getInstance().trigger(Events.STREAM_TEARDOWN_COMPLETE);

            expect(dodgeHandler.shouldPadRequest(mediaRequest)).to.be.false;
        });

        it('strictMode manifest or max: the manifest request is padded before it arrives, a segment is not', function () {
            // These modes play nothing but extended manifests, so the request that fetches one is the source's.
            ['manifest', 'max'].forEach((strictMode) => {
                setStrictMode(strictMode);
                expect(dodgeHandler.shouldPadRequest(manifestRequest)).to.be.true;
                expect(dodgeHandler.shouldPadRequest(mediaRequest)).to.be.false;
            });
        });

        it('strictMode representation or off: the manifest request is not padded', function () {
            ['representation', false].forEach((strictMode) => {
                setStrictMode(strictMode);
                expect(dodgeHandler.shouldPadRequest(manifestRequest)).to.be.false;
            });
        });
    });

    // tryProcessExtendedManifest

    describe('tryProcessExtendedManifest', function () {

        it('input that is not valid JSON returns null', function () {
            expect(dodgeHandler.tryProcessExtendedManifest('<MPD/>')).to.be.null; // jshint ignore:line
        });

        it('valid JSON with invalid extended manifest returns null', function () {
            // Missing streams array
            const bad = JSON.stringify({ start: { mpd: '<MPD/>', base_uri: 'https://example.com/' } });
            expect(dodgeHandler.tryProcessExtendedManifest(bad)).to.be.null; // jshint ignore:line
        });

        describe('a new source replaces the defense set', function () {
            function registryFor() {
                return DefenseRegistry(context).getInstance();
            }

            function manifestWithStream(label, range) {
                return JSON.stringify({
                    start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                    streams: [{ label: label, init: [{ range: '0-99' }], data: [{ index: 0, range: range, buffer: true }] }]
                });
            }

            it('a label from the previous source no longer resolves', function () {
                dodgeHandler.tryProcessExtendedManifest(manifestWithStream('video_A', '0-499'));
                dodgeHandler.tryProcessExtendedManifest(manifestWithStream('video_B', '0-499'));

                expect(registryFor().getDefendedStreamInfo('video_A')).to.be.null; // jshint ignore:line
            });

            it('a colliding label resolves to the new source, not the old one', function () {
                dodgeHandler.tryProcessExtendedManifest(manifestWithStream('video_1000k', '0-499'));
                dodgeHandler.tryProcessExtendedManifest(manifestWithStream('video_1000k', '5000-5999'));

                expect(registryFor().getDefendedStreamInfo('video_1000k').data[0].range).to.equal('5000-5999');
            });

            it('the new source\'s own streams still resolve', function () {
                dodgeHandler.tryProcessExtendedManifest(manifestWithStream('video_A', '0-499'));
                dodgeHandler.tryProcessExtendedManifest(manifestWithStream('video_B', '0-499'));

                expect(registryFor().getDefendedStreamInfo('video_B')).to.exist; // jshint ignore:line
            });

            it('an invalid extended manifest does not leave the previous defense in place', function () {
                dodgeHandler.tryProcessExtendedManifest(manifestWithStream('video_A', '0-499'));
                // Valid JSON, no streams array: rejected by the registry.
                dodgeHandler.tryProcessExtendedManifest(JSON.stringify({ start: { mpd: '<MPD/>', base_uri: 'https://example.com/' } }));

                expect(registryFor().getDefendedStreamInfo('video_A')).to.be.null; // jshint ignore:line
            });
            
            it('a payload that is not an extended manifest leaves the defense intact', function () {
                dodgeHandler.tryProcessExtendedManifest(manifestWithStream('video_A', '0-499'));
                dodgeHandler.tryProcessExtendedManifest('<MPD/>');

                expect(registryFor().getDefendedStreamInfo('video_A')).to.exist; // jshint ignore:line
            });

            // Tearing the source down is the one point where "not an extended
            // manifest" means a different source rather than a refresh of this
            // one. Without it the registry outlives the source it describes, and
            // the next source is either blocked outright (strictMode blocks every
            // representation it cannot find an entry for, while hasContent stays
            // true) or, on a label collision, silently shaped by the old
            // defense's byte ranges.
            it('tearing down the source drops the defense set', function () {
                dodgeHandler.registerEvents();
                dodgeHandler.tryProcessExtendedManifest(manifestWithStream('video_A', '0-499'));

                EventBus(context).getInstance().trigger(Events.STREAM_TEARDOWN_COMPLETE);

                expect(registryFor().hasContent()).to.be.false; // jshint ignore:line
                expect(registryFor().getDefendedStreamInfo('video_A')).to.be.null; // jshint ignore:line
            });

            it('tearing down the source drops what the partial segment queues hold', function () {
                dodgeHandler.registerEvents();
                dodgeHandler.tryProcessExtendedManifest(manifestWithStream('video_A', '0-499'));

                // A partial cycle: accumulated, awaiting the full cycle that
                // would assemble it. That is what a torn-down source leaves.
                const bus = EventBus(context).getInstance();
                bus.trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                    sender: { context: 'test' },
                    response: new ArrayBuffer(8),
                    error: null,
                    request: {
                        full: false, padding: false, buffer: false, trail: false,
                        index: 0, mediaType: 'video', type: 'MediaSegment',
                        originalRange: null, range: null,
                        isInitializationRequest: () => false,
                        representation: { id: 'rep0', mediaInfo: { streamInfo: { id: 'stream-1' } } }
                    }
                }, { streamId: 'stream-1' });
                expect(dodgeHandler.getStreamStats('stream-1').partialSegments).to.equal(1);

                bus.trigger(Events.STREAM_TEARDOWN_COMPLETE);

                expect(dodgeHandler.getStreamStats('stream-1').partialSegments).to.equal(0);
            });

            // A refresh re-enters the same code path with a payload that is not
            // an extended manifest, and must not be mistaken for a new source.
            // Only a teardown drops the defense.
            it('a refresh-shaped reload without a teardown keeps the defense', function () {
                dodgeHandler.registerEvents();
                dodgeHandler.tryProcessExtendedManifest(manifestWithStream('video_A', '0-499'));

                dodgeHandler.tryProcessExtendedManifest('<MPD/>');
                dodgeHandler.tryProcessExtendedManifest('<MPD/>');

                expect(registryFor().getDefendedStreamInfo('video_A')).to.exist; // jshint ignore:line
            });
        });

        it('valid extended manifest JSON returns { mpd, baseUri } matching embedded values', function () {
            const manifest = makeValidManifest();
            const result = dodgeHandler.tryProcessExtendedManifest(JSON.stringify(manifest));

            expect(result).to.exist; // jshint ignore:line
            expect(result.mpd).to.equal('<MPD/>');
            expect(result.baseUri).to.equal('https://example.com/');
        });

        it('two successive valid manifests: each returns its own mpd and baseUri independently', function () {
            const m1 = {
                start: { mpd: '<MPD1/>', base_uri: 'https://server1.example.com/' },
                streams: [{
                    label: 'video_1000k',
                    init: [{ range: '0-855' }],
                    data: [{ index: 0, buffer: true }]
                }]
            };
            const m2 = {
                start: { mpd: '<MPD2/>', base_uri: 'https://server2.example.com/' },
                streams: [{
                    label: 'video_2000k',
                    init: [{ range: '0-855' }],
                    data: [{ index: 0, buffer: true }]
                }]
            };

            const r1 = dodgeHandler.tryProcessExtendedManifest(JSON.stringify(m1));
            const r2 = dodgeHandler.tryProcessExtendedManifest(JSON.stringify(m2));

            expect(r1.mpd).to.equal('<MPD1/>');
            expect(r1.baseUri).to.equal('https://server1.example.com/');
            expect(r2.mpd).to.equal('<MPD2/>');
            expect(r2.baseUri).to.equal('https://server2.example.com/');
        });

        it('strictMode false: warns that strict mode is disabled', function () {
            const ctx = createDodgeContext();
            const eventBus = EventBus(ctx).getInstance();
            const settings = Settings(ctx).getInstance();
            settings.update({ debug: { dispatchEvent: true, logLevel: Debug.LOG_LEVEL_WARNING } });
            Debug(ctx).getInstance({ settings: settings });
            settings.update({ dodge: { strictMode: false } });
            const logMessages = [];
            const testListener = {};
            eventBus.on(Events.LOG, (e) => { logMessages.push(e); }, testListener);

            const handler = DodgeHandler(ctx).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(ctx, { extend: () => {}, updateSettings: () => {} })
            });
            handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');
            expect(logMessages.some(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('strictMode is disabled'))).to.be.true; // jshint ignore:line
            handler.reset();
        });
    });

    // Strict mode

    describe('tryProcessExtendedManifest with strictMode = manifest', function () {
        let eventBus, settings, errorSpy, listener;

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: 'manifest' } });

            listener = {};
            errorSpy = sinon.spy();
            eventBus.on(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
        });

        afterEach(function () {
            eventBus.off(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
            settings.update({ dodge: { strictMode: false } });
        });

        it('non-JSON input: returns false and fires INTERNAL_MANIFEST_LOADED with error', function () {
            const result = dodgeHandler.tryProcessExtendedManifest('<MPD/>', 'http://example.com/video.mpd');
            expect(result).to.be.false; // jshint ignore:line
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            const payload = errorSpy.firstCall.args[0];
            expect(payload.manifest).to.be.null; // jshint ignore:line
            expect(payload.error).to.exist; // jshint ignore:line
            expect(payload.error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
        });

        it('invalid extended manifest JSON: returns false and fires INTERNAL_MANIFEST_LOADED with error', function () {
            const bad = JSON.stringify({ start: { mpd: '<MPD/>', base_uri: 'https://example.com/' } });
            const result = dodgeHandler.tryProcessExtendedManifest(bad, 'http://example.com/video.exmfst.json');
            expect(result).to.be.false; // jshint ignore:line
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
        });

        it('error message includes the URL', function () {
            const url = 'http://example.com/test.exmfst.json';
            dodgeHandler.tryProcessExtendedManifest('<not-json>', url);
            const msg = errorSpy.firstCall.args[0].error.message;
            expect(msg).to.include(url);
        });

        it('valid extended manifest: returns { mpd, baseUri } and does not fire error', function () {
            const result = dodgeHandler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'http://example.com/valid.exmfst.json');
            expect(result).to.exist; // jshint ignore:line
            expect(result.mpd).to.equal('<MPD/>');
            expect(errorSpy.called).to.be.false; // jshint ignore:line
        });
    });

    describe('tryProcessExtendedManifest with strictMode = max', function () {
        // 'max' inherits 'manifest' abort behavior: a source that is not a
        // valid extended manifest must abort, not silently degrade to vanilla.
        let eventBus, settings, errorSpy, listener;

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: 'max' } });

            listener = {};
            errorSpy = sinon.spy();
            eventBus.on(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
        });

        afterEach(function () {
            eventBus.off(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
            settings.update({ dodge: { strictMode: false } });
        });

        it('non-JSON input: returns false and fires INTERNAL_MANIFEST_LOADED with error', function () {
            const result = dodgeHandler.tryProcessExtendedManifest('<MPD/>', 'http://example.com/video.mpd');
            expect(result).to.be.false; // jshint ignore:line
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
        });

        it('invalid extended manifest JSON: returns false and fires INTERNAL_MANIFEST_LOADED with error', function () {
            const bad = JSON.stringify({ start: { mpd: '<MPD/>', base_uri: 'https://example.com/' } });
            const result = dodgeHandler.tryProcessExtendedManifest(bad, 'http://example.com/video.exmfst.json');
            expect(result).to.be.false; // jshint ignore:line
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
        });
    });

    describe('strictMode value validation', function () {
        let eventBus, settings, logMessages, testListener;

        beforeEach(function () {
            context = createDodgeContext();
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ debug: { dispatchEvent: true, logLevel: Debug.LOG_LEVEL_WARNING } });
            Debug(context).getInstance({ settings: settings });
            testListener = {};
            logMessages = [];
            eventBus.on(Events.LOG, (e) => { logMessages.push(e); }, testListener);
        });

        afterEach(function () {
            eventBus.off(Events.LOG, null, testListener);
            settings.update({ dodge: { strictMode: 'representation' } });
        });

        function createDodgeHandler(strictMode) {
            settings.update({ dodge: { strictMode: strictMode } });
            return DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
        }

        // Matches on the setting name, which is the stable part of the
        // contract. 'Dodge strictMode is disabled' does not match, so the
        // not-warned assertions stay honest for strictMode = false.
        function invalidWarnings() {
            return logMessages.filter(m => m.level === Debug.LOG_LEVEL_WARNING &&
                m.message.includes('dodge.strictMode'));
        }

        // An unrecognized value must not be treated as non-strict. A plain MPD
        // is the sharpest probe: under a strict mode it aborts, and under a
        // non-strict one it degrades silently to vanilla dash.js.
        it('a wrong-case value is rejected and treated as max', function () {
            const handler = createDodgeHandler('Manifest');
            const result = handler.tryProcessExtendedManifest('<MPD/>', 'test.mpd');
            expect(result).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('a boolean true is rejected and treated as max', function () {
            const handler = createDodgeHandler(true);
            const result = handler.tryProcessExtendedManifest('<MPD/>', 'test.mpd');
            expect(result).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('a value with trailing whitespace is rejected and treated as max', function () {
            const handler = createDodgeHandler('representation ');
            const result = handler.tryProcessExtendedManifest('<MPD/>', 'test.mpd');
            expect(result).to.be.false; // jshint ignore:line
            handler.reset();
        });

        // Distinguishes max from manifest: only max rejects side channels (POL-3).
        it('an invalid value gets max side-channel rejection, not just manifest abort', function () {
            const handler = createDodgeHandler('strict');
            const parser = DashParser({}).create({ debug: new DebugMock() });
            const xml = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" minBufferTime="PT1S">'
                + '<Period id="p0" duration="PT10S"><AdaptationSet mimeType="video/mp4">'
                + '<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>'
                + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s"/>'
                + '<Representation id="v0" bandwidth="1000"/></AdaptationSet></Period></MPD>';
            expect(handler.rejectIfSideChannels(parser.parse(xml), 'u')).to.be.true; // jshint ignore:line
            handler.reset();
        });

        it('an invalid value warns, naming the setting and the fallback', function () {
            const handler = createDodgeHandler('strict');
            handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');
            const warnings = invalidWarnings();
            expect(warnings.length).to.be.at.least(1);
            // Quoted, so a value differing only by whitespace is legible.
            expect(warnings[0].message).to.include('"strict"');
            expect(warnings[0].message).to.include('max');
            handler.reset();
        });

        it('an invalid value warns only once across repeated calls', function () {
            const handler = createDodgeHandler('strict');
            handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'a.exmfst.json');
            handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'b.exmfst.json');
            handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'c.exmfst.json');
            expect(invalidWarnings().length).to.equal(1);
            handler.reset();
        });

        it('each accepted value is honored and warns nothing about validity', function () {
            [false, 'representation', 'manifest', 'max'].forEach(function (mode) {
                const handler = createDodgeHandler(mode);
                handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');
                handler.reset();
            });
            expect(invalidWarnings().length).to.equal(0);
        });

        it('a valid non-strict value still degrades a plain MPD rather than aborting', function () {
            const handler = createDodgeHandler(false);
            const result = handler.tryProcessExtendedManifest('<MPD/>', 'test.mpd');
            expect(result).to.be.null; // jshint ignore:line
            handler.reset();
        });
    });

    // The application owns the player's settings: strict mode max reports the ones that add requests a defense does
    // not describe, and leaves them as they are.
    describe('strictMode max reports the player\'s own settings that add requests', function () {
        let eventBus, settings, logMessages, testListener, handler;

        beforeEach(function () {
            context = createDodgeContext();
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ debug: { dispatchEvent: true, logLevel: Debug.LOG_LEVEL_WARNING } });
            Debug(context).getInstance({ settings: settings });
            testListener = {};
            logMessages = [];
            eventBus.on(Events.LOG, (e) => { logMessages.push(e); }, testListener);
        });

        afterEach(function () {
            eventBus.off(Events.LOG, null, testListener);
            if (handler) {
                handler.reset();
                handler = null;
            }
            settings.reset();
        });

        function load(strictMode) {
            settings.update({ dodge: { strictMode } });
            handler = DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
            return handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');
        }

        function warned(term) {
            return logMessages.some(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes(term));
        }

        it('segment retries are reported and left as set', function () {
            expect(load('max')).to.not.be.false; // jshint ignore:line
            expect(warned('segment retry attempts')).to.be.true; // jshint ignore:line
            expect(settings.get().streaming.retryAttempts.MediaSegment).to.equal(3);
            expect(settings.get().streaming.retryAttempts.InitializationSegment).to.equal(3);
        });

        it('a background UTC synchronization after a download error is reported and left on', function () {
            expect(load('max')).to.not.be.false; // jshint ignore:line
            expect(warned('background UTC sync')).to.be.true; // jshint ignore:line
            expect(settings.get().streaming.utcSynchronization.enableBackgroundSyncAfterSegmentDownloadError)
                .to.be.true; // jshint ignore:line
        });

        it('content steering is reported and left on', function () {
            expect(load('max')).to.not.be.false; // jshint ignore:line
            expect(warned('content steering is enabled')).to.be.true; // jshint ignore:line
            expect(settings.get().streaming.applyContentSteering).to.be.true; // jshint ignore:line
        });

        it('none of them is reported once the application has turned them off', function () {
            settings.update({ streaming: {
                retryAttempts: { MediaSegment: 0, InitializationSegment: 0 },
                utcSynchronization: { enableBackgroundSyncAfterSegmentDownloadError: false },
                applyContentSteering: false
            } });
            load('max');
            expect(warned('strictMode max:')).to.be.false; // jshint ignore:line
        });

        [false, 'representation', 'manifest'].forEach(function (mode) {
            it(`none of them is reported, or changed, under ${JSON.stringify(mode)}`, function () {
                load(mode);
                expect(warned('strictMode max:')).to.be.false; // jshint ignore:line
                expect(settings.get().streaming.retryAttempts.MediaSegment).to.equal(3);
                expect(settings.get().streaming.utcSynchronization.enableBackgroundSyncAfterSegmentDownloadError)
                    .to.be.true; // jshint ignore:line
                expect(settings.get().streaming.applyContentSteering).to.be.true; // jshint ignore:line
            });
        });
    });

    describe('tryProcessExtendedManifest without strictMode = manifest', function () {
        it('non-JSON input: returns null (no error)', function () {
            const eventBus = EventBus(context).getInstance();
            const errorSpy = sinon.spy();
            const listener = {};
            eventBus.on(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);

            const result = dodgeHandler.tryProcessExtendedManifest('<MPD/>');
            expect(result).to.be.null; // jshint ignore:line
            expect(errorSpy.called).to.be.false; // jshint ignore:line

            eventBus.off(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
        });
    });

    // Partial segment combination

    describe('Partial segment combination, _onFragmentLoadingCompleted', function () {
        let handler, testListener;
        let mediaLoadedSpy, partialSegmentSpy, paddingLoadedSpy, initLoadedSpy;

        function makeRequest(overrides) {
            return Object.assign({
                full: true,
                padding: false,
                buffer: true,
                trail: false,
                index: 0,
                mediaType: 'video',
                type: 'MediaSegment',
                quality: 0,
                duration: 4,
                startTime: 0,
                mediaStartTime: 0,
                originalRange: null,
                range: null,
                bandwidth: 1000,
                adaptationIndex: 0,
                timescale: 1,
                availabilityStartTime: 0,
                availabilityEndTime: Infinity,
                availabilityTimeComplete: true,
                wallStartTime: 0,
                replacementNumber: 0,
                replacementTime: 0,
                representation: {
                    id: 'rep0',
                    bandwidth: 1000,
                    adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                    mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
                },
                isInitializationRequest: () => false,
            }, overrides || {});
        }

        let eventBus, settings;

        function triggerFragmentLoaded(request, error) {
            const e = {
                sender: { context: 'test' },
                request,
                response: new ArrayBuffer(8),
                error: error || null,
            };
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, e, { streamId: 'stream-1' });
            return e;
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            handler = DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context)
            });
            handler.registerEvents();

            testListener = {};
            mediaLoadedSpy = sinon.spy();
            partialSegmentSpy = sinon.spy();
            paddingLoadedSpy = sinon.spy();
            initLoadedSpy = sinon.spy();

            eventBus.on(Events.MEDIA_FRAGMENT_LOADED, mediaLoadedSpy, testListener);
            eventBus.on(Events.INIT_FRAGMENT_LOADED, initLoadedSpy, testListener);
            eventBus.on(Events.MEDIA_FRAGMENT_PARTIAL, partialSegmentSpy, testListener);
            eventBus.on(Events.PADDING_LOADED, paddingLoadedSpy, testListener);
        });

        afterEach(function () {
            eventBus.off(Events.MEDIA_FRAGMENT_LOADED, mediaLoadedSpy, testListener);
            eventBus.off(Events.MEDIA_FRAGMENT_PARTIAL, partialSegmentSpy, testListener);
            eventBus.off(Events.PADDING_LOADED, paddingLoadedSpy, testListener);
            eventBus.off(Events.INIT_FRAGMENT_LOADED, initLoadedSpy, testListener);
            handler.reset();
        });

        it('vanilla request: sender stays non-null, no Dodge events fired', function () {
            const e = triggerFragmentLoaded(makeRequest({ full: undefined, padding: undefined }));
            expect(e.sender).to.not.be.null; // jshint ignore:line
            expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
            expect(partialSegmentSpy.called).to.be.false; // jshint ignore:line
            expect(paddingLoadedSpy.called).to.be.false; // jshint ignore:line
        });

        it('errored Dodge request: sender set to null to prevent corrupted retry, no Dodge events fired', function () {
            const e = triggerFragmentLoaded(makeRequest({ full: true }), new Error('test error'));
            expect(e.sender).to.be.null; // jshint ignore:line
            expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
            expect(partialSegmentSpy.called).to.be.false; // jshint ignore:line
            expect(paddingLoadedSpy.called).to.be.false; // jshint ignore:line
        });

        it('errored vanilla request: sender stays non-null', function () {
            const e = triggerFragmentLoaded(makeRequest({ full: undefined, padding: undefined }), new Error('test error'));
            expect(e.sender).to.not.be.null; // jshint ignore:line
        });

        it('full segment with buffer flag: MEDIA_FRAGMENT_LOADED fires', function () {
            const e = triggerFragmentLoaded(makeRequest({ full: true, buffer: true }));
            expect(e.sender).to.be.null; // jshint ignore:line
            expect(mediaLoadedSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(partialSegmentSpy.called).to.be.false; // jshint ignore:line
            expect(paddingLoadedSpy.called).to.be.false; // jshint ignore:line

            const stats = handler.getStreamStats('stream-1');
            expect(stats.partialSegments).to.equal(0); // jshint ignore:line
            expect(stats.pendingInit).to.equal(0); // jshint ignore:line
            expect(stats.pendingMedia).to.equal(0); // jshint ignore:line
        });

        it('full segment without buffer flag: MEDIA_FRAGMENT_PARTIAL fires, MEDIA_FRAGMENT_LOADED queued', function () {
            const e = triggerFragmentLoaded(makeRequest({ full: true, buffer: false }));
            expect(e.sender).to.be.null; // jshint ignore:line
            expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
            expect(partialSegmentSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(paddingLoadedSpy.called).to.be.false; // jshint ignore:line

            const stats = handler.getStreamStats('stream-1');
            expect(stats.partialSegments).to.equal(0); // jshint ignore:line
            expect(stats.pendingInit).to.equal(0); // jshint ignore:line
            expect(stats.pendingMedia).to.equal(1); // jshint ignore:line
        });

        it('partial segment: MEDIA_FRAGMENT_PARTIAL fires, segment data queued', function () {
            const e = triggerFragmentLoaded(makeRequest({ full: false, buffer: false }));
            expect(e.sender).to.be.null; // jshint ignore:line
            expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
            expect(partialSegmentSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(paddingLoadedSpy.called).to.be.false; // jshint ignore:line

            const stats = handler.getStreamStats('stream-1');
            expect(stats.partialSegments).to.equal(1); // jshint ignore:line
            expect(stats.pendingInit).to.equal(0); // jshint ignore:line
            expect(stats.pendingMedia).to.equal(0); // jshint ignore:line
        });

        it('padding cycle: PADDING_LOADED fires', function () {
            const e = triggerFragmentLoaded(makeRequest({ full: false, padding: true }));
            expect(e.sender).to.be.null; // jshint ignore:line
            expect(mediaLoadedSpy.calledOnce).to.be.false; // jshint ignore:line
            expect(partialSegmentSpy.called).to.be.false; // jshint ignore:line
            expect(paddingLoadedSpy.called).to.be.true; // jshint ignore:line

            const stats = handler.getStreamStats('stream-1');
            expect(stats.partialSegments).to.equal(0); // jshint ignore:line
            expect(stats.pendingInit).to.equal(0); // jshint ignore:line
            expect(stats.pendingMedia).to.equal(0); // jshint ignore:line
        });

        it('buffer with two full segments: flushes pending as secondary, then fires primary', function () {
            // Cycle A: full without buffer flag, queued in pendingMedia
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 1 }));
            expect(partialSegmentSpy.calledOnce).to.be.true; // jshint ignore:line

            mediaLoadedSpy.resetHistory();

            // Cycle B: full with buffer flag, flushes cycle A (suppressed) + fires cycle B (primary)
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, index: 2 }));
            const fired = mediaLoadedSpy.getCalls().map(c => [c.args[0].chunk.index, c.args[0].suppress]);
            expect(fired).to.deep.equal([[1, true], [2, false]]);
        });

        // A padding cycle carrying the buffer directive releases what is pending.
        // Its own response holds no content, so the event that reports it says it
        // buffered nothing; the buffer controller would otherwise credit a nominal
        // segment of mock buffer for a trailing buffer directive that released
        // real media, on top of that media's own duration.
        it('padding buffer directive that releases pending media: PADDING_LOADED reports buffer false', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 1 }));
            triggerFragmentLoaded(makeRequest({ full: false, padding: true, buffer: true, trail: true, index: 1 }));

            expect(mediaLoadedSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(paddingLoadedSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(paddingLoadedSpy.firstCall.args[0].buffer).to.be.false; // jshint ignore:line
        });

        it('padding buffer directive with nothing pending: PADDING_LOADED reports buffer true', function () {
            triggerFragmentLoaded(makeRequest({ full: false, padding: true, buffer: true, trail: true, index: 1 }));

            expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
            expect(paddingLoadedSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(paddingLoadedSpy.firstCall.args[0].buffer).to.be.true; // jshint ignore:line
        });

        // A trailing buffer directive credits a nominal segment once for the trailing index
        // it releases (END-7); a switch can request it again, so the buffer controller
        // needs to know which index it is.
        it('padding buffer directive: PADDING_LOADED carries the trailing index it releases', function () {
            triggerFragmentLoaded(makeRequest({
                full: false, padding: true, buffer: true, trail: true, trailingIndex: 7, index: 1
            }));
            triggerFragmentLoaded(makeRequest({ full: false, padding: true, index: 1 }));

            expect(paddingLoadedSpy.calledTwice).to.be.true; // jshint ignore:line
            expect(paddingLoadedSpy.firstCall.args[0].trailingIndex).to.equal(7);
            expect(paddingLoadedSpy.secondCall.args[0].trailingIndex).to.equal(-1);
        });

        // Release order (segment order, not download order)

        it('out-of-order download: releases in segment order, not completion order', function () {
            // Segment 3 completes first and is queued without a buffer flag.
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 3 }));
            mediaLoadedSpy.resetHistory();

            // Segment 2 completes and carries the flush. It has the lower index,
            // so it must reach the SourceBuffer first even though it downloaded last.
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, index: 2 }));

            expect(mediaLoadedSpy.callCount).to.equal(2);
            const released = mediaLoadedSpy.getCalls().map(c => c.args[0].chunk.index);
            expect(released).to.eql([2, 3]);
        });

        it('out-of-order download: several pending segments are sorted by index', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 5 }));
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 4 }));
            mediaLoadedSpy.resetHistory();

            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, index: 3 }));

            expect(mediaLoadedSpy.callCount).to.equal(3);
            const released = mediaLoadedSpy.getCalls().map(c => c.args[0].chunk.index);
            expect(released).to.eql([3, 4, 5]);
        });

        // Every released segment enters the playback buffer, so every one needs
        // its duration variance absorbed. BufferController._onAppended gates that
        // on e.request, so each released event carries its own segment's request.
        it('release order: every released event carries its own segment request', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 3 }));
            mediaLoadedSpy.resetHistory();

            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, index: 2 }));

            const payloads = mediaLoadedSpy.getCalls().map(c => c.args[0]);
            expect(payloads.length).to.equal(2);
            expect(payloads[0].request).to.not.equal(undefined);
            expect(payloads[1].request).to.not.equal(undefined);
            // Sorted by segment index, each carrying the request that fetched it.
            expect(payloads[0].request.index).to.equal(2);
            expect(payloads[1].request.index).to.equal(3);
        });

        // The pending segment was fetched by a cycle whose own buffer flag was
        // false - that is why it was queued. The flags the mock buffer gate reads
        // have to describe the flush, not that earlier cycle.
        it('release: the buffer and trail flags of the flush are applied to every request', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 3 }));
            mediaLoadedSpy.resetHistory();

            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, trail: false, index: 2 }));

            const payloads = mediaLoadedSpy.getCalls().map(c => c.args[0]);
            payloads.forEach((payload) => {
                expect(payload.request.buffer).to.be.ok; // jshint ignore:line
                expect(payload.request.trail).to.be.false; // jshint ignore:line
            });
        });

        // Past a stream's last real cycle every padding cycle is trailing, and a
        // trailing cycle may release the last real segment. That segment is content,
        // not trailing padding, so its duration correction applies, as for a track
        // whose last cycle is real.
        it('release: real segments released by a trailing-position padding flush are not trailing', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 3 }));
            mediaLoadedSpy.resetHistory();

            triggerFragmentLoaded(makeRequest({ full: false, padding: true, buffer: true, trail: true, index: 1 }));

            const payloads = mediaLoadedSpy.getCalls().map(c => c.args[0]);
            expect(payloads.length).to.equal(1);
            expect(payloads[0].request.buffer).to.be.ok; // jshint ignore:line
            expect(payloads[0].request.trail).to.be.false; // jshint ignore:line
        });

        // A padding cycle carrying a buffer directive flushes real segments, and
        // none of them used to receive a request at all.
        it('release: a padding-driven flush still delivers a request per segment', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 1 }));
            mediaLoadedSpy.resetHistory();

            triggerFragmentLoaded(makeRequest({ full: false, padding: true, buffer: true, index: 2 }));

            const payloads = mediaLoadedSpy.getCalls().map(c => c.args[0]);
            expect(payloads.length).to.equal(2);
            payloads.forEach((payload) => {
                expect(payload.request).to.not.equal(undefined);
                expect(payload.request.buffer).to.be.ok; // jshint ignore:line
            });
        });

        it('release order: pending init segments still lead the media segments', function () {
            triggerFragmentLoaded(makeRequest({
                full: true, buffer: false, index: 1
            }));
            triggerFragmentLoaded(makeRequest({
                full: true, buffer: false, index: NaN,
                isInitializationRequest: () => true
            }));
            initLoadedSpy.resetHistory();
            mediaLoadedSpy.resetHistory();

            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, index: 0 }));

            expect(initLoadedSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(mediaLoadedSpy.callCount).to.equal(2);
            expect(initLoadedSpy.calledBefore(mediaLoadedSpy.getCall(0))).to.be.true; // jshint ignore:line
            const released = mediaLoadedSpy.getCalls().map(c => c.args[0].chunk.index);
            expect(released).to.eql([0, 1]);
        });

        // Selective buffer (array buffer)

        it('selective buffer [0]: flushes only pending index 0, leaves index 1 queued; current segment (not in array) also queued', function () {
            // Queue two full segments without buffer
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 1 }));
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(2);

            mediaLoadedSpy.resetHistory();
            partialSegmentSpy.resetHistory();

            // Selective buffer [0]: flushes pending index 0, current segment index 2 not in array so queued
            triggerFragmentLoaded(makeRequest({ full: true, buffer: [0], index: 2 }));
            expect(mediaLoadedSpy.callCount).to.equal(1); // secondary for index 0 only
            expect(partialSegmentSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(2); // index 1 + index 2
        });

        it('selective buffer [1]: flushes only pending index 1, leaves index 0 queued; current segment (not in array) also queued', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 1 }));
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(2);

            mediaLoadedSpy.resetHistory();
            partialSegmentSpy.resetHistory();

            triggerFragmentLoaded(makeRequest({ full: true, buffer: [1], index: 2 }));
            expect(mediaLoadedSpy.callCount).to.equal(1); // secondary for index 1 only
            expect(partialSegmentSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(2); // index 0 + index 2
        });

        it('selective buffer [0, 1]: flushes both pending segments; current segment index 2 (not in array) queued', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 1 }));
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(2);

            mediaLoadedSpy.resetHistory();
            partialSegmentSpy.resetHistory();

            triggerFragmentLoaded(makeRequest({ full: true, buffer: [0, 1], index: 2 }));
            expect(mediaLoadedSpy.callCount).to.equal(2); // 2 secondary
            expect(partialSegmentSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1); // index 2
        });

        it('selective buffer [0, 2]: current segment index 2 is in array, so it is buffered', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);

            mediaLoadedSpy.resetHistory();
            partialSegmentSpy.resetHistory();

            // buffer: [0, 2], current segment index 2 is in the array
            triggerFragmentLoaded(makeRequest({ full: true, buffer: [0, 2], index: 2 }));
            expect(mediaLoadedSpy.callCount).to.equal(2); // secondary for index 0 + primary for index 2
            expect(partialSegmentSpy.called).to.be.false; // jshint ignore:line
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(0);
        });

        it('selective buffer [99]: no pending segments match, current segment not in array, queued', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);

            mediaLoadedSpy.resetHistory();
            partialSegmentSpy.resetHistory();

            // buffer: [99] matches nothing in pending and current index 1 is not in array
            triggerFragmentLoaded(makeRequest({ full: true, buffer: [99], index: 1 }));
            expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
            expect(partialSegmentSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(2); // index 0 + index 1
        });

        it('selective buffer []: empty array behaves as buffer = false', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);

            mediaLoadedSpy.resetHistory();
            partialSegmentSpy.resetHistory();

            // Empty array = no flush, full segment queued
            triggerFragmentLoaded(makeRequest({ full: true, buffer: [], index: 1 }));
            expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
            expect(partialSegmentSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(2);
        });

        it('a trailing padding buffer directive with nothing pending turns the quality check on', function () {
            triggerFragmentLoaded(makeRequest({ full: false, padding: true, buffer: true, trail: true }));
            expect(paddingLoadedSpy.firstCall.args[0].bufferFlag).to.be.true; // jshint ignore:line
        });

        it('records when each media type\'s last response arrived, until it is cleared', function () {
            const clock = sinon.useFakeTimers({ now: 100000, toFake: ['Date'] });
            try {
                triggerFragmentLoaded(makeRequest({ full: false, buffer: false }));
                expect(handler.getResponseTimeInMs('stream-1', 'video')).to.equal(100000);
                expect(handler.getResponseTimeInMs('stream-1', 'audio')).to.be.NaN; // jshint ignore:line
                clock.tick(40);
                triggerFragmentLoaded(makeRequest({ full: false, padding: true, buffer: false }));
                expect(handler.getResponseTimeInMs('stream-1', 'video')).to.equal(100040);
                handler.clearResponseTime('stream-1', 'video');
                expect(handler.getResponseTimeInMs('stream-1', 'video')).to.be.NaN; // jshint ignore:line
            } finally {
                clock.restore();
            }
        });

        it('records nothing for a request dash.js handles on its own', function () {
            triggerFragmentLoaded(makeRequest({ full: undefined, padding: undefined }));
            expect(handler.getResponseTimeInMs('stream-1', 'video')).to.be.NaN; // jshint ignore:line
        });

        it('selective buffer: padding event with nothing pending has bufferFlag true and buffer false (array buffer is not boolean true)', function () {
            // Fire a padding request with an array buffer and no pending segments.
            // Every data buffer directive turns the quality check on, whether or
            // not it releases anything here: another member of the set may release a
            // segment at the same directive. Only a boolean buffer = true credits
            // the mock buffer.
            triggerFragmentLoaded(makeRequest({ full: false, padding: true, buffer: [0] }));
            expect(paddingLoadedSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(paddingLoadedSpy.firstCall.args[0].bufferFlag).to.be.true; // jshint ignore:line
            expect(paddingLoadedSpy.firstCall.args[0].buffer).to.be.false; // jshint ignore:line
        });

        it('selective buffer: padding event has bufferFlag true when data secondary flushed, buffer false', function () {
            // Queue a pending segment
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);

            paddingLoadedSpy.resetHistory();
            mediaLoadedSpy.resetHistory();

            // Fire padding with selective buffer [0] - flushes pending index 0
            triggerFragmentLoaded(makeRequest({ full: false, padding: true, buffer: [0] }));
            expect(mediaLoadedSpy.calledOnce).to.be.true; // jshint ignore:line (secondary flush)
            expect(paddingLoadedSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(paddingLoadedSpy.firstCall.args[0].bufferFlag).to.be.true; // jshint ignore:line
            expect(paddingLoadedSpy.firstCall.args[0].buffer).to.be.false; // jshint ignore:line
        });

        it('selective buffer: pending init events are not flushed', function () {
            // Queue a full init segment without buffer
            triggerFragmentLoaded(makeRequest({
                full: true, buffer: false, index: 0,
                isInitializationRequest: () => true,
            }));
            expect(handler.getStreamStats('stream-1').pendingInit).to.equal(1);

            mediaLoadedSpy.resetHistory();

            // Selective buffer on a data request should not flush pending init
            triggerFragmentLoaded(makeRequest({ full: true, buffer: [0], index: 0 }));
            expect(handler.getStreamStats('stream-1').pendingInit).to.equal(1);
        });

        it('boolean buffer true flushes all pending segments', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 1 }));
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(2);

            mediaLoadedSpy.resetHistory();

            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, index: 2 }));
            expect(mediaLoadedSpy.callCount).to.equal(3); // 2 secondary + 1 primary
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(0);
        });

        // A seek of the viewer's to where nothing is buffered, within the period or into another, clears the media
        // type's buffer and has the plan resume from where the seek resumes (SW-6, SW-11). What the media type had
        // assembled and not yet released, or collected in pieces, covers media the seek cleared: released at the
        // next buffer directive, it went in after the clear, and ABR's warm-up after the seek counted it, in the
        // members that had a segment waiting at the moment of the seek and not in the others (SW-13). A period's
        // stream deactivated (a period loading ahead when a seek moves elsewhere) starts afresh if it comes back.
        describe('a seek of the viewer\'s that clears the buffer, or a period\'s stream deactivated', function () {

            it('drops what the media type had queued or in pieces, which the next buffer directive then does not release', function () {
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
                triggerFragmentLoaded(makeRequest({ full: false, buffer: false, index: 1, range: '0-7' }));
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);
                expect(handler.getStreamStats('stream-1').partialSegments).to.equal(1);

                handler.dropQueued('stream-1', 'video');
                mediaLoadedSpy.resetHistory();
                triggerFragmentLoaded(makeRequest({ full: true, buffer: true, index: 5 }));

                expect(mediaLoadedSpy.callCount).to.equal(1);
                expect(mediaLoadedSpy.firstCall.args[0].chunk.index).to.equal(5);
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(0);
                expect(handler.getStreamStats('stream-1').partialSegments).to.equal(0);
            });

            it('drops a queued init segment too', function () {
                triggerFragmentLoaded(makeRequest({
                    full: true, buffer: false, index: 0, isInitializationRequest: () => true
                }));
                expect(handler.getStreamStats('stream-1').pendingInit).to.equal(1);

                handler.dropQueued('stream-1', 'video');

                expect(handler.getStreamStats('stream-1').pendingInit).to.equal(0);
            });

            const audio = {
                mediaType: 'audio',
                representation: {
                    id: 'audio0', bandwidth: 128,
                    adaptation: { index: 1, period: { index: 0, start: 0, duration: 100 } },
                    mediaInfo: { type: 'audio', streamInfo: { id: 'stream-1' } }
                }
            };

            it('keeps what the other media type queued', function () {
                triggerFragmentLoaded(makeRequest(Object.assign({ full: true, buffer: false, index: 0 }, audio)));
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(2);

                handler.dropQueued('stream-1', 'video');
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);
                handler.dropQueued('stream-1', 'audio');
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(0);
            });

            it('drops what every media type of a stream queued when the stream is deactivated', function () {
                triggerFragmentLoaded(makeRequest(Object.assign({ full: true, buffer: false, index: 0 }, audio)));
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
                triggerFragmentLoaded(makeRequest({ full: false, buffer: false, index: 1, range: '0-7' }));

                eventBus.trigger(Events.STREAM_DEACTIVATED, { streamInfo: { id: 'stream-1' } });

                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(0);
                expect(handler.getStreamStats('stream-1').partialSegments).to.equal(0);
            });

            it('leaves another stream\'s queue at a deactivation', function () {
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));

                eventBus.trigger(Events.STREAM_DEACTIVATED, { streamInfo: { id: 'stream-2' } });

                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);
            });

            it('a stream nothing was queued for is left as it is', function () {
                expect(() => {
                    handler.dropQueued('stream-9', 'video');
                    eventBus.trigger(Events.STREAM_DEACTIVATED, { streamInfo: { id: 'stream-9' } });
                    eventBus.trigger(Events.STREAM_DEACTIVATED, {});
                }).to.not.throw();
            });
        });

        // A buffer window spanning more than one segment index, or selective
        // buffering deferring an index past a flush point, can still be open
        // when the home representation moves. What it queued belongs to the
        // representation being left, and has to reach the SourceBuffer while
        // that representation's init segment is still the active one.
        describe('home representation switch', function () {

            function switchAway(previousRepresentationId, filters) {
                eventBus.trigger(Events.REPRESENTATION_SWITCHED,
                    { previousRepresentationId: previousRepresentationId },
                    Object.assign({ streamId: 'stream-1', mediaType: 'video' }, filters || {}));
            }

            function makeInitRequest(overrides) {
                return makeRequest(Object.assign({
                    index: NaN,
                    type: 'InitializationSegment',
                    isInitializationRequest: () => true
                }, overrides || {}));
            }

            // A switch that replaces the buffer (a switch of the audio track, or a quality switch the application
            // forces to replace what is buffered) clears it and asks for media at the playhead: what the outgoing
            // representation queued is another track's or covers media the replacement cleared, and the new plan
            // fetches from the playhead.
            it('drops what the previous representation queued when the switch replaces the buffer', function () {
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
                triggerFragmentLoaded(makeRequest({ full: false, buffer: false, index: 1, range: '0-7' }));
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);
                expect(handler.getStreamStats('stream-1').partialSegments).to.equal(1);

                mediaLoadedSpy.resetHistory();
                eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { mediaType: 'video', streamId: 'stream-1' },
                    { mediaType: 'video', streamId: 'stream-1' });
                switchAway('rep0');

                expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(0);
                expect(handler.getStreamStats('stream-1').partialSegments).to.equal(0);
            });

            // SW-13: a switch first seen after a seek of the viewer's that cleared the buffer. Past the plan while
            // cycles remain the seek keeps what was queued, as the plan goes on from where it was, and it lies behind
            // the seek's target. Released at the switch, it went into the cleared buffer, where a member whose switch
            // came before the seek had released it before the clear took it out.
            it('drops what the previous representation queued where a seek that cleared the buffer came first', function () {
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);

                mediaLoadedSpy.resetHistory();
                eventBus.trigger(Events.REPRESENTATION_SWITCHED,
                    { previousRepresentationId: 'rep0', isAfterClearingSeek: true },
                    { streamId: 'stream-1', mediaType: 'video' });

                expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(0);
            });

            // SW-5: a member whose plan brought a segment whole ahead of its buffer directive has it queued where a
            // set-mate's pieces of it are still to come. Released at the switch, it raised that member's level a
            // segment, and its later requests and audio target went with it; the new representation's plan fetches
            // every segment not yet released again (the resume counts what is queued as needed), in every member.
            it('drops what the previous representation queued, init and media, at any switch', function () {
                triggerFragmentLoaded(makeInitRequest({ full: true, buffer: false }));
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 1 }));
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(2);

                mediaLoadedSpy.resetHistory();
                const initSpy = sinon.spy();
                const listener = {};
                eventBus.on(Events.INIT_FRAGMENT_LOADED, initSpy, listener);
                try {
                    switchAway('rep0');
                } finally {
                    eventBus.off(Events.INIT_FRAGMENT_LOADED, initSpy, listener);
                }

                expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
                expect(initSpy.called).to.be.false; // jshint ignore:line
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(0);
                expect(handler.getStreamStats('stream-1').pendingInit).to.equal(0);
            });

            it('getLowestQueuedIndex is the lowest segment a media type has queued, Infinity with none', function () {
                expect(handler.getLowestQueuedIndex('stream-1', 'video')).to.equal(Infinity);
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 3 }));
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 2 }));
                expect(handler.getLowestQueuedIndex('stream-1', 'video')).to.equal(2);
                expect(handler.getLowestQueuedIndex('stream-1', 'audio')).to.equal(Infinity);
                expect(handler.getLowestQueuedIndex('stream-2', 'video')).to.equal(Infinity);
            });

            it('leaves another media type alone', function () {
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));

                mediaLoadedSpy.resetHistory();
                switchAway('rep0', { mediaType: 'audio' });

                expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);
            });

            it('leaves another stream alone', function () {
                triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));

                mediaLoadedSpy.resetHistory();
                switchAway('rep0', { streamId: 'stream-2' });

                expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
                expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);
            });

            it('is a no-op when the queue is empty', function () {
                mediaLoadedSpy.resetHistory();
                switchAway('rep0');
                expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
            });
        });
    });

    // FactoryMaker keeps the first extension of a name, so an application that extends a loader or a handler before
    // the module registers would leave that part of the defense out without a word.
    describe('overrides an application registered first', function () {
        const MPD = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period><AdaptationSet mimeType="video/mp4">'
            + '<Representation id="video_1000k" bandwidth="1000000"/></AdaptationSet></Period></MPD>';
        const MANIFEST = JSON.stringify({
            start: { mpd: MPD, base_uri: 'https://example.com/' },
            streams: [{ label: 'video_1000k', init: [{ range: '0-855' }], data: [{ index: 0, buffer: true }] }]
        });
        let ownContext, handler, settings, errorSpy, listener, loggerSpy;

        function create() {
            handler = DodgeHandler(ownContext).create({
                eventBus: EventBus(ownContext).getInstance(),
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(ownContext, {
                    extend: (name, child, override) => FactoryMaker.extend(name, child, override, ownContext),
                    updateSettings: (s) => settings.update(s)
                })
            });
        }

        beforeEach(function () {
            ownContext = createDodgeContext();
            settings = Settings(ownContext).getInstance();
            loggerSpy = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
            };
            sinon.stub(Debug(ownContext).getInstance(), 'getLogger').returns(loggerSpy);
            listener = {};
            errorSpy = sinon.spy();
            EventBus(ownContext).getInstance().on(Events.ERROR, errorSpy, listener);
        });

        afterEach(function () {
            EventBus(ownContext).getInstance().off(Events.ERROR, errorSpy, listener);
            handler.reset();
        });

        it('a source is accepted when every override is the module\'s', function () {
            create();
            handler.registerExtensions();
            expect(handler.tryProcessExtendedManifest(MANIFEST, 'v.json')).to.not.equal(false);
            expect(errorSpy.called).to.be.false; // jshint ignore:line
        });

        it('an extended manifest is refused when an application extended the XHR loader first', function () {
            FactoryMaker.extend('XHRLoader', function () {
                return {};
            }, true, ownContext);
            create();
            handler.registerExtensions();
            settings.update({ dodge: { strictMode: 'representation' } });
            expect(handler.tryProcessExtendedManifest(MANIFEST, 'v.json')).to.equal(false);
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(loggerSpy.error.getCalls().map(c => c.args.join(' ')).join(' ')).to.include('XHRLoader');
        });

        it('strictMode false warns and plays on', function () {
            FactoryMaker.extend('DashHandler', function () {
                return {};
            }, true, ownContext);
            create();
            handler.registerExtensions();
            settings.update({ dodge: { strictMode: false } });
            expect(handler.tryProcessExtendedManifest(MANIFEST, 'v.json')).to.not.equal(false);
            expect(loggerSpy.warn.getCalls().map(c => c.args.join(' ')).join(' ')).to.include('DashHandler');
        });
    });

    // WIRE-2: under 'max', a request whose own length the padding cannot hide is not sent.
    describe('refuseUnpaddedRequest', function () {
        let ownContext, handler, settings, internalSpy, listener;
        const request = {
            mediaType: 'video',
            representation: { mediaInfo: { streamInfo: { id: 'stream-1' } } }
        };

        beforeEach(function () {
            ownContext = createDodgeContext();
            settings = Settings(ownContext).getInstance();
            handler = DodgeHandler(ownContext).create({
                eventBus: EventBus(ownContext).getInstance(),
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(ownContext, { extend: () => {}, updateSettings: () => {} })
            });
            listener = {};
            internalSpy = sinon.spy();
            EventBus(ownContext).getInstance().on(Events.INTERNAL_MANIFEST_LOADED, internalSpy, listener);
        });

        afterEach(function () {
            EventBus(ownContext).getInstance().off(Events.INTERNAL_MANIFEST_LOADED, internalSpy, listener);
            handler.reset();
        });

        it('under max, a media request is refused and its stream stalled', function () {
            settings.update({ dodge: { strictMode: 'max' } });
            expect(handler.refuseUnpaddedRequest(request, 'https://example.com/s.m4s')).to.be.true; // jshint ignore:line
            expect(handler.isStalled('stream-1', 'video')).to.be.true; // jshint ignore:line
            expect(handler.isStalled('stream-1', 'audio')).to.be.false; // jshint ignore:line
        });

        it('under max, a manifest request is refused and the source with it', function () {
            settings.update({ dodge: { strictMode: 'max' } });
            expect(handler.refuseUnpaddedRequest(undefined, 'https://example.com/v.json')).to.be.true; // jshint ignore:line
            expect(internalSpy.calledOnce).to.be.true; // jshint ignore:line
        });

        ['representation', 'manifest'].forEach(function (mode) {
            it('under ' + mode + ', a media request is refused and its stream stalled', function () {
                settings.update({ dodge: { strictMode: mode } });
                expect(handler.refuseUnpaddedRequest(request, 'https://example.com/s.m4s')).to.be.true; // jshint ignore:line
                expect(handler.isStalled('stream-1', 'video')).to.be.true; // jshint ignore:line
            });
        });

        it('under strictMode false, the request goes out', function () {
            settings.update({ dodge: { strictMode: false } });
            expect(handler.refuseUnpaddedRequest(request, 'https://example.com/s.m4s')).to.be.false; // jshint ignore:line
            expect(handler.isStalled('stream-1', 'video')).to.be.false; // jshint ignore:line
        });

        // A stream that stalls mid-playback would otherwise leave the player loading with nothing reported.
        it('a refused media request is reported to the application once a stream, the source left as it is', function () {
            const errorSpy = sinon.spy();
            EventBus(ownContext).getInstance().on(Events.ERROR, errorSpy, listener);
            settings.update({ dodge: { strictMode: 'representation' } });
            handler.refuseUnpaddedRequest(request, 'https://example.com/s1.m4s');
            handler.refuseUnpaddedRequest(request, 'https://example.com/s2.m4s');
            EventBus(ownContext).getInstance().off(Events.ERROR, errorSpy, listener);
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
            expect(errorSpy.firstCall.args[0].error.message).to.include('paddingLengthBase');
            expect(internalSpy.called).to.be.false; // jshint ignore:line
        });

        // CFG-7: the mode a defended source was accepted under holds until the source is torn down.
        describe('strictMode changed after a source was accepted', function () {
            it('lowered, the source keeps the mode it was accepted under', function () {
                settings.update({ dodge: { strictMode: 'max' } });
                handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()));
                settings.update({ dodge: { strictMode: false } });
                expect(handler.refuseUnpaddedRequest(request, 'https://example.com/s.m4s')).to.be.true; // jshint ignore:line
            });

            it('raised, the new mode applies at once', function () {
                settings.update({ dodge: { strictMode: false } });
                handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()));
                settings.update({ dodge: { strictMode: 'representation' } });
                expect(handler.refuseUnpaddedRequest(request, 'https://example.com/s.m4s')).to.be.true; // jshint ignore:line
            });

            it('once the source is torn down, the setting alone applies', function () {
                handler.registerEvents();
                settings.update({ dodge: { strictMode: 'max' } });
                handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()));
                EventBus(ownContext).getInstance().trigger(Events.STREAM_TEARDOWN_COMPLETE);
                settings.update({ dodge: { strictMode: false } });
                expect(handler.refuseUnpaddedRequest(request, 'https://example.com/s.m4s')).to.be.false; // jshint ignore:line
            });
        });
    });

    // SRC-6: a manifest an application retrieves or refreshes while a defended source is in force.
    describe('refuseManifestReload', function () {
        let ownContext, handler, settings, errorSpy, listener;

        beforeEach(function () {
            ownContext = createDodgeContext();
            settings = Settings(ownContext).getInstance();
            handler = DodgeHandler(ownContext).create({
                eventBus: EventBus(ownContext).getInstance(),
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(ownContext, { extend: () => {}, updateSettings: () => {} })
            });
            listener = {};
            errorSpy = sinon.spy();
            EventBus(ownContext).getInstance().on(Events.ERROR, errorSpy, listener);
        });

        afterEach(function () {
            EventBus(ownContext).getInstance().off(Events.ERROR, errorSpy, listener);
            handler.reset();
        });

        it('with no defended source, goes ahead', function () {
            expect(handler.refuseManifestReload('https://example.com/other.json')).to.be.null; // jshint ignore:line
        });

        ['representation', 'manifest', 'max'].forEach(function (mode) {
            it('under ' + mode + ', a defended source in force refuses it, naming the manifest', function () {
                settings.update({ dodge: { strictMode: mode } });
                handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()));
                const refusal = handler.refuseManifestReload('https://example.com/other.json');
                expect(refusal.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
                expect(refusal.message).to.include('https://example.com/other.json');
                // The source that plays is not the one refused, so playback is not told to stop.
                expect(errorSpy.called).to.be.false; // jshint ignore:line
            });
        });

        it('under strictMode false, goes ahead', function () {
            settings.update({ dodge: { strictMode: false } });
            handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()));
            expect(handler.refuseManifestReload('https://example.com/other.json')).to.be.null; // jshint ignore:line
        });

        it('once the source is torn down, goes ahead', function () {
            handler.registerEvents();
            handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()));
            EventBus(ownContext).getInstance().trigger(Events.STREAM_TEARDOWN_COMPLETE);
            expect(handler.refuseManifestReload('https://example.com/other.json')).to.be.null; // jshint ignore:line
        });
    });

    // SRC-2: a source handed over as a parsed manifest object never reaches tryProcessExtendedManifest.
    describe('rejectManifestObject', function () {
        let ownContext, handler, settings, errorSpy, listener;

        beforeEach(function () {
            ownContext = createDodgeContext();
            settings = Settings(ownContext).getInstance();
            handler = DodgeHandler(ownContext).create({
                eventBus: EventBus(ownContext).getInstance(),
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(ownContext, { extend: () => {}, updateSettings: () => {} })
            });
            listener = {};
            errorSpy = sinon.spy();
            EventBus(ownContext).getInstance().on(Events.ERROR, errorSpy, listener);
        });

        afterEach(function () {
            EventBus(ownContext).getInstance().off(Events.ERROR, errorSpy, listener);
            handler.reset();
        });

        ['manifest', 'max'].forEach(function (mode) {
            it('is refused under strictMode ' + mode + ', and the application told', function () {
                settings.update({ dodge: { strictMode: mode } });
                expect(handler.rejectManifestObject()).to.be.true; // jshint ignore:line
                expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
                expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
            });
        });

        [false, 'representation'].forEach(function (mode) {
            it('plays as a plain MPD under strictMode ' + JSON.stringify(mode), function () {
                settings.update({ dodge: { strictMode: mode } });
                expect(handler.rejectManifestObject()).to.be.false; // jshint ignore:line
                expect(errorSpy.called).to.be.false; // jshint ignore:line
            });
        });
    });

    // SW-1: the ABR rules Dodge does not support are off while an extended manifest is in force, and only then: a page
    // that loads the module and plays an MPD of its own plays it with dash.js's rules.
    describe('ABR rules Dodge does not support', function () {
        let handler, eventBus, settings, abrRules, warnSpy;

        const MPD = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period><AdaptationSet mimeType="video/mp4">'
            + '<Representation id="video_1000k" bandwidth="1000000"/></AdaptationSet></Period></MPD>';
        const EXTENDED = JSON.stringify({
            start: { mpd: MPD, base_uri: 'https://example.com/' },
            streams: [{ label: 'video_1000k', init: [{ range: '0-855' }], data: [{ index: 0, buffer: true }] }]
        });
        const UNSUPPORTED = ['abandonRequestsRule', 'droppedFramesRule', 'l2ARule', 'loLPRule'];
        const SUPPORTED = ['bolaRule', 'throughputRule', 'insufficientBufferRule', 'switchHistoryRule'];

        function setRule(name, active) {
            settings.update({ streaming: { abr: { rules: { [name]: { active } } } } });
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            abrRules = () => settings.get().streaming.abr.rules;
            warnSpy = sinon.spy();
            sinon.stub(Debug(context).getInstance(), 'getLogger').returns({
                fatal: sinon.spy(), error: sinon.spy(), warn: warnSpy, info: sinon.spy(), debug: sinon.spy()
            });
            handler = DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, {
                    extend: (name, child, override) => FactoryMaker.extend(name, child, override, context),
                    updateSettings: (s) => settings.update(s)
                })
            });
            handler.registerExtensions();
            handler.registerEvents();
        });

        afterEach(function () {
            handler.reset();
            settings.reset();
            Debug(context).getInstance().getLogger.restore();
        });

        it('loading the module leaves dash.js\'s rules as they are', function () {
            expect(abrRules().abandonRequestsRule.active).to.be.true; // jshint ignore:line
        });

        it('an MPD with no extended manifest leaves them as they are', function () {
            expect(handler.tryProcessExtendedManifest(MPD, 'plain.mpd')).to.be.null; // jshint ignore:line
            expect(abrRules().abandonRequestsRule.active).to.be.true; // jshint ignore:line
        });

        it('an extended manifest accepted turns off every rule Dodge does not support, and no other', function () {
            setRule('l2ARule', true);
            setRule('droppedFramesRule', true);
            handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
            UNSUPPORTED.forEach((name) => expect(abrRules()[name].active, name).to.be.false); // jshint ignore:line
            SUPPORTED.forEach((name) => expect(abrRules()[name].active, name).to.equal(
                Settings(createDodgeContext()).getInstance().get().streaming.abr.rules[name].active));
        });

        // The abandon rule cancels a request in flight and fetches the segment again lower, a request no cycle
        // describes.
        it('while in force, a rule Dodge does not support turned on is turned off again, with a warning', function () {
            handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
            setRule('abandonRequestsRule', true);
            expect(abrRules().abandonRequestsRule.active).to.be.false; // jshint ignore:line
            expect(warnSpy.calledWithMatch(sinon.match('abandonRequestsRule'))).to.be.true; // jshint ignore:line
        });

        it('while it is in force, a supported rule is left as the application sets it', function () {
            handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
            setRule('bolaRule', false);
            expect(abrRules().bolaRule.active).to.be.false; // jshint ignore:line
        });

        it('with none in force, a rule Dodge does not support turned on stays on', function () {
            setRule('l2ARule', true);
            expect(abrRules().l2ARule.active).to.be.true; // jshint ignore:line
        });

        it('rules reset to dash.js\'s defaults are turned off again when an extended manifest is accepted', function () {
            handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
            settings.reset();
            expect(abrRules().abandonRequestsRule.active).to.be.true; // jshint ignore:line
            handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
            expect(abrRules().abandonRequestsRule.active).to.be.false; // jshint ignore:line
        });

        describe('when the defended source is torn down', function () {

            it('the rules it turned off go back to the application\'s values', function () {
                setRule('l2ARule', true);
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
                expect(abrRules().abandonRequestsRule.active).to.be.true; // jshint ignore:line
                expect(abrRules().l2ARule.active).to.be.true; // jshint ignore:line
                expect(abrRules().droppedFramesRule.active).to.be.false; // jshint ignore:line
                expect(abrRules().loLPRule.active).to.be.false; // jshint ignore:line
            });

            it('a rule the application had off stays off', function () {
                setRule('abandonRequestsRule', false);
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
                expect(abrRules().abandonRequestsRule.active).to.be.false; // jshint ignore:line
            });

            it('a rule the application turned on while it played is on', function () {
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                setRule('l2ARule', true);
                eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
                expect(abrRules().l2ARule.active).to.be.true; // jshint ignore:line
            });

            it('a second extended manifest before it keeps the application\'s values, not Dodge\'s', function () {
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
                expect(abrRules().abandonRequestsRule.active).to.be.true; // jshint ignore:line
            });

            it('a plain MPD after it plays with them', function () {
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
                handler.tryProcessExtendedManifest(MPD, 'plain.mpd');
                setRule('l2ARule', true);
                expect(abrRules().abandonRequestsRule.active).to.be.true; // jshint ignore:line
                expect(abrRules().l2ARule.active).to.be.true; // jshint ignore:line
            });

            it('the next extended manifest turns them off again', function () {
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                expect(abrRules().abandonRequestsRule.active).to.be.false; // jshint ignore:line
            });
        });

        it('a reset of the module puts them back too', function () {
            handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
            handler.reset();
            expect(abrRules().abandonRequestsRule.active).to.be.true; // jshint ignore:line
        });

        // PLAY-3: synthetic stall events are dash.js's, off by default; a defended stream needs them.
        describe('synthetic stall events', function () {

            it('an extended manifest accepted turns them on', function () {
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                expect(settings.get().streaming.buffer.syntheticStallEvents.enabled).to.be.true; // jshint ignore:line
            });

            it('the defended source torn down turns them off where Dodge turned them on', function () {
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
                expect(settings.get().streaming.buffer.syntheticStallEvents.enabled).to.be.false; // jshint ignore:line
            });

            it('they stay on where the application had them on', function () {
                settings.update({ streaming: { buffer: { syntheticStallEvents: { enabled: true } } } });
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
                expect(settings.get().streaming.buffer.syntheticStallEvents.enabled).to.be.true; // jshint ignore:line
            });
        });

        // dash.js abandons a download that makes no progress for fragmentRequestProgressTimeout (off by default) and
        // resumes the stream at that request's own segment (StreamProcessor._onFragmentLoadingAbandoned), which a
        // padding cycle names differently in each member. Off, as the abandon rule is: a stuck download fails after
        // fragmentRequestTimeout and is requested again from the plan (STALL-3).
        describe('the progress timeout', function () {

            it('an extended manifest accepted turns it off, and the source torn down puts the application\'s back', function () {
                settings.update({ streaming: { fragmentRequestProgressTimeout: 5000 } });
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                expect(settings.get().streaming.fragmentRequestProgressTimeout).to.equal(-1);
                eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
                expect(settings.get().streaming.fragmentRequestProgressTimeout).to.equal(5000);
            });

            it('a reset of the module puts it back too', function () {
                settings.update({ streaming: { fragmentRequestProgressTimeout: 5000 } });
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                handler.reset();
                expect(settings.get().streaming.fragmentRequestProgressTimeout).to.equal(5000);
            });

            it('a plain MPD keeps the application\'s', function () {
                settings.update({ streaming: { fragmentRequestProgressTimeout: 5000 } });
                handler.tryProcessExtendedManifest(MPD, 'plain.mpd');
                expect(settings.get().streaming.fragmentRequestProgressTimeout).to.equal(5000);
            });

            // An application that sets it again while the source is in force has abandonment back on from there, its
            // own choice; the value it set stays once the source goes.
            it('keeps a value the application set while the source was in force once the source is torn down', function () {
                settings.update({ streaming: { fragmentRequestProgressTimeout: 5000 } });
                handler.tryProcessExtendedManifest(EXTENDED, 'test.exmfst.json');
                settings.update({ streaming: { fragmentRequestProgressTimeout: 8000 } });
                eventBus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
                expect(settings.get().streaming.fragmentRequestProgressTimeout).to.equal(8000);
            });
        });
    });

    // Scheduling logic

    describe('Scheduling logic, _onPartialSegment and _onPaddingLoaded', function () {
        let handler, eventBus, settings, startTimerSpy, setQualitySpy, onPaddingLoadedSpy, setLastInitSpy;

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            startTimerSpy = sinon.spy();
            setQualitySpy = sinon.spy();
            onPaddingLoadedSpy = sinon.spy();
            setLastInitSpy = sinon.spy();

            const mockStreamController = streamControllerMock({
                getActiveStreamProcessors: () => [{
                    getScheduleController: () => ({
                        startScheduleTimer: startTimerSpy,
                        setShouldCheckPlaybackQuality: setQualitySpy,
                        setLastInitializedRepresentationId: setLastInitSpy,
                    }),
                    getType: () => 'video',
                    getBufferController: () => ({ onPaddingLoaded: onPaddingLoadedSpy }),
                }]
            });

            handler = DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: mockStreamController,
                mediaPlayer: mediaPlayerMock(context)
            });
            handler.registerEvents();
        });

        afterEach(function () {
            handler.reset();
        });

        it('MEDIA_FRAGMENT_PARTIAL: startScheduleTimer called, quality check disabled', function () {
            eventBus.trigger(Events.MEDIA_FRAGMENT_PARTIAL,
                { index: 0, suppress: false, representation: {}, quality: 0, byteLength: 100, trail: false,
                    buffer: false },
                { streamId: 'stream-1', mediaType: 'video' }
            );
            expect(startTimerSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(setQualitySpy.calledOnceWith(false)).to.be.true; // jshint ignore:line
        });

        it('MEDIA_FRAGMENT_PARTIAL (suppressed): startScheduleTimer not called', function () {
            eventBus.trigger(Events.MEDIA_FRAGMENT_PARTIAL,
                { index: 0, suppress: true, representation: {}, quality: 0, byteLength: 100, trail: false,
                    buffer: false },
                { streamId: 'stream-1', mediaType: 'video' }
            );
            expect(startTimerSpy.called).to.be.false; // jshint ignore:line
        });

        it('PADDING_LOADED with bufferFlag = true (data secondary flushed): quality check enabled', function () {
            eventBus.trigger(Events.PADDING_LOADED,
                { index: 0, suppress: false, representation: { segmentDuration: 4 }, quality: 0, byteLength: 100,
                    trail: true, buffer: true, bufferFlag: true },
                { streamId: 'stream-1', mediaType: 'video' }
            );
            expect(startTimerSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(setQualitySpy.calledOnceWith(true)).to.be.true; // jshint ignore:line
        });

        it('PADDING_LOADED with bufferFlag = false: startScheduleTimer called, quality check disabled', function () {
            eventBus.trigger(Events.PADDING_LOADED,
                { index: 0, suppress: false, representation: { segmentDuration: 4 }, quality: 0, byteLength: 100,
                    trail: true, buffer: false, bufferFlag: false },
                { streamId: 'stream-1', mediaType: 'video' }
            );
            expect(startTimerSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(setQualitySpy.calledOnceWith(false)).to.be.true; // jshint ignore:line
        });

        it('PADDING_LOADED (suppressed): startScheduleTimer not called', function () {
            eventBus.trigger(Events.PADDING_LOADED,
                { index: 0, suppress: true, representation: { segmentDuration: 4 }, quality: 0, byteLength: 100,
                    trail: true, buffer: false },
                { streamId: 'stream-1', mediaType: 'video' }
            );
            expect(startTimerSpy.called).to.be.false; // jshint ignore:line
        });

        it('PADDING_LOADED: routes event to buffer controller onPaddingLoaded', function () {
            const e = {
                index: 0,
                suppress: false,
                representation: { segmentDuration: 4 },
                quality: 0,
                byteLength: 100,
                trail: true,
                buffer: true,
                mediaType: 'video',
            };
            eventBus.trigger(Events.PADDING_LOADED, e, { streamId: 'stream-1', mediaType: 'video' });
            expect(onPaddingLoadedSpy.calledOnce).to.be.true; // jshint ignore:line
        });

        it('PADDING_LOADED: routes event with all expected fields to buffer controller', function () {
            const e = {
                index: 3,
                suppress: false,
                representation: { segmentDuration: 4 },
                quality: 0,
                byteLength: 200,
                trail: true,
                buffer: false,
                bufferFlag: true,
                mediaType: 'video',
            };
            eventBus.trigger(Events.PADDING_LOADED, e, { streamId: 'stream-1', mediaType: 'video' });
            expect(onPaddingLoadedSpy.calledOnce).to.be.true; // jshint ignore:line
            const passedEvent = onPaddingLoadedSpy.firstCall.args[0];
            expect(passedEvent.trail).to.be.true; // jshint ignore:line
            expect(passedEvent.buffer).to.be.false; // jshint ignore:line
            expect(passedEvent.representation).to.deep.equal({ segmentDuration: 4 });
        });

        it('vanilla request: startScheduleTimer is never called', function () {
            // A vanilla FRAGMENT_LOADING_COMPLETED request has full = undefined and
            // padding = undefined. DodgeHandler must pass it through without triggering
            // random walk scheduling.
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                sender: { context: 'test' },
                request: {
                    full: undefined,
                    padding: undefined,
                    type: 'MediaSegment',
                    mediaType: 'video',
                    representation: {
                        id: 'rep0',
                        mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
                    },
                    isInitializationRequest: () => false,
                },
                response: new ArrayBuffer(8),
                error: null,
            }, { streamId: 'stream-1' });

            expect(startTimerSpy.called).to.be.false; // jshint ignore:line
        });

        it('INIT_FRAGMENT_PARTIAL: startScheduleTimer called, quality check disabled', function () {
            // Init partial cycles (non-buffer init downloads) are events emitted
            // by DodgeHandler when full = false on an init segment. _onPartialSegment
            // is registered for INIT_FRAGMENT_PARTIAL just as it is for
            // MEDIA_FRAGMENT_PARTIAL, and must disable quality checks.
            eventBus.trigger(Events.INIT_FRAGMENT_PARTIAL,
                { index: NaN, suppress: false, representation: {}, quality: 0, byteLength: 100, trail: false,
                    buffer: false },
                { streamId: 'stream-1', mediaType: 'video' }
            );
            expect(startTimerSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(setQualitySpy.calledOnceWith(false)).to.be.true; // jshint ignore:line
        });

        it('INIT_FRAGMENT_LOADED: the response re-arms the schedule timer, quality check disabled', function () {
            // When the last init cycle fires (full = true, buffer = true),
            // DodgeHandler emits INIT_FRAGMENT_LOADED, not INIT_FRAGMENT_PARTIAL.
            // The wait before the next request runs from the response, so the
            // timer is re-armed here, not when the append finishes (PACE-13).
            // Quality checks are only enabled for MEDIA_FRAGMENT_LOADED with
            // buffer=true, not for init fragments.
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                sender: { context: 'test' },
                request: {
                    full: true,
                    buffer: true,
                    padding: false,
                    trail: false,
                    index: NaN,
                    mediaType: 'video',
                    quality: 0,
                    duration: 0,
                    startTime: 0,
                    mediaStartTime: 0,
                    originalRange: null,
                    range: null,
                    bandwidth: 1000,
                    adaptationIndex: 0,
                    timescale: 1,
                    availabilityStartTime: 0,
                    availabilityEndTime: Infinity,
                    availabilityTimeComplete: true,
                    wallStartTime: 0,
                    replacementNumber: 0,
                    replacementTime: 0,
                    representation: {
                        id: 'rep0',
                        bandwidth: 1000,
                        adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                        mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
                    },
                    isInitializationRequest: () => true,
                },
                response: new ArrayBuffer(8),
                error: null,
            }, { streamId: 'stream-1' });

            expect(startTimerSpy.calledOnceWith(0)).to.be.true; // jshint ignore:line
            expect(setQualitySpy.calledOnceWith(false)).to.be.true; // jshint ignore:line
            // The next tick can come before the init segment's append ends: it must
            // not take the representation for one still needing its init segment.
            expect(setLastInitSpy.calledOnceWith('rep0')).to.be.true; // jshint ignore:line
        });

        it('MEDIA_FRAGMENT_LOADED: the response re-arms the schedule timer, quality check enabled', function () {
            // When a full cycle with buffer completes (full = true, buffer = true),
            // DodgeHandler emits MEDIA_FRAGMENT_LOADED, not MEDIA_FRAGMENT_PARTIAL,
            // and re-arms the timer from the response, not from the append's end
            // (PACE-13), with quality checks enabled.
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                sender: { context: 'test' },
                request: {
                    full: true,
                    buffer: true,
                    padding: false,
                    trail: false,
                    index: 0,
                    mediaType: 'video',
                    type: 'MediaSegment',
                    quality: 0,
                    duration: 4,
                    startTime: 0,
                    mediaStartTime: 0,
                    originalRange: null,
                    range: null,
                    bandwidth: 1000,
                    adaptationIndex: 0,
                    timescale: 1,
                    availabilityStartTime: 0,
                    availabilityEndTime: Infinity,
                    availabilityTimeComplete: true,
                    wallStartTime: 0,
                    replacementNumber: 0,
                    replacementTime: 0,
                    representation: {
                        id: 'rep0',
                        bandwidth: 1000,
                        adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                        mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
                    },
                    isInitializationRequest: () => false,
                },
                response: new ArrayBuffer(8),
                error: null,
            }, { streamId: 'stream-1' });

            expect(startTimerSpy.calledOnceWith(0)).to.be.true; // jshint ignore:line
            expect(setQualitySpy.calledOnceWith(true)).to.be.true; // jshint ignore:line
            expect(setLastInitSpy.called).to.be.false; // jshint ignore:line
        });

        function mediaRequest(over) {
            return Object.assign({
                full: false, buffer: false, padding: false, trail: false, index: 0,
                mediaType: 'video', type: 'MediaSegment', quality: 0, duration: 4, startTime: 0,
                mediaStartTime: 0, originalRange: null, range: null, bandwidth: 1000, adaptationIndex: 0,
                timescale: 1, availabilityStartTime: 0, availabilityEndTime: Infinity,
                availabilityTimeComplete: true, wallStartTime: 0, replacementNumber: 0, replacementTime: 0,
                representation: {
                    id: 'rep0', bandwidth: 1000,
                    adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                    mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
                },
                isInitializationRequest: () => false,
            }, over);
        }

        function complete(request) {
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED,
                { sender: { context: 'test' }, request, response: new ArrayBuffer(8), error: null },
                { streamId: 'stream-1' });
        }

        it('a buffer directive on an early piece of a later segment that releases a segment enables the quality check', function () {
            complete(mediaRequest({ index: 0, full: true })); // segment 0 complete, queued
            setQualitySpy.resetHistory();
            // a piece of segment 1 carries segment 0's buffer directive
            complete(mediaRequest({ index: 1, buffer: [0] }));
            expect(setQualitySpy.lastCall.args[0]).to.be.true; // jshint ignore:line
        });

        // A representation switch resumes from what the outgoing representation
        // has released. Whether the buffer directive at the handler's cursor has
        // already been answered is known only here, where responses arrive.
        it('records the cycle position of the last completed data request per representation', function () {
            expect(handler.getLastCompletedCycle('stream-1', 'video', 'rep0')).to.equal(-1);
            complete(mediaRequest({ index: 0, full: true, cyclePosition: 3 }));
            complete(mediaRequest({ index: 1, cyclePosition: 4 }));
            expect(handler.getLastCompletedCycle('stream-1', 'video', 'rep0')).to.equal(4);
            expect(handler.getLastCompletedCycle('stream-1', 'video', 'rep1')).to.equal(-1);
        });

        it('a piece of a segment that carries no buffer directive leaves the quality check off', function () {
            complete(mediaRequest({ index: 1 }));
            expect(setQualitySpy.lastCall.args[0]).to.be.false; // jshint ignore:line
        });

        it('full = true, buffer = false: fires MEDIA_FRAGMENT_PARTIAL', function () {
            // A full cycle without buffer queues the assembled segment and fires
            // a PARTIAL event. Quality checks are disabled by _onPartialSegment.
            // Verify the LOADED path (which enables quality checks) isn't taken.
            const mediaLoadedSpy = sinon.spy();
            const mediaPartialSpy = sinon.spy();
            eventBus.on(Events.MEDIA_FRAGMENT_LOADED, mediaLoadedSpy, {});
            eventBus.on(Events.MEDIA_FRAGMENT_PARTIAL, mediaPartialSpy, {});

            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                sender: { context: 'test' },
                request: {
                    full: true,
                    buffer: false,
                    padding: false,
                    trail: false,
                    index: 0,
                    mediaType: 'video',
                    type: 'MediaSegment',
                    quality: 0,
                    duration: 4,
                    startTime: 0,
                    mediaStartTime: 0,
                    originalRange: null,
                    range: null,
                    bandwidth: 1000,
                    adaptationIndex: 0,
                    timescale: 1,
                    availabilityStartTime: 0,
                    availabilityEndTime: Infinity,
                    availabilityTimeComplete: true,
                    wallStartTime: 0,
                    replacementNumber: 0,
                    replacementTime: 0,
                    representation: {
                        id: 'rep0',
                        bandwidth: 1000,
                        adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                        mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
                    },
                    isInitializationRequest: () => false,
                },
                response: new ArrayBuffer(8),
                error: null,
            }, { streamId: 'stream-1' });

            expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
            expect(mediaPartialSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(setQualitySpy.calledOnceWith(false)).to.be.true; // jshint ignore:line

            eventBus.off(Events.MEDIA_FRAGMENT_LOADED, mediaLoadedSpy, {});
            eventBus.off(Events.MEDIA_FRAGMENT_PARTIAL, mediaPartialSpy, {});
        });
    });

    // dash.js loads a multi-period presentation's next period while the one before it plays. That period's
    // responses belong to a stream that is not the active one, and its scheduler is the one to re-arm: the playing
    // period's has finished buffering, and re-armed in its place, it leaves the next period without a request.
    describe('a period loading while an earlier one plays', function () {
        let handler, eventBus, settings, playing, loading;

        function streamProcessor() {
            const spies = {
                startScheduleTimer: sinon.spy(),
                setShouldCheckPlaybackQuality: sinon.spy(),
                setLastInitializedRepresentationId: sinon.spy(),
                onPaddingLoaded: sinon.spy(),
                appendUpgrade: sinon.stub().resolves(true)
            };
            spies.bufferController = { onPaddingLoaded: spies.onPaddingLoaded, appendUpgrade: spies.appendUpgrade };
            spies.processor = {
                getScheduleController: () => ({
                    startScheduleTimer: spies.startScheduleTimer,
                    setShouldCheckPlaybackQuality: spies.setShouldCheckPlaybackQuality,
                    setLastInitializedRepresentationId: spies.setLastInitializedRepresentationId
                }),
                getType: () => 'video',
                getBufferController: () => spies.bufferController
            };
            return spies;
        }

        function loadingRequest(overrides) {
            return Object.assign({
                full: false, padding: true, demoted: true, buffer: false, trail: false, index: 0, mediaType: 'video',
                quality: 0, duration: 2, startTime: 12, mediaStartTime: 0, originalRange: null, range: '0-3',
                bandwidth: 1000, adaptationIndex: 0, timescale: 1, availabilityStartTime: 0,
                availabilityEndTime: Infinity, availabilityTimeComplete: true, wallStartTime: 0,
                replacementNumber: 0, replacementTime: 0,
                representation: {
                    id: 'rep0', bandwidth: 1000, segmentDuration: 2,
                    adaptation: { index: 0, period: { index: 1, start: 12, duration: 12 } },
                    mediaInfo: { type: 'video', streamInfo: { id: 'stream-2' } }
                },
                isInitializationRequest: () => false
            }, overrides || {});
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            playing = streamProcessor();
            loading = streamProcessor();
            const streams = {
                'stream-1': { getStreamProcessors: () => [playing.processor] },
                'stream-2': { getStreamProcessors: () => [loading.processor] }
            };
            handler = DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock({
                    getActiveStreamProcessors: () => [playing.processor],
                    getStreamById: (id) => streams[id] || null
                }),
                mediaPlayer: mediaPlayerMock(context)
            });
            handler.registerEvents();
        });

        afterEach(function () {
            handler.reset();
        });

        it('a partial response re-arms the loading period\'s scheduler', function () {
            eventBus.trigger(Events.MEDIA_FRAGMENT_PARTIAL,
                { index: 0, suppress: false, representation: {}, quality: 0, byteLength: 100, trail: false,
                    buffer: false },
                { streamId: 'stream-2', mediaType: 'video' }
            );
            expect(loading.startScheduleTimer.calledOnce).to.be.true; // jshint ignore:line
            expect(playing.startScheduleTimer.called).to.be.false; // jshint ignore:line
        });

        it('a padding response re-arms the loading period\'s scheduler and goes to its buffer controller', function () {
            eventBus.trigger(Events.PADDING_LOADED,
                { index: 0, suppress: false, representation: { segmentDuration: 4 }, quality: 0, byteLength: 100,
                    trail: false, buffer: false, bufferFlag: false },
                { streamId: 'stream-2', mediaType: 'video' }
            );
            expect(loading.startScheduleTimer.calledOnce).to.be.true; // jshint ignore:line
            expect(loading.onPaddingLoaded.calledOnce).to.be.true; // jshint ignore:line
            expect(playing.startScheduleTimer.called).to.be.false; // jshint ignore:line
            expect(playing.onPaddingLoaded.called).to.be.false; // jshint ignore:line
        });

        it('an init response re-arms the loading period\'s scheduler and records its init there', function () {
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                sender: { context: 'test' },
                request: {
                    full: true, buffer: true, padding: false, trail: false, index: NaN, mediaType: 'video',
                    quality: 0, duration: 0, startTime: 12, mediaStartTime: 0, originalRange: null, range: null,
                    bandwidth: 1000, adaptationIndex: 0, timescale: 1, availabilityStartTime: 0,
                    availabilityEndTime: Infinity, availabilityTimeComplete: true, wallStartTime: 0,
                    replacementNumber: 0, replacementTime: 0,
                    representation: {
                        id: 'rep0',
                        bandwidth: 1000,
                        adaptation: { index: 0, period: { index: 1, start: 12, duration: 12 } },
                        mediaInfo: { type: 'video', streamInfo: { id: 'stream-2' } }
                    },
                    isInitializationRequest: () => true
                },
                response: new ArrayBuffer(8),
                error: null
            }, { streamId: 'stream-2' });

            expect(loading.startScheduleTimer.calledOnceWith(0)).to.be.true; // jshint ignore:line
            expect(loading.setLastInitializedRepresentationId.calledOnceWith('rep0')).to.be.true; // jshint ignore:line
            expect(playing.startScheduleTimer.called).to.be.false; // jshint ignore:line
            expect(playing.setLastInitializedRepresentationId.called).to.be.false; // jshint ignore:line
        });

        it('a segment of the loading period fetched again goes to that period\'s buffer controller', function () {
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                sender: { context: 'test' }, request: loadingRequest(), response: new Uint8Array([1, 2, 3, 4]).buffer,
                error: null
            }, { streamId: 'stream-2' });
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                sender: { context: 'test' }, request: loadingRequest({ demotedFull: true, range: '4-5' }),
                response: new Uint8Array([5, 6]).buffer, error: null
            }, { streamId: 'stream-2' });

            expect(loading.appendUpgrade.calledOnce).to.be.true; // jshint ignore:line
            expect(playing.appendUpgrade.called).to.be.false; // jshint ignore:line
        });

        it('a media type\'s buffer controller asked for with a stream is that stream\'s', function () {
            expect(handler.getBufferController('video', 'stream-2')).to.equal(loading.bufferController);
            expect(handler.getBufferController('video')).to.equal(playing.bufferController);
        });

        // dash.js's level metric is the one a stream last recorded, at its own appends and the element's timeupdate:
        // BOLA reads it at a segment's arrival (DodgeBolaRuleOverride).
        describe('refreshBufferLevel', function () {
            let sourceBuffer, mediaSource;

            beforeEach(function () {
                sourceBuffer = {};
                mediaSource = { readyState: 'open', sourceBuffers: [sourceBuffer] };
                [playing, loading].forEach((spies) => {
                    spies.bufferController.updateBufferLevel = sinon.spy();
                    spies.bufferController.getMediaSource = () => mediaSource;
                    spies.bufferController.getBuffer = () => ({ getBuffer: () => sourceBuffer });
                });
            });

            it('records the level of the media type\'s stream again', function () {
                handler.refreshBufferLevel('video');
                expect(playing.bufferController.updateBufferLevel.calledOnce).to.be.true; // jshint ignore:line
                expect(loading.bufferController.updateBufferLevel.called).to.be.false; // jshint ignore:line
            });

            it('records nothing where the stream\'s SourceBuffer is no longer attached to its MediaSource', function () {
                mediaSource.sourceBuffers = [];
                handler.refreshBufferLevel('video');
                mediaSource.sourceBuffers = [sourceBuffer];
                mediaSource.readyState = 'closed';
                handler.refreshBufferLevel('video');
                expect(playing.bufferController.updateBufferLevel.called).to.be.false; // jshint ignore:line
            });
        });

        // A response of a stream torn down since would otherwise act on the period that plays.
        it('a stream the stream controller does not know has no buffer controller, not the active one\'s', function () {
            expect(handler.getBufferController('video', 'stream-gone')).to.equal(null);
        });

        // Its buffer controller reports a level before the stream's first request, when its handler learns its plan.
        it('a representation of the loading period is defended before its stream has made a request', function () {
            handler.tryProcessExtendedManifest(JSON.stringify({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'rep0', period: 1, init: [{ range: '0-99' }],
                    data: [{ index: 0, range: '0-499', buffer: true }] }]
            }));
            const representation = (id, period) => ({ id, adaptation: { index: 0, period: { index: period } } });

            expect(handler.isDefendedRepresentation(representation('rep0', 1))).to.be.true; // jshint ignore:line
            expect(handler.isDefendedRepresentation(representation('rep0', 0))).to.be.false; // jshint ignore:line
            expect(handler.isDefendedRepresentation(representation('rep1', 1))).to.be.false; // jshint ignore:line
            expect(handler.isDefendedRepresentation(null)).to.be.false; // jshint ignore:line
        });
    });

    // Random walk scheduling. How the handler hands its events to the schedule override, and
    // which stream processor it hands them to. The override's own rules for the delay (its range,
    // the clamps on unusable settings) are tested in dodge.DodgeScheduleControllerOverride.js.
    describe('Scheduling a Dodge event through the schedule override', function () {
        let handler, eventBus, settings;

        // The real ScheduleController override, wired between the handler and
        // the timer spy exactly as registerExtensions() wires it at runtime.
        // Stubbing it out hides the delay the player actually applies: the
        // override enforces its own random-walk floor on every call, so a delay
        // measured at the handler's own call site is not the delay the request
        // waits for.
        function scheduleControllerWithOverride(timerSpy) {
            const parent = {
                _shouldClearScheduleTimer: sinon.stub().returns(false),
                startScheduleTimer: timerSpy,
            };
            const override = DodgeScheduleControllerOverride.call(
                { context, parent, factory: {} },
                {
                    dashHandler: { getIsTrailing: () => false, getIsDefended: () => true },
                    settings: Settings(context).getInstance(),
                }
            );
            return {
                startScheduleTimer: override.startScheduleTimer,
                setShouldCheckPlaybackQuality: sinon.spy(),
            };
        }

        function videoProcessor(timerSpy) {
            const sc = scheduleControllerWithOverride(timerSpy);
            return {
                getScheduleController: () => sc,
                getType: () => 'video',
                getBufferController: () => ({ onPaddingLoaded: sinon.spy() }),
            };
        }

        function makeHandler(streamProcessors) {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            handler = DodgeHandler(context).create({
                eventBus: eventBus,
                events: Events,
                settings: settings,
                streamController: streamControllerMock({ getActiveStreamProcessors: () => streamProcessors }),
                mediaPlayer: mediaPlayerMock(context)
            });
            handler.registerEvents();
        }

        afterEach(function () {
            handler.reset();
        });

        it('delay passed to startScheduleTimer is within [scheduleWaitBase, scheduleWaitBase + scheduleWaitRandom]', function () {
            const timerSpy = sinon.spy();
            makeHandler([videoProcessor(timerSpy)]);

            settings.update({ dodge: { scheduleWaitBase: 100, scheduleWaitRandom: 50 } });
            eventBus.trigger(Events.MEDIA_FRAGMENT_PARTIAL,
                { index: 0, suppress: false, representation: {}, quality: 0, byteLength: 100, trail: false,
                    buffer: false },
                { streamId: 'stream-1', mediaType: 'video' }
            );

            const delay = timerSpy.firstCall.args[0];
            expect(delay).to.be.at.least(100);
            expect(delay).to.be.at.most(150);
        });

        // The delay must come from one draw. The handler schedules every response's event
        // itself, a release's included (PACE-13); this one is a partial segment's.
        it('a partial segment event consumes exactly one random draw', function () {
            const timerSpy = sinon.spy();
            makeHandler([videoProcessor(timerSpy)]);
            settings.update({ dodge: { scheduleWaitBase: 100, scheduleWaitRandom: 50 } });

            const randomStub = sinon.stub(Math, 'random').returns(0.5);
            try {
                eventBus.trigger(Events.MEDIA_FRAGMENT_PARTIAL,
                    { index: 0, suppress: false, representation: {}, quality: 0, byteLength: 100, trail: false,
                        buffer: false },
                    { streamId: 'stream-1', mediaType: 'video' }
                );
            } finally {
                randomStub.restore();
            }

            expect(randomStub.callCount).to.equal(1);
        });

        it('the delay is the draw itself, not the larger of two draws', function () {
            const timerSpy = sinon.spy();
            makeHandler([videoProcessor(timerSpy)]);
            settings.update({ dodge: { scheduleWaitBase: 100, scheduleWaitRandom: 50 } });

            // First draw the bottom of the range, then the top. One draw lands
            // at the base; max-of-two lands at the ceiling.
            const randomStub = sinon.stub(Math, 'random');
            randomStub.onCall(0).returns(0);
            randomStub.onCall(1).returns(1);
            randomStub.returns(1);
            try {
                eventBus.trigger(Events.MEDIA_FRAGMENT_PARTIAL,
                    { index: 0, suppress: false, representation: {}, quality: 0, byteLength: 100, trail: false,
                        buffer: false },
                    { streamId: 'stream-1', mediaType: 'video' }
                );
            } finally {
                randomStub.restore();
            }

            expect(timerSpy.firstCall.args[0]).to.equal(100);
        });

        it('_schedule only targets the stream processor matching the event mediaType', function () {
            const timerSpy1 = sinon.spy();
            const timerSpy2 = sinon.spy();

            makeHandler([
                {
                    getScheduleController: () => ({
                        startScheduleTimer: timerSpy1, setShouldCheckPlaybackQuality: sinon.spy()
                    }),
                    getType: () => 'video',
                    getBufferController: () => ({ onPaddingLoaded: sinon.spy() }),
                },
                {
                    getScheduleController: () => ({
                        startScheduleTimer: timerSpy2, setShouldCheckPlaybackQuality: sinon.spy()
                    }),
                    getType: () => 'audio',
                    getBufferController: () => ({ onPaddingLoaded: sinon.spy() }),
                },
            ]);

            eventBus.trigger(Events.MEDIA_FRAGMENT_PARTIAL,
                { index: 0, suppress: false, representation: {}, quality: 0, byteLength: 100, trail: false,
                    buffer: false },
                { streamId: 'stream-1', mediaType: 'video' }
            );

            expect(timerSpy1.calledOnce).to.be.true; // jshint ignore:line
            expect(timerSpy2.called).to.be.false; // jshint ignore:line
        });

        it('setLastInitializedRepresentation routes to the ScheduleController of the named media type', function () {
            const videoSpy = sinon.spy();
            const audioSpy = sinon.spy();

            makeHandler([
                {
                    getScheduleController: () => ({
                        startScheduleTimer: sinon.spy(),
                        setShouldCheckPlaybackQuality: sinon.spy(),
                        setLastInitializedRepresentationId: videoSpy,
                    }),
                    getType: () => 'video',
                    getBufferController: () => ({ onPaddingLoaded: sinon.spy() }),
                },
                {
                    getScheduleController: () => ({
                        startScheduleTimer: sinon.spy(),
                        setShouldCheckPlaybackQuality: sinon.spy(),
                        setLastInitializedRepresentationId: audioSpy,
                    }),
                    getType: () => 'audio',
                    getBufferController: () => ({ onPaddingLoaded: sinon.spy() }),
                },
            ]);

            handler.setLastInitializedRepresentation('video', 'video_1000k');

            expect(videoSpy.calledOnceWith('video_1000k')).to.be.true; // jshint ignore:line
            expect(audioSpy.called).to.be.false; // jshint ignore:line
        });

        it('setLastInitializedRepresentation is a no-op for a media type with no stream processor', function () {
            const videoSpy = sinon.spy();

            makeHandler([
                {
                    getScheduleController: () => ({
                        startScheduleTimer: sinon.spy(),
                        setShouldCheckPlaybackQuality: sinon.spy(),
                        setLastInitializedRepresentationId: videoSpy,
                    }),
                    getType: () => 'video',
                    getBufferController: () => ({ onPaddingLoaded: sinon.spy() }),
                },
            ]);

            handler.setLastInitializedRepresentation('audio', 'audio_128k');

            expect(videoSpy.called).to.be.false; // jshint ignore:line
        });

        it('audio event targets audio SP, does not affect video SP', function () {
            const videoTimerSpy = sinon.spy();
            const audioTimerSpy = sinon.spy();
            const videoQualitySpy = sinon.spy();
            const audioQualitySpy = sinon.spy();

            makeHandler([
                {
                    getScheduleController: () => ({
                        startScheduleTimer: videoTimerSpy, setShouldCheckPlaybackQuality: videoQualitySpy
                    }),
                    getType: () => 'video',
                    getBufferController: () => ({ onPaddingLoaded: sinon.spy() }),
                },
                {
                    getScheduleController: () => ({
                        startScheduleTimer: audioTimerSpy, setShouldCheckPlaybackQuality: audioQualitySpy
                    }),
                    getType: () => 'audio',
                    getBufferController: () => ({ onPaddingLoaded: sinon.spy() }),
                },
            ]);

            eventBus.trigger(Events.MEDIA_FRAGMENT_PARTIAL,
                { index: 0, suppress: false, representation: {}, quality: 0, byteLength: 100, trail: false,
                    buffer: false },
                { streamId: 'stream-1', mediaType: 'audio' }
            );

            expect(audioTimerSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(audioQualitySpy.calledOnceWith(false)).to.be.true; // jshint ignore:line
            expect(videoTimerSpy.called).to.be.false; // jshint ignore:line
            expect(videoQualitySpy.called).to.be.false; // jshint ignore:line
        });

        it('padding event for video does not route to audio buffer controller', function () {
            const videoPaddingSpy = sinon.spy();
            const audioPaddingSpy = sinon.spy();

            makeHandler([
                {
                    getScheduleController: () => ({
                        startScheduleTimer: sinon.spy(), setShouldCheckPlaybackQuality: sinon.spy()
                    }),
                    getType: () => 'video',
                    getBufferController: () => ({ onPaddingLoaded: videoPaddingSpy }),
                },
                {
                    getScheduleController: () => ({
                        startScheduleTimer: sinon.spy(), setShouldCheckPlaybackQuality: sinon.spy()
                    }),
                    getType: () => 'audio',
                    getBufferController: () => ({ onPaddingLoaded: audioPaddingSpy }),
                },
            ]);

            eventBus.trigger(Events.PADDING_LOADED,
                { index: 0, suppress: false, representation: { segmentDuration: 4 }, quality: 0, byteLength: 100,
                    trail: true, buffer: true, bufferFlag: true },
                { streamId: 'stream-1', mediaType: 'video' }
            );

            expect(videoPaddingSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(audioPaddingSpy.called).to.be.false; // jshint ignore:line
        });
    });

    // isDodgeActive / isDodgeTrailing

    describe('isDodgeActive and isDodgeTrailing', function () {
        let handler;

        // A stream processor whose buffer controller and representation the handler sees as absent unless a test
        // gives them.
        function makeSP(defended, trailing) {
            return {
                getDashHandler: () => ({
                    getIsDefended: () => defended,
                    getIsTrailing: () => trailing,
                }),
                getBufferController: () => null,
                getRepresentation: () => null,
                getType: () => 'video',
            };
        }

        function createHandlerWithSPs(streamProcessors) {
            const eventBus = EventBus(context).getInstance();
            const settings = Settings(context).getInstance();
            return DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock({
                    getActiveStreamProcessors: () => streamProcessors,
                }),
                mediaPlayer: mediaPlayerMock(context)
            });
        }

        afterEach(function () {
            if (handler) { handler.reset(); handler = null; }
        });

        it('isDodgeActive returns false when no stream processors are active', function () {
            handler = createHandlerWithSPs([]);
            expect(handler.isDodgeActive()).to.be.false; // jshint ignore:line
        });

        it('isDodgeTrailing returns false when no stream processors are active', function () {
            handler = createHandlerWithSPs([]);
            expect(handler.isDodgeTrailing()).to.be.false; // jshint ignore:line
        });

        it('isDodgeActive returns false when no SP is defended', function () {
            handler = createHandlerWithSPs([makeSP(false, false)]);
            expect(handler.isDodgeActive()).to.be.false; // jshint ignore:line
        });

        it('isDodgeActive returns true when any SP is defended', function () {
            handler = createHandlerWithSPs([
                makeSP(false, false), // audio, not defended
                makeSP(true, false), // video, defended
            ]);
            expect(handler.isDodgeActive()).to.be.true; // jshint ignore:line
        });

        it('isDodgeTrailing returns false when no SP is trailing', function () {
            handler = createHandlerWithSPs([makeSP(true, false)]);
            expect(handler.isDodgeTrailing()).to.be.false; // jshint ignore:line
        });

        it('isDodgeTrailing returns true when any SP is trailing', function () {
            handler = createHandlerWithSPs([
                makeSP(false, false), // audio, not trailing
                makeSP(true, true), // video, trailing
            ]);
            expect(handler.isDodgeTrailing()).to.be.true; // jshint ignore:line
        });

        it('isDodgeTrailing stays true while a buffer controller still holds the trailing phase open', function () {
            // The handler's flag clears at the request of the last trailing
            // cycle; the buffer controller keeps the phase open until that
            // cycle's response arrives and completion is released.
            const sp = makeSP(true, false);
            sp.getBufferController = () => ({ isTrailingPhaseOpen: () => true });
            handler = createHandlerWithSPs([sp]);
            expect(handler.isDodgeTrailing()).to.be.true; // jshint ignore:line
        });

        // A stream's end waits for the end of the plan (END-12), and so do dash.js's own end of playback (END-11)
        // and its jump to the stream's end (END-10), for a member with no trailing padding too.
        it('holdsPlaybackEnd is true while a buffer controller holds its stream\'s end for the end of the plan, where isDodgeTrailing is not', function () {
            const sp = makeSP(true, false);
            sp.getBufferController = () => ({ isTrailingPhaseOpen: () => false, holdsStreamEnd: () => true });
            handler = createHandlerWithSPs([sp]);
            expect(handler.holdsPlaybackEnd()).to.be.true; // jshint ignore:line
            expect(handler.isDodgeTrailing()).to.be.false; // jshint ignore:line
        });

        it('holdsPlaybackEnd is true while a stream trails, and false once nothing holds the end', function () {
            let isOpen = true;
            const sp = makeSP(true, false);
            sp.getBufferController = () => ({ isTrailingPhaseOpen: () => isOpen, holdsStreamEnd: () => false });
            handler = createHandlerWithSPs([sp]);
            expect(handler.holdsPlaybackEnd()).to.be.true; // jshint ignore:line
            isOpen = false;
            expect(handler.holdsPlaybackEnd()).to.be.false; // jshint ignore:line
        });

        it('isDodgeTrailing is false once the buffer controller has closed the phase', function () {
            const sp = makeSP(true, false);
            sp.getBufferController = () => ({ isTrailingPhaseOpen: () => false });
            handler = createHandlerWithSPs([sp]);
            expect(handler.isDodgeTrailing()).to.be.false; // jshint ignore:line
        });

        // The buffer controller keeps the phase open after releasing the
        // completion, so a jump to the declared end cannot seek between the
        // release and end-of-stream. Once the stream has finished buffering,
        // end-of-stream has been signaled in the same task and that race is
        // over; a video track ending short needs the jump.
        it('isDodgeTrailing is false once the active stream has finished buffering', function () {
            const sp = makeSP(true, false);
            sp.getBufferController = () => ({ isTrailingPhaseOpen: () => true });
            sp.isBufferingCompleted = () => true;
            const eventBus = EventBus(context).getInstance();
            const settings = Settings(context).getInstance();
            handler = DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock({
                    getActiveStreamProcessors: () => [sp],
                    getActiveStream: () => ({ getStreamInfo: () => null, getHasFinishedBuffering: () => true })
                }),
                mediaPlayer: mediaPlayerMock(context)
            });
            expect(handler.isDodgeTrailing()).to.be.false; // jshint ignore:line
        });

        // dash.js leaves the active stream's finished buffering set through a seek back once it has finished, while the
        // seek has every buffer controller buffer again.
        it('isDodgeTrailing stays true after a seek back once the stream had finished buffering, while a stream trails again', function () {
            const sp = makeSP(true, true);
            sp.getBufferController = () => ({ isTrailingPhaseOpen: () => true });
            sp.isBufferingCompleted = () => false;
            handler = DodgeHandler(context).create({
                eventBus: EventBus(context).getInstance(),
                events: Events,
                settings: Settings(context).getInstance(),
                streamController: streamControllerMock({
                    getActiveStreamProcessors: () => [sp],
                    getActiveStream: () => ({ getStreamInfo: () => null, getHasFinishedBuffering: () => true })
                }),
                mediaPlayer: mediaPlayerMock(context)
            });
            expect(handler.isDodgeTrailing()).to.be.true; // jshint ignore:line
        });

        // dash.js leaves the active stream's finished buffering set through a seek back once playback has ended, and
        // the stream's end then waits for the end of the plan again: the buffer controllers answer for it.
        it('holdsPlaybackEnd follows the buffer controllers once the active stream has finished buffering', function () {
            let isHeld = true;
            const sp = makeSP(true, false);
            sp.getBufferController = () => ({ isTrailingPhaseOpen: () => true, holdsStreamEnd: () => isHeld });
            sp.isBufferingCompleted = () => true;
            handler = DodgeHandler(context).create({
                eventBus: EventBus(context).getInstance(),
                events: Events,
                settings: Settings(context).getInstance(),
                streamController: streamControllerMock({
                    getActiveStreamProcessors: () => [sp],
                    getActiveStream: () => ({ getStreamInfo: () => null, getHasFinishedBuffering: () => true })
                }),
                mediaPlayer: mediaPlayerMock(context)
            });
            expect(handler.holdsPlaybackEnd()).to.be.true; // jshint ignore:line
            isHeld = false;
            expect(handler.holdsPlaybackEnd()).to.be.false; // jshint ignore:line
        });

        // END-12. Once the element has been put at the end of its media at the end of the plan, dash.js's own end of
        // playback stays off until the element's `ended`, which raises PLAYBACK_ENDED: between the two, an element at
        // or past the period's end would have StreamController end playback itself, and PlaybackController seek it to
        // the period's end as a seek of the viewer's. For a second at most, after which dash.js's own end may act.
        describe('the element put at the end of the plan', function () {
            let clock;

            beforeEach(function () {
                clock = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date'] });
                handler = createHandlerWithSPs([]);
                handler.registerEvents();
            });

            afterEach(function () {
                clock.restore();
            });

            it('holdsPlaybackEnd stays true until the element ends', function () {
                expect(handler.holdsPlaybackEnd()).to.be.false; // jshint ignore:line
                handler.markPlaybackAtPlanEnd();
                expect(handler.holdsPlaybackEnd()).to.be.true; // jshint ignore:line
                EventBus(context).getInstance().trigger(MediaPlayerEvents.PLAYBACK_ENDED, { isLast: true });
                expect(handler.holdsPlaybackEnd()).to.be.false; // jshint ignore:line
                expect(handler.isPlaybackAtPlanEnd()).to.be.true; // jshint ignore:line
            });

            it('holdsPlaybackEnd stays true for a second at most', function () {
                handler.markPlaybackAtPlanEnd();
                clock.tick(999);
                expect(handler.holdsPlaybackEnd()).to.be.true; // jshint ignore:line
                clock.tick(2);
                expect(handler.holdsPlaybackEnd()).to.be.false; // jshint ignore:line
            });

            it('a seek of the viewer\'s takes it back', function () {
                handler.markPlaybackAtPlanEnd();
                EventBus(context).getInstance().trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 10 });
                expect(handler.isPlaybackAtPlanEnd()).to.be.false; // jshint ignore:line
                expect(handler.holdsPlaybackEnd()).to.be.false; // jshint ignore:line
            });

            it('reset() takes it back', function () {
                handler.markPlaybackAtPlanEnd();
                handler.reset();
                expect(handler.isPlaybackAtPlanEnd()).to.be.false; // jshint ignore:line
            });

            // A page that plays the next video at `ended` attaches it to the same player, which tears the streams down
            // without a reset: the mark goes with them, or the gap controller jumps no gap of the next source, whose
            // picture would stand at its first hole, until a seek of the viewer's.
            it('a source torn down takes it back', function () {
                handler.markPlaybackAtPlanEnd();
                EventBus(context).getInstance().trigger(Events.STREAM_TEARDOWN_COMPLETE);
                expect(handler.isPlaybackAtPlanEnd()).to.be.false; // jshint ignore:line
                expect(handler.holdsPlaybackEnd()).to.be.false; // jshint ignore:line
            });

            // StreamController's handler of a seek can have Stream fire STREAM_BUFFERING_COMPLETED in the same task (a
            // seek into the buffer, which completes it again), where the element is put at the end of the plan if the
            // playhead clock is still there. DodgeHandler hears the seek first, whenever it registered.
            it('a seek of the viewer\'s takes it back before dash.js\'s own handlers hear the seek', function () {
                const bus = EventBus(context).getInstance();
                const seen = [];
                const scope = {};
                const onSeeking = () => seen.push(handler.isPlaybackAtPlanEnd());
                handler.reset();
                bus.on(MediaPlayerEvents.PLAYBACK_SEEKING, onSeeking, scope);
                handler = createHandlerWithSPs([]);
                handler.registerEvents();
                handler.markPlaybackAtPlanEnd();
                bus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 10 });
                bus.off(MediaPlayerEvents.PLAYBACK_SEEKING, onSeeking, scope);
                expect(seen).to.deep.equal([false]);
            });

            // WebKitGTK's media backend took a seek that came after the media source had ended for a new start: no
            // `ended`, or `ended` with the position at 0 and the media played again. Put at the end first, with the
            // media source ended in the same task, the element ends where it is put in WebKitGTK, Chrome, and Firefox.
            describe('before StreamController ends the media source', function () {
                let bus, calls, bc, streamControllerScope;

                function onStreamControllerCompleted() {
                    calls.push('signalEndOfStream');
                }

                beforeEach(function () {
                    bus = EventBus(context).getInstance();
                    calls = [];
                    bc = {
                        isTrailingPhaseOpen: () => false,
                        holdsStreamEnd: () => false,
                        playToTheEnd: sinon.spy(() => calls.push('playToTheEnd'))
                    };
                    const sp = makeSP(true, false);
                    sp.getBufferController = () => bc;
                    handler.reset();
                    // StreamController registers its handler before Dodge registers its own.
                    streamControllerScope = {};
                    bus.on(Events.STREAM_BUFFERING_COMPLETED, onStreamControllerCompleted, streamControllerScope);
                    handler = createHandlerWithSPs([sp]);
                    handler.registerEvents();
                });

                afterEach(function () {
                    bus.off(Events.STREAM_BUFFERING_COMPLETED, onStreamControllerCompleted, streamControllerScope);
                });

                it('has the active stream\'s buffer controllers put the element at the end of the plan first', function () {
                    bus.trigger(Events.STREAM_BUFFERING_COMPLETED, { streamInfo: { id: 'p0', isLast: true } });
                    expect(calls).to.deep.equal(['playToTheEnd', 'signalEndOfStream']);
                });

                it('asks nothing where a period other than the last has finished buffering', function () {
                    bus.trigger(Events.STREAM_BUFFERING_COMPLETED, { streamInfo: { id: 'p0', isLast: false } });
                    expect(bc.playToTheEnd.called).to.be.false; // jshint ignore:line
                });

                it('asks nothing once reset', function () {
                    handler.reset();
                    bus.trigger(Events.STREAM_BUFFERING_COMPLETED, { streamInfo: { id: 'p0', isLast: true } });
                    expect(bc.playToTheEnd.called).to.be.false; // jshint ignore:line
                });
            });
        });

        // END-13. dash.js ends a period where its 200 ms check finds the real playhead past the period's end, which a
        // member's real playhead reaches by its own seeks across holes and stalls; a defended period other than the
        // last ends where the playhead clock gets to its end instead, at that moment.
        describe('the end of a period other than the last', function () {
            let timers, bus, streamInfo, isFinished, isCompleted, isDefended, isSwitching, ends;

            function createHandler() {
                const sp = makeSP(isDefended, false);
                sp.getBufferController = () => ({ isTrailingPhaseOpen: () => false, holdsStreamEnd: () => false });
                sp.isBufferingCompleted = () => isCompleted;
                handler = DodgeHandler(context).create({
                    eventBus: bus,
                    events: Events,
                    settings: Settings(context).getInstance(),
                    streamController: streamControllerMock({
                        getActiveStreamProcessors: () => [sp],
                        getActiveStream: () => ({
                            getStreamInfo: () => streamInfo,
                            getHasFinishedBuffering: () => isFinished
                        }),
                        getIsStreamSwitchInProgress: () => isSwitching
                    }),
                    mediaPlayer: mediaPlayerMock(context)
                });
                handler.registerEvents();
            }

            // Plays from 0 with every media type's media up to `endInSeconds`.
            function play(endInSeconds) {
                bus.trigger(MediaPlayerEvents.PLAYBACK_STARTED, { startTime: 0 });
                handler.getPlayheadClock().setEnd('video', endInSeconds);
                handler.getPlayheadClock().setEnd('audio', endInSeconds);
            }

            beforeEach(function () {
                timers = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
                bus = EventBus(context).getInstance();
                streamInfo = { id: 'p0', index: 0, start: 0, duration: 16.1, isLast: false };
                isFinished = true;
                isCompleted = true;
                isDefended = true;
                isSwitching = false;
                ends = [];
                bus.on(MediaPlayerEvents.PLAYBACK_ENDED, (e) => ends.push({ atInMs: Date.now() - 1700000000000, e }), this);
            });

            afterEach(function () {
                bus.reset();
                timers.restore();
            });

            it('holdsPlaybackEnd is true until the clock gets to the period\'s end, so dash.js\'s own check does not end it', function () {
                createHandler();
                play(40);
                timers.tick(10000);
                expect(handler.holdsPlaybackEnd()).to.be.true; // jshint ignore:line
            });

            it('ends the period with PLAYBACK_ENDED at the moment the clock gets to its end', function () {
                createHandler();
                play(40);
                timers.tick(10000);
                handler.holdsPlaybackEnd();
                timers.tick(6099);
                expect(ends).to.have.lengthOf(0);
                timers.tick(2);
                expect(ends).to.have.lengthOf(1);
                expect(ends[0].e.isLast).to.be.false; // jshint ignore:line
                expect(ends[0].atInMs).to.be.within(16100, 16101);
            });

            it('ends it once, however often holdsPlaybackEnd is asked', function () {
                createHandler();
                play(40);
                for (let t = 0; t < 20000; t += 200) {
                    handler.holdsPlaybackEnd();
                    timers.tick(200);
                }
                expect(ends).to.have.lengthOf(1);
            });

            it('ends it again where the clock gets to its end after a seek of the viewer\'s back into it', function () {
                createHandler();
                play(40);
                for (let t = 0; t < 17000; t += 200) {
                    handler.holdsPlaybackEnd();
                    timers.tick(200);
                }
                expect(ends).to.have.lengthOf(1);
                bus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 14 });
                handler.getPlayheadClock().getTime(Date.now() / 1000);
                handler.getPlayheadClock().setEnd('video', 40);
                handler.getPlayheadClock().setEnd('audio', 40);
                for (let t = 0; t < 3000; t += 200) {
                    handler.holdsPlaybackEnd();
                    timers.tick(200);
                }
                expect(ends).to.have.lengthOf(2);
            });

            it('a stream torn down forgets the period it ended', function () {
                createHandler();
                play(40);
                for (let t = 0; t < 17000; t += 200) {
                    handler.holdsPlaybackEnd();
                    timers.tick(200);
                }
                bus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
                play(40);
                for (let t = 0; t < 17000; t += 200) {
                    handler.holdsPlaybackEnd();
                    timers.tick(200);
                }
                expect(ends).to.have.lengthOf(2);
            });

            it('waits through a pause of the viewer\'s, and ends the period once the clock gets there after playback resumes', function () {
                createHandler();
                play(40);
                timers.tick(10000);
                handler.holdsPlaybackEnd();
                timers.tick(2000);
                bus.trigger(MediaPlayerEvents.PLAYBACK_PAUSED, { ended: false });
                timers.tick(10000);
                expect(ends).to.have.lengthOf(0);
                bus.trigger(MediaPlayerEvents.PLAYBACK_PLAYING, { playingTime: 5 });
                timers.tick(4099);
                expect(ends).to.have.lengthOf(0);
                timers.tick(2);
                expect(ends).to.have.lengthOf(1);
            });

            it('ends a period whose media ends short of its declared end where the clock stops at the media\'s end', function () {
                createHandler();
                play(15.9);
                timers.tick(10000);
                handler.holdsPlaybackEnd();
                timers.tick(5899);
                expect(ends).to.have.lengthOf(0);
                timers.tick(2);
                expect(ends).to.have.lengthOf(1);
            });

            it('waits after a seek of the viewer\'s until media past its target is reported', function () {
                createHandler();
                play(40);
                timers.tick(5000);
                bus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 15 });
                handler.holdsPlaybackEnd();
                timers.tick(5000);
                expect(ends).to.have.lengthOf(0);
                handler.getPlayheadClock().getTime(Date.now() / 1000);
                handler.getPlayheadClock().setEnd('video', 40);
                handler.getPlayheadClock().setEnd('audio', 40);
                timers.tick(1099);
                expect(ends).to.have.lengthOf(0);
                timers.tick(300);
                expect(ends).to.have.lengthOf(1);
            });

            // dash.js leaves the stream's finished buffering standing through a seek of the viewer's within the period,
            // which has every buffer controller buffer again (prepareForPlaybackSeek). Until they have, the clock stands
            // at the end of what is buffered whenever the rate falls short, which is not the end of the period's media.
            it('waits for the period to finish buffering again after a seek of the viewer\'s within it', function () {
                createHandler();
                play(40);
                timers.tick(5000);
                bus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 2 });
                isCompleted = false;
                handler.getPlayheadClock().getTime(Date.now() / 1000);
                handler.getPlayheadClock().setEnd('video', 6);
                handler.getPlayheadClock().setEnd('audio', 6);
                for (let t = 0; t < 10000; t += 200) {
                    handler.holdsPlaybackEnd();
                    timers.tick(200);
                }
                expect(ends).to.have.lengthOf(0);
                isCompleted = true;
                handler.getPlayheadClock().setEnd('video', 40);
                handler.getPlayheadClock().setEnd('audio', 40);
                for (let t = 0; t < 12000; t += 200) {
                    handler.holdsPlaybackEnd();
                    timers.tick(200);
                }
                expect(ends).to.have.lengthOf(1);
            });

            it('is not held, nor ended, before the period has finished buffering', function () {
                isFinished = false;
                createHandler();
                play(40);
                expect(handler.holdsPlaybackEnd()).to.be.false; // jshint ignore:line
                timers.tick(20000);
                expect(ends).to.have.lengthOf(0);
            });

            it('is not held, nor ended, before playback has started', function () {
                createHandler();
                expect(handler.holdsPlaybackEnd()).to.be.false; // jshint ignore:line
                timers.tick(20000);
                expect(ends).to.have.lengthOf(0);
            });

            it('leaves a period no defense covers to dash.js', function () {
                isDefended = false;
                createHandler();
                play(40);
                expect(handler.holdsPlaybackEnd()).to.be.false; // jshint ignore:line
                timers.tick(20000);
                expect(ends).to.have.lengthOf(0);
            });

            it('leaves the last period to the end of the plan (END-12)', function () {
                streamInfo.isLast = true;
                createHandler();
                play(40);
                expect(handler.holdsPlaybackEnd()).to.be.false; // jshint ignore:line
                timers.tick(20000);
                expect(ends).to.have.lengthOf(0);
            });

            it('does not end it while dash.js switches streams', function () {
                createHandler();
                play(40);
                isSwitching = true;
                handler.holdsPlaybackEnd();
                timers.tick(20000);
                expect(ends).to.have.lengthOf(0);
            });

            it('reset() stops the watch', function () {
                createHandler();
                play(40);
                timers.tick(10000);
                handler.holdsPlaybackEnd();
                handler.reset();
                timers.tick(10000);
                expect(ends).to.have.lengthOf(0);
            });

            // A jump of the gap controller up to the next period's media would show it before the period ends, at a
            // moment of the member's own; and a jump from before the active period into it is the buffer
            // controller's to make (playFromPeriodStart).
            describe('holdsGapJump', function () {

                it('holds a jump to the period\'s end or past it while the end waits for the clock', function () {
                    createHandler();
                    play(40);
                    timers.tick(5000);
                    expect(handler.holdsGapJump({ isToNextRange: true, toInSeconds: 16.1, fromInSeconds: 12 })).to.be.true; // jshint ignore:line
                    expect(handler.holdsGapJump({ isToNextRange: true, toInSeconds: 17, fromInSeconds: 12 })).to.be.true; // jshint ignore:line
                    expect(handler.holdsGapJump({ isToNextRange: true, toInSeconds: 13, fromInSeconds: 12 })).to.be.false; // jshint ignore:line
                });

                it('does not hold one before the period has finished buffering', function () {
                    isFinished = false;
                    createHandler();
                    play(40);
                    expect(handler.holdsGapJump({ isToNextRange: true, toInSeconds: 16.1, fromInSeconds: 12 })).to.be.false; // jshint ignore:line
                });

                it('holds a jump from before the active period, one after the first, into it', function () {
                    streamInfo = { id: 'p1', index: 1, start: 16.1, duration: 16.1, isLast: true };
                    createHandler();
                    play(40);
                    expect(handler.holdsGapJump({ isToNextRange: true, toInSeconds: 16.1, fromInSeconds: 12 })).to.be.true; // jshint ignore:line
                    expect(handler.holdsGapJump({ isToNextRange: true, toInSeconds: 16.2, fromInSeconds: 12 })).to.be.true; // jshint ignore:line
                    expect(handler.holdsGapJump({ isToNextRange: true, toInSeconds: 17, fromInSeconds: 16.5 })).to.be.false; // jshint ignore:line
                });

                it('holds none in a period no defense covers, or for a jump that goes nowhere in particular', function () {
                    isDefended = false;
                    createHandler();
                    play(40);
                    expect(handler.holdsGapJump({ isToNextRange: true, toInSeconds: 16.1, fromInSeconds: 12 })).to.be.false; // jshint ignore:line
                    handler.reset();
                    isDefended = true;
                    createHandler();
                    play(40);
                    expect(handler.holdsGapJump({ isToNextRange: false, toInSeconds: NaN, fromInSeconds: 12 })).to.be.false; // jshint ignore:line
                });
            });

            it('getElementBufferedRanges gives the element\'s buffered ranges, where every media type has media', function () {
                const buffered = { length: 1, start: () => 0, end: () => 23.9 };
                handler = DodgeHandler(context).create({
                    eventBus: bus,
                    events: Events,
                    settings: Settings(context).getInstance(),
                    streamController: streamControllerMock(),
                    mediaPlayer: mediaPlayerMock(context, { extend: () => {}, getVideoElement: () => ({ buffered }) })
                });
                expect(handler.getElementBufferedRanges()).to.equal(buffered);
            });

            // DodgeGapControllerOverride._shouldIgnoreSeekingState: a seek right before a hole, which Chrome may never
            // complete, is looked at by the gap controller.
            describe('isSeekingBeforeHole', function () {
                function seekingAt(currentTime, bounds) {
                    const buffered = { length: bounds.length, start: (i) => bounds[i][0], end: (i) => bounds[i][1] };
                    handler = DodgeHandler(context).create({
                        eventBus: bus,
                        events: Events,
                        settings: Settings(context).getInstance(),
                        streamController: streamControllerMock(),
                        mediaPlayer: mediaPlayerMock(context, { extend: () => {}, getVideoElement: () => ({ buffered, currentTime }) })
                    });
                    return handler.isSeekingBeforeHole();
                }

                it('is true where the media at the element ends within gaps.threshold and more follows', function () {
                    expect(seekingAt(48.05, [[44.1, 48.13], [48.33, 64]])).to.be.true; // jshint ignore:line
                });

                it('is true in a hole', function () {
                    expect(seekingAt(48.2, [[44.1, 48.13], [48.33, 64]])).to.be.true; // jshint ignore:line
                });

                it('is false where the media at the element runs on past gaps.threshold', function () {
                    expect(seekingAt(47.5, [[44.1, 48.13], [48.33, 64]])).to.be.false; // jshint ignore:line
                });

                it('is false where nothing follows the media at the element, or nothing is buffered from it on', function () {
                    expect(seekingAt(48.05, [[44.1, 48.13]])).to.be.false; // jshint ignore:line
                    expect(seekingAt(70, [[44.1, 48.13], [48.33, 64]])).to.be.false; // jshint ignore:line
                });
            });

            it('at a period switch, has every stream of the new period report its level, then one play from its start', function () {
                const calls = [];
                const bufferController = (type) => ({
                    isTrailingPhaseOpen: () => false,
                    holdsStreamEnd: () => false,
                    updateBufferLevel: () => calls.push(type + ':level'),
                    playFromPeriodStart: () => calls.push(type + ':play')
                });
                const video = makeSP(true, false);
                video.getBufferController = () => bufferController('video');
                const audio = makeSP(true, false);
                audio.getBufferController = () => bufferController('audio');
                handler = DodgeHandler(context).create({
                    eventBus: bus,
                    events: Events,
                    settings: Settings(context).getInstance(),
                    streamController: streamControllerMock({
                        getActiveStreamProcessors: () => [video, audio],
                        getActiveStream: () => ({ getStreamInfo: () => streamInfo, getHasFinishedBuffering: () => false })
                    }),
                    mediaPlayer: mediaPlayerMock(context)
                });
                handler.registerEvents();
                bus.trigger(MediaPlayerEvents.PERIOD_SWITCH_COMPLETED, { toStreamInfo: streamInfo });
                expect(calls).to.deep.equal(['video:level', 'audio:level', 'video:play']);
            });

            // A player keeps its event bus across sources. A handler left listening would play the next source's
            // second period from its start a second time, at once, skipping what each member buffered before it.
            it('stops listening for period switches at its reset', function () {
                const calls = [];
                const video = makeSP(true, false);
                video.getBufferController = () => ({
                    isTrailingPhaseOpen: () => false,
                    holdsStreamEnd: () => false,
                    updateBufferLevel: () => calls.push('level'),
                    playFromPeriodStart: () => calls.push('play')
                });
                handler = DodgeHandler(context).create({
                    eventBus: bus,
                    events: Events,
                    settings: Settings(context).getInstance(),
                    streamController: streamControllerMock({
                        getActiveStreamProcessors: () => [video],
                        getActiveStream: () => ({ getStreamInfo: () => streamInfo, getHasFinishedBuffering: () => false })
                    }),
                    mediaPlayer: mediaPlayerMock(context)
                });
                handler.registerEvents();
                handler.reset();
                bus.trigger(MediaPlayerEvents.PERIOD_SWITCH_COMPLETED, { toStreamInfo: streamInfo });
                expect(calls).to.deep.equal([]);
            });

            // A period that was not loaded ahead (a seek of the viewer's cancels the loading) begins to play before
            // its streams' first requests, and a stream's handler learns that it is defended only at its first request.
            // Left to it, a member whose earlier period is shorter than its set's stood at the end of that period's
            // media for good: the gap controller's jump into the period waits for this (holdsGapJump).
            describe('a period that begins to play before its streams\' first requests', function () {
                let calls;

                function bufferController(type) {
                    return {
                        isTrailingPhaseOpen: () => false,
                        holdsStreamEnd: () => false,
                        updateBufferLevel: () => calls.push(type + ':level'),
                        playFromPeriodStart: () => calls.push(type + ':play')
                    };
                }

                function streamProcessor(type, representationId) {
                    const sp = makeSP(false, false);
                    sp.getRepresentation = () => ({ id: representationId, adaptation: { index: 0, period: { index: 1 } } });
                    sp.getBufferController = () => bufferController(type);
                    return sp;
                }

                function switchTo(streamProcessors) {
                    handler = DodgeHandler(context).create({
                        eventBus: bus,
                        events: Events,
                        settings: Settings(context).getInstance(),
                        streamController: streamControllerMock({
                            getActiveStreamProcessors: () => streamProcessors,
                            getActiveStream: () => ({ getStreamInfo: () => streamInfo, getHasFinishedBuffering: () => false })
                        }),
                        mediaPlayer: mediaPlayerMock(context)
                    });
                    handler.registerEvents();
                    handler.tryProcessExtendedManifest(JSON.stringify({
                        start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                        streams: [{ label: 'video0', period: 1, init: [{ range: '0-99' }],
                            data: [{ index: 0, range: '0-499', buffer: true }] }]
                    }));
                    bus.trigger(MediaPlayerEvents.PERIOD_SWITCH_COMPLETED, { toStreamInfo: streamInfo });
                }

                beforeEach(function () {
                    calls = [];
                });

                it('has its defended streams report their levels and one play from its start, from the representations their stream processors selected', function () {
                    switchTo([streamProcessor('video', 'video0')]);
                    expect(calls).to.deep.equal(['video:level', 'video:play']);
                });

                // strictMode false lets a source play a representation no defense covers beside defended ones.
                it('has a defended stream play from its start, not one no defense covers', function () {
                    switchTo([streamProcessor('audio', 'audio0'), streamProcessor('video', 'video0')]);
                    expect(calls).to.deep.equal(['video:level', 'video:play']);
                });

                it('does nothing where no stream of the period is defended', function () {
                    switchTo([streamProcessor('audio', 'audio0')]);
                    expect(calls).to.deep.equal([]);
                });
            });
        });

        it('isDodgeActive returns false when streamController is null', function () {
            const eventBus = EventBus(context).getInstance();
            const settings = Settings(context).getInstance();
            handler = DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context)
            });
            expect(handler.isDodgeActive()).to.be.false; // jshint ignore:line
            expect(handler.isDodgeTrailing()).to.be.false; // jshint ignore:line
        });
    });

    // Progressive append / finalize delegation to DefenseRegistry

    describe('progressive append and finalize delegation', function () {

        function makeProgressiveManifest(data) {
            return {
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'video_1000k',
                    progressive: true,
                    init: [{ range: '0-855' }],
                    data: data
                }]
            };
        }

        function loadProgressive(data) {
            dodgeHandler.tryProcessExtendedManifest(JSON.stringify(makeProgressiveManifest(data)));
            return DefenseRegistry(context).getInstance();
        }

        it('appendDataCycles appends a self-contained batch and returns true', function () {
            const registry = loadProgressive([{ index: 0, range: '0-100', buffer: true }]);
            expect(registry.getDefendedStreamInfo('video_1000k', null).data.length).to.equal(1);

            const ok = dodgeHandler.appendDataCycles('video_1000k', null, [{ index: 1, range: '0-100', buffer: true }]);
            expect(ok).to.be.true; // jshint ignore:line
            expect(registry.getDefendedStreamInfo('video_1000k', null).data.length).to.equal(2);
        });

        it('appendDataCycles returns false for an unknown label', function () {
            loadProgressive([{ index: 0, range: '0-100', buffer: true }]);
            expect(dodgeHandler.appendDataCycles('nonexistent', null, [{ index: 1, range: '0-100', buffer: true }])).to.be.false; // jshint ignore:line
        });

        it('appendDataCycles returns false for a non-progressive stream', function () {
            // makeValidManifest has no progressive flag
            dodgeHandler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()));
            expect(dodgeHandler.appendDataCycles('video_1000k', null, [{ index: 1, range: '0-100', buffer: true }])).to.be.false; // jshint ignore:line
        });

        it('finalizeStream clears the progressive flag and returns true', function () {
            const registry = loadProgressive([{ index: 0, range: '0-100', buffer: true }]);
            expect(registry.getDefendedStreamInfo('video_1000k', null).progressive).to.be.true; // jshint ignore:line

            expect(dodgeHandler.finalizeStream('video_1000k', null)).to.be.true; // jshint ignore:line
            expect(registry.getDefendedStreamInfo('video_1000k', null).progressive).to.be.false; // jshint ignore:line
        });

        it('finalizeStream appends trailing padding cycles', function () {
            const registry = loadProgressive([{ index: 0, range: '0-100', buffer: true }]);
            expect(dodgeHandler.finalizeStream('video_1000k', null, [{ index: 5, range: '0-100', padding: true }])).to.be.true; // jshint ignore:line
            expect(registry.getDefendedStreamInfo('video_1000k', null).data.length).to.equal(2);
        });

        it('appendDataCycles returns false after finalizeStream', function () {
            loadProgressive([{ index: 0, range: '0-100', buffer: true }]);
            dodgeHandler.finalizeStream('video_1000k', null);
            expect(dodgeHandler.appendDataCycles('video_1000k', null, [{ index: 1, range: '0-100', buffer: true }])).to.be.false; // jshint ignore:line
        });
    });

    // DRM NEED_KEY interception (warn only)

    describe('DRM NEED_KEY interception', function () {

        let eventBus, settings, logMessages, testListener;

        beforeEach(function () {
            context = createDodgeContext();
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ debug: { dispatchEvent: true, logLevel: Debug.LOG_LEVEL_WARNING } });
            Debug(context).getInstance({ settings: settings });
            testListener = {};
            logMessages = [];
            eventBus.on(Events.LOG, (e) => { logMessages.push(e); }, testListener);
            if (!Events.NEED_KEY) {
                Events.NEED_KEY = 'needkey';
            }
            if (!Events.KEY_SESSION_CREATED) {
                Events.KEY_SESSION_CREATED = 'public_keySessionCreated';
            }
        });

        function createDodgeHandler(strictMode) {
            if (strictMode !== undefined) {
                settings.update({ dodge: { strictMode: strictMode } });
            }
            const handler = DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
            handler.registerEvents();
            return handler;
        }

        it('does not fire ERROR on NEED_KEY during defended playback', function () {
            const handler = createDodgeHandler('representation');
            handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');

            let errorFired = false;
            eventBus.on(Events.ERROR, function () {
                errorFired = true;
            }, this);

            eventBus.trigger(Events.NEED_KEY, { key: {} });
            expect(errorFired).to.be.false; // jshint ignore:line
            expect(logMessages.some(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('DRM key request'))).to.be.true; // jshint ignore:line
            handler.reset();
        });

        it('no extended manifest loaded: ignores NEED_KEY', function () {
            const handler = createDodgeHandler('representation');

            let errorFired = false;
            eventBus.on(Events.ERROR, function () {
                errorFired = true;
            }, this);

            eventBus.trigger(Events.NEED_KEY, { key: {} });
            expect(errorFired).to.be.false; // jshint ignore:line
            expect(logMessages.filter(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('DRM key request')).length).to.equal(0);
            handler.reset();
        });
    });

    // DRM key session detection (warn-only diagnostic)

    describe('DRM key session detection', function () {

        let eventBus, settings;

        beforeEach(function () {
            context = createDodgeContext();
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            if (!Events.KEY_SESSION_CREATED) {
                Events.KEY_SESSION_CREATED = 'public_keySessionCreated';
            }
        });

        function createDodgeHandler(strictMode) {
            if (strictMode !== undefined) {
                settings.update({ dodge: { strictMode: strictMode } });
            }
            const handler = DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
            handler.registerEvents();
            return handler;
        }

        it('does not fire ERROR when key session created during defended playback (warn only)', function () {
            const handler = createDodgeHandler('representation');
            handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');

            let errorFired = false;
            eventBus.on(Events.ERROR, function () {
                errorFired = true;
            }, this);

            eventBus.trigger(Events.KEY_SESSION_CREATED, { data: {} });
            expect(errorFired).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('no extended manifest loaded: ignores key session event', function () {
            const handler = createDodgeHandler('representation');

            let errorFired = false;
            eventBus.on(Events.ERROR, function () {
                errorFired = true;
            }, this);

            eventBus.trigger(Events.KEY_SESSION_CREATED, { data: {} });
            expect(errorFired).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('key session error events are ignored', function () {
            const handler = createDodgeHandler('representation');
            handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');

            let errorFired = false;
            eventBus.on(Events.ERROR, function () {
                errorFired = true;
            }, this);

            eventBus.trigger(Events.KEY_SESSION_CREATED, { data: null, error: { code: 113 } });
            expect(errorFired).to.be.false; // jshint ignore:line
            handler.reset();
        });
    });

    // DRM content detection in extended manifest


    // Thumbnail track detection in extended manifest


    // Content Steering detection in extended manifest


    // XLink detection in extended manifest


    // DVB Reporting detection in extended manifest


    // Non-fragmented text detection in extended manifest


    // CMCD warning in tryProcessExtendedManifest

    describe('CMCD warning in tryProcessExtendedManifest', function () {

        let eventBus, settings, logMessages, testListener;

        beforeEach(function () {
            context = createDodgeContext();
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ debug: { dispatchEvent: true, logLevel: Debug.LOG_LEVEL_WARNING } });
            Debug(context).getInstance({ settings: settings });
            testListener = {};
            logMessages = [];
            eventBus.on(Events.LOG, (e) => { logMessages.push(e); }, testListener);
        });

        function createDodgeHandler(strictMode, cmcdEnabled, cmcd) {
            if (strictMode !== undefined) {
                settings.update({ dodge: { strictMode: strictMode } });
            }
            if (cmcdEnabled !== undefined) {
                settings.update({ streaming: { cmcd: Object.assign({ enabled: cmcdEnabled }, cmcd || {}) } });
            }
            return DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
        }

        it('CMCD enabled with strict mode off: no CMCD warning', function () {
            const handler = createDodgeHandler(false, true);
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');
            expect(result).to.exist; // jshint ignore:line
            expect(logMessages.filter(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('CMCD')).length).to.equal(0);
            handler.reset();
        });

        it('CMCD enabled with strict mode representation: warns about CMCD', function () {
            const handler = createDodgeHandler('representation', true);
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');
            expect(result).to.exist; // jshint ignore:line
            expect(logMessages.some(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('CMCD'))).to.be.true; // jshint ignore:line
            handler.reset();
        });

        it('CMCD disabled: no warning', function () {
            const handler = createDodgeHandler('representation', false);
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');
            expect(result).to.exist; // jshint ignore:line
            expect(logMessages.filter(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('CMCD')).length).to.equal(0);
            handler.reset();
        });

        // dash.js leaves CMCD off when the setting names no request type it supports, whatever streaming.cmcd.enabled
        // says, so the setting alone is not what is in force.
        it('CMCD enabled but with no request type dash.js supports: no warning', function () {
            const handler = createDodgeHandler('representation', true, { includeInRequests: ['unsupported'] });
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');
            expect(result).to.exist; // jshint ignore:line
            expect(logMessages.filter(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('CMCD')).length).to.equal(0);
            handler.reset();
        });

        // Header mode puts CMCD in request headers, which make the browser send a CORS preflight before a cross-origin
        // request, a request the padding does not reach.
        it('CMCD in header mode under max: rejects the manifest', function () {
            const handler = createDodgeHandler('max', true, { mode: 'header' });
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');
            expect(result).to.be.false; // jshint ignore:line
            expect(logMessages.some(m => m.level === Debug.LOG_LEVEL_ERROR && m.message.includes('CMCD'))).to.be.true; // jshint ignore:line
            handler.reset();
        });

        it('CMCD in header mode under manifest: warns and still accepts', function () {
            const handler = createDodgeHandler('manifest', true, { mode: 'header' });
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');
            expect(result).to.exist; // jshint ignore:line
            expect(logMessages.some(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('CMCD'))).to.be.true; // jshint ignore:line
            handler.reset();
        });

        it('CMCD in query mode under max: warns and still accepts', function () {
            const handler = createDodgeHandler('max', true, { mode: 'query' });
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'test.exmfst.json');
            expect(result).to.exist; // jshint ignore:line
            expect(logMessages.some(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('CMCD'))).to.be.true; // jshint ignore:line
            handler.reset();
        });
    });

    // cacheInitSegments in tryProcessExtendedManifest. A defended stream's init segments reach
    // the wire as its init cycles, which StreamProcessor requests whatever dash.js has cached
    // (streaming.StreamProcessor.js), so the setting changes nothing a defended stream sends
    // and is not reported.

    describe('cacheInitSegments in tryProcessExtendedManifest', function () {

        const MULTI_REP_MPD = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period><AdaptationSet mimeType="video/mp4"><Representation id="video_500k" bandwidth="500000"/><Representation id="video_1000k" bandwidth="1000000"/></AdaptationSet></Period></MPD>';
        const SINGLE_REP_MPD = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period><AdaptationSet mimeType="video/mp4"><Representation id="video_1000k" bandwidth="1000000"/></AdaptationSet></Period></MPD>';

        function makeManifest(mpd) {
            return { start: { mpd, base_uri: 'https://example.com/' },
                streams: [{ label: 'video_1000k', init: [{ range: '0-855' }], data: [{ index: 0, buffer: true }] }] };
        }

        let eventBus, settings, logMessages, testListener;

        beforeEach(function () {
            context = createDodgeContext();
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ debug: { dispatchEvent: true, logLevel: Debug.LOG_LEVEL_WARNING } });
            Debug(context).getInstance({ settings: settings });
            testListener = {};
            logMessages = [];
            eventBus.on(Events.LOG, (e) => { logMessages.push(e); }, testListener);
        });

        function createDodgeHandler(cacheInitSegments, strictMode) {
            settings.update({ streaming: { cacheInitSegments }, dodge: { strictMode } });
            return DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
        }

        function hasCacheWarn() {
            return logMessages.some(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('cacheInitSegments'));
        }

        it('cacheInitSegments enabled, multiple representations, strict: no warning', function () {
            const handler = createDodgeHandler(true, 'representation');
            handler.tryProcessExtendedManifest(JSON.stringify(makeManifest(MULTI_REP_MPD)), 'test.exmfst.json');
            expect(hasCacheWarn()).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('cacheInitSegments enabled, strict max: no warning', function () {
            const handler = createDodgeHandler(true, 'max');
            handler.tryProcessExtendedManifest(JSON.stringify(makeManifest(SINGLE_REP_MPD)), 'test.exmfst.json');
            expect(hasCacheWarn()).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('cacheInitSegments disabled, multiple representations: no warning', function () {
            const handler = createDodgeHandler(false, 'representation');
            handler.tryProcessExtendedManifest(JSON.stringify(makeManifest(MULTI_REP_MPD)), 'test.exmfst.json');
            expect(hasCacheWarn()).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('strictMode off: no warning even with cache enabled', function () {
            const handler = createDodgeHandler(true, false);
            handler.tryProcessExtendedManifest(JSON.stringify(makeManifest(MULTI_REP_MPD)), 'test.exmfst.json');
            expect(hasCacheWarn()).to.be.false; // jshint ignore:line
            handler.reset();
        });
    });

    // The long-form rule does not apply to a defended stream (streaming.controllers.ScheduleController.js), so
    // there is nothing to report.
    describe('long-form buffer target in tryProcessExtendedManifest', function () {

        const MPD = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period><AdaptationSet mimeType="video/mp4"><Representation id="video_1000k" bandwidth="1000000"/></AdaptationSet></Period></MPD>';

        function makeManifest() {
            return { start: { mpd: MPD, base_uri: 'https://example.com/' },
                streams: [{ label: 'video_1000k', init: [{ range: '0-855' }], data: [{ index: 0, buffer: true }] }] };
        }

        let eventBus, settings, logMessages, testListener;

        beforeEach(function () {
            context = createDodgeContext();
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ debug: { dispatchEvent: true, logLevel: Debug.LOG_LEVEL_WARNING } });
            Debug(context).getInstance({ settings: settings });
            testListener = {};
            logMessages = [];
            eventBus.on(Events.LOG, (e) => { logMessages.push(e); }, testListener);
        });

        function load(buffer, strictMode) {
            settings.update({ streaming: { buffer }, dodge: { strictMode } });
            const handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
            handler.tryProcessExtendedManifest(JSON.stringify(makeManifest()), 'test.exmfst.json');
            handler.reset();
            return logMessages.some(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('longFormContentDurationThreshold'));
        }

        it('the dash.js defaults, strict: no warning', function () {
            expect(load({}, 'representation')).to.be.false; // jshint ignore:line
        });

        it('the dash.js defaults, strict max: no warning', function () {
            expect(load({}, 'max')).to.be.false; // jshint ignore:line
        });

        it('threshold set to Infinity: no warning', function () {
            expect(load({ longFormContentDurationThreshold: Infinity }, 'representation')).to.be.false; // jshint ignore:line
        });

        it('long-form target equal to the top-quality target: no warning', function () {
            expect(load({ bufferTimeAtTopQualityLongForm: 30, bufferTimeAtTopQuality: 30 }, 'representation')).to.be.false; // jshint ignore:line
        });

        it('strictMode off: no warning', function () {
            expect(load({}, false)).to.be.false; // jshint ignore:line
        });
    });

    describe('synthetic stalls for defended playback in tryProcessExtendedManifest', function () {

        const MPD = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period><AdaptationSet mimeType="video/mp4"><Representation id="video_1000k" bandwidth="1000000"/></AdaptationSet></Period></MPD>';

        function makeManifest() {
            return { start: { mpd: MPD, base_uri: 'https://example.com/' },
                streams: [{ label: 'video_1000k', init: [{ range: '0-855' }], data: [{ index: 0, buffer: true }] }] };
        }

        let eventBus, settings, logMessages, testListener, enabledInForce;

        beforeEach(function () {
            context = createDodgeContext();
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ debug: { dispatchEvent: true, logLevel: Debug.LOG_LEVEL_WARNING } });
            Debug(context).getInstance({ settings: settings });
            testListener = {};
            logMessages = [];
            eventBus.on(Events.LOG, (e) => { logMessages.push(e); }, testListener);
        });

        afterEach(function () {
            eventBus.off(Events.LOG, null, testListener);
            settings.reset();
        });

        function load(enabled, bytes) {
            settings.update({ streaming: { buffer: { syntheticStallEvents: { enabled } } } });
            const handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
            handler.tryProcessExtendedManifest(bytes || JSON.stringify(makeManifest()), 'test.exmfst.json');
            enabledInForce = settings.get().streaming.buffer.syntheticStallEvents.enabled;
            handler.reset();
            return logMessages.some(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('syntheticStallEvents'));
        }

        // The module's reset turns them off again (PLAY-3, 'ABR rules Dodge does not support').
        it('turns them on for a defended manifest, with a warning', function () {
            expect(load(false)).to.be.true; // jshint ignore:line
            expect(enabledInForce).to.be.true; // jshint ignore:line
        });

        it('says nothing when they are on already', function () {
            expect(load(true)).to.be.false; // jshint ignore:line
            expect(settings.get().streaming.buffer.syntheticStallEvents.enabled).to.be.true; // jshint ignore:line
        });

        it('leaves them as they are when the source is not an extended manifest', function () {
            expect(load(false, MPD)).to.be.false; // jshint ignore:line
            expect(settings.get().streaming.buffer.syntheticStallEvents.enabled).to.be.false; // jshint ignore:line
        });
    });

    // paddingLengthBase is the only request-side normalization Dodge has: with
    // it at 0, applyRequestPadding returns immediately and URL, Range header and
    // CMCD lengths all vary with the content being requested.

    // WIRE-8: with padding off every request's own length is on the wire, so every enforcing mode refuses the source.
    describe('paddingLengthBase refusal in tryProcessExtendedManifest', function () {

        const MPD = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period><AdaptationSet mimeType="video/mp4"><Representation id="video_1000k" bandwidth="1000000"/></AdaptationSet></Period></MPD>';

        function makeManifest() {
            return { start: { mpd: MPD, base_uri: 'https://example.com/' },
                streams: [{ label: 'video_1000k', init: [{ range: '0-855' }], data: [{ index: 0, buffer: true }] }] };
        }

        let eventBus, settings, logMessages, testListener;

        beforeEach(function () {
            context = createDodgeContext();
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ debug: { dispatchEvent: true, logLevel: Debug.LOG_LEVEL_WARNING } });
            Debug(context).getInstance({ settings: settings });
            testListener = {};
            logMessages = [];
            eventBus.on(Events.LOG, (e) => { logMessages.push(e); }, testListener);
        });

        function createDodgeHandler(paddingLengthBase, strictMode) {
            settings.update({ dodge: { paddingLengthBase, strictMode } });
            return DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
        }

        function hasPaddingWarn() {
            return logMessages.some(m => m.level === Debug.LOG_LEVEL_WARNING && m.message.includes('paddingLengthBase'));
        }

        function hasPaddingRefusal() {
            return logMessages.some(m => m.level === Debug.LOG_LEVEL_ERROR && m.message.includes('paddingLengthBase'));
        }

        it('paddingLengthBase 0 under representation: rejects the manifest', function () {
            const handler = createDodgeHandler(0, 'representation');
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeManifest()), 'test.exmfst.json');
            expect(result).to.be.false; // jshint ignore:line
            expect(hasPaddingRefusal()).to.be.true; // jshint ignore:line
            handler.reset();
        });

        it('paddingLengthBase 0 under manifest: rejects the manifest', function () {
            const handler = createDodgeHandler(0, 'manifest');
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeManifest()), 'test.exmfst.json');
            expect(result).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('paddingLengthBase 0 under max: rejects the manifest', function () {
            const handler = createDodgeHandler(0, 'max');
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeManifest()), 'test.exmfst.json');
            expect(result).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('negative paddingLengthBase is treated as disabled: rejects the manifest', function () {
            // applyRequestPadding clamps a negative value to 0, so it disables
            // padding just as surely as 0 does.
            const handler = createDodgeHandler(-1, 'representation');
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeManifest()), 'test.exmfst.json');
            expect(result).to.be.false; // jshint ignore:line
            expect(hasPaddingRefusal()).to.be.true; // jshint ignore:line
            handler.reset();
        });

        // A value that is not a usable number disables padding exactly as 0
        // does, but every comparison against it is false, so a raw `<= 0` gate
        // waves it through. The gate exists to catch "padding is off", so it
        // has to catch these too.
        it('non-numeric paddingLengthBase under max: rejects the manifest', function () {
            const handler = createDodgeHandler('abc', 'max');
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeManifest()), 'test.exmfst.json');
            expect(result).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('NaN paddingLengthBase under max: rejects the manifest', function () {
            const handler = createDodgeHandler(NaN, 'max');
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeManifest()), 'test.exmfst.json');
            expect(result).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('numeric string paddingLengthBase under max: rejects the manifest', function () {
            const handler = createDodgeHandler('1024', 'max');
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeManifest()), 'test.exmfst.json');
            expect(result).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('non-numeric paddingLengthBase under representation: rejects the manifest', function () {
            const handler = createDodgeHandler('abc', 'representation');
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeManifest()), 'test.exmfst.json');
            expect(result).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('paddingLengthBase set under max: accepted without warning', function () {
            const handler = createDodgeHandler(1024, 'max');
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeManifest()), 'test.exmfst.json');
            expect(result).to.exist; // jshint ignore:line
            expect(hasPaddingWarn() || hasPaddingRefusal()).to.be.false; // jshint ignore:line
            handler.reset();
        });

        it('strictMode off: no warning even with paddingLengthBase 0', function () {
            const handler = createDodgeHandler(0, false);
            const result = handler.tryProcessExtendedManifest(JSON.stringify(makeManifest()), 'test.exmfst.json');
            expect(result).to.exist; // jshint ignore:line
            expect(hasPaddingWarn() || hasPaddingRefusal()).to.be.false; // jshint ignore:line
            handler.reset();
        });
    });

    // BOLA keeps a state per stream from the segments it hears loaded. A defended stream is heard from its buffer
    // directives instead of its releases (SW-10): one report at each data buffer directive, trailing ones and ones that
    // release nothing included, at a position every member of a set shares, with the representation the stream plays.
    describe('buffer directive listeners, what BOLA hears', function () {
        let handler, eventBus, settings, heard, listener, loadedSpy, testListener;

        const home = {
            id: 'rep0', bandwidth: 1000, segmentDuration: 4,
            adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
            mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
        };
        const alternate = Object.assign({}, home, { id: 'rep_low', bandwidth: 500 });

        function makeRequest(overrides) {
            return Object.assign({
                full: true, padding: false, buffer: true, trail: false, trailingIndex: -1,
                index: 0, mediaType: 'video', type: 'MediaSegment', quality: 0,
                duration: 4, startTime: 0, mediaStartTime: 0,
                originalRange: null, range: null, bandwidth: 1000,
                adaptationIndex: 0, timescale: 1,
                availabilityStartTime: 0, availabilityEndTime: Infinity,
                availabilityTimeComplete: true, wallStartTime: 0,
                replacementNumber: 0, replacementTime: 0,
                representation: home,
                isInitializationRequest: () => false,
            }, overrides || {});
        }

        function respond(request) {
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                sender: { context: 'test' }, request, response: new ArrayBuffer(8), error: null
            }, { streamId: 'stream-1' });
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context)
            });
            handler.registerEvents();
            heard = [];
            listener = sinon.spy((e) => heard.push(e));
            handler.addBufferDirectiveListener(listener);
            testListener = {};
            loadedSpy = sinon.spy();
            eventBus.on(Events.MEDIA_FRAGMENT_LOADED, loadedSpy, testListener);
        });

        afterEach(function () {
            eventBus.off(Events.MEDIA_FRAGMENT_LOADED, loadedSpy, testListener);
            handler.reset();
        });

        it('a buffer directive that releases a segment is reported once, at that segment\'s position', function () {
            respond(makeRequest({ index: 2 }));

            expect(heard.length).to.equal(1);
            expect(heard[0]).to.deep.include({ streamId: 'stream-1', mediaType: 'video', start: 8, duration: 4 });
            expect(heard[0].representation).to.equal(home);
        });

        it('is reported before the segment is released', function () {
            respond(makeRequest({ index: 2 }));

            expect(listener.calledBefore(loadedSpy)).to.be.true; // jshint ignore:line
        });

        it('a segment fetched from another representation is reported with the home representation', function () {
            respond(makeRequest({ index: 1, representation: alternate, homeRepresentationId: 'rep0', homeRepresentation: home }));

            expect(heard.length).to.equal(1);
            expect(heard[0].representation).to.equal(home);
            expect(heard[0].start).to.equal(4);
        });

        it('a directive that releases several segments is reported once, at the last of them', function () {
            respond(makeRequest({ index: 1, buffer: false }));
            respond(makeRequest({ index: 2 }));

            expect(heard.length).to.equal(1);
            expect(heard[0].start).to.equal(8);
        });

        it('a trailing buffer directive is reported at its trailing index', function () {
            respond(makeRequest({ index: 2 }));
            respond(makeRequest({ index: 0, full: false, padding: true, trail: true, trailingIndex: 3 }));

            expect(heard.map((h) => h.start)).to.deep.equal([8, 12]);
        });

        // A resume's refetch: its buffer directives release nothing in any member.
        it('a buffer directive that releases nothing is reported at the last position reported', function () {
            respond(makeRequest({ index: 3 }));
            respond(makeRequest({ index: 1, full: false, padding: true }));

            expect(heard.map((h) => h.start)).to.deep.equal([12, 12]);
        });

        // dash.js's BOLA hears nothing until the first segment is appended, and resets at a seek of the viewer's.
        it('a buffer directive that releases nothing before any segment is released is not reported', function () {
            respond(makeRequest({ index: 1, full: false, padding: true }));

            expect(heard.length).to.equal(0);
        });

        it('after a seek of the viewer\'s, a buffer directive that releases nothing is not reported at the old position', function () {
            respond(makeRequest({ index: 30 }));
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 8 });
            respond(makeRequest({ index: 1, full: false, padding: true }));
            respond(makeRequest({ index: 2 }));

            expect(heard.map((h) => h.start)).to.deep.equal([120, 8]);
        });

        it('a response with no buffer directive, or an init response, is not reported', function () {
            respond(makeRequest({ index: 1, buffer: false }));
            respond(makeRequest({ index: NaN, type: 'InitializationSegment', isInitializationRequest: () => true }));

            expect(heard.length).to.equal(0);
        });

        it('a listener removed hears nothing more', function () {
            handler.removeBufferDirectiveListener(listener);
            respond(makeRequest({ index: 2 }));

            expect(heard.length).to.equal(0);
        });

        // A switch in a shorter member's trailing padding requests again trailing buffer directives the buffer
        // controller has credited, as a longer member at the same point of the plan requests again segments it has
        // released, whose directives release nothing. Told at their trailing indices, they reached BOLA and
        // InsufficientBufferRule's warm-up where the longer member's were told at the last position, or, after a
        // seek of the viewer's, not at all.
        describe('a trailing buffer directive the buffer controller has credited', function () {
            const credited = new Set();

            beforeEach(function () {
                handler.reset();
                credited.clear();
                const processor = {
                    getType: () => 'video',
                    getBufferController: () => ({ isTrailingIndexCredited: (index) => credited.has(index) }),
                    getScheduleController: () => ({ setShouldCheckPlaybackQuality: () => {}, startScheduleTimer: () => {} })
                };
                handler = DodgeHandler(context).create({
                    eventBus, events: Events, settings,
                    streamController: streamControllerMock({ getActiveStreamProcessors: () => [processor] }),
                    mediaPlayer: mediaPlayerMock(context)
                });
                handler.registerEvents();
                handler.addBufferDirectiveListener(listener);
            });

            function trailing(trailingIndex) {
                return makeRequest({ index: 0, full: false, padding: true, trail: true, trailingIndex });
            }

            it('is told at the last position told, as a refetch is', function () {
                respond(trailing(4));
                credited.add(3);
                credited.add(4);
                respond(trailing(3));

                expect(heard.map((h) => h.start)).to.deep.equal([16, 16]);
            });

            it('after a seek of the viewer\'s, is not told, as a refetch is not', function () {
                respond(trailing(4));
                credited.add(3);
                credited.add(4);
                eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 8 });
                respond(trailing(3));

                expect(heard.map((h) => h.start)).to.deep.equal([16]);
            });

            it('one not yet credited is told at its trailing index', function () {
                respond(trailing(4));
                credited.add(4);
                respond(trailing(5));

                expect(heard.map((h) => h.start)).to.deep.equal([16, 20]);
            });
        });
    });

    describe('_concatPartialSegments via _onFragmentLoadingCompleted', function () {
        let handler, eventBus, settings;
        let loadedSpy, testListener;

        function makeRequest(overrides) {
            return Object.assign({
                full: false, padding: false, buffer: false, trail: false,
                index: 0, mediaType: 'video', type: 'MediaSegment', quality: 0,
                duration: 4, startTime: 0, mediaStartTime: 0,
                originalRange: null, range: null, bandwidth: 1000,
                adaptationIndex: 0, timescale: 1,
                availabilityStartTime: 0, availabilityEndTime: Infinity,
                availabilityTimeComplete: true, wallStartTime: 0,
                replacementNumber: 0, replacementTime: 0,
                representation: {
                    id: 'rep0', bandwidth: 1000,
                    adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                    mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
                },
                isInitializationRequest: () => false,
            }, overrides || {});
        }

        function triggerFragmentLoaded(request, responseBytes) {
            const e = {
                sender: { context: 'test' },
                request,
                response: responseBytes || new ArrayBuffer(8),
                error: null,
            };
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, e, { streamId: 'stream-1' });
            return e;
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context)
            });
            handler.registerEvents();

            testListener = {};
            loadedSpy = sinon.spy();
            eventBus.on(Events.MEDIA_FRAGMENT_LOADED, loadedSpy, testListener);
        });

        afterEach(function () {
            eventBus.off(Events.MEDIA_FRAGMENT_LOADED, loadedSpy, testListener);
            handler.reset();
        });

        it('single piece without range info: assembles using 0 to byteLength - 1', function () {
            // A single full+buffer request with no range info: rangeEnd = 0 + byteLength - 1
            const bytes = new Uint8Array([10, 20, 30]).buffer;
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: null, originalRange: null }), bytes);

            expect(loadedSpy.calledOnce).to.be.true; // jshint ignore:line
            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(chunk.bytes.byteLength).to.equal(3);
            expect(Array.from(new Uint8Array(chunk.bytes))).to.deep.equal([10, 20, 30]);
        });

        // Vanilla dash.js sets chunk.bytes from the loader response, which is an
        // ArrayBuffer. Assembling into a Uint8Array instead is invisible to audio
        // and video, because SourceBuffer.appendBuffer() takes any BufferSource,
        // but TextSourceBuffer hands chunk.bytes straight to new DataView(bytes,
        // ...) and to ISOBoxer, and both reject a typed array outright.
        it('assembled bytes are an ArrayBuffer, the type the vanilla path produces', function () {
            const bytes = new Uint8Array([10, 20, 30]).buffer;
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: null, originalRange: null }), bytes);

            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(chunk.bytes).to.be.an.instanceof(ArrayBuffer);
        });

        it('assembled bytes can back a DataView, which is what the text path builds', function () {
            const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-3' }), bytes);

            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(() => new DataView(chunk.bytes, 0, chunk.bytes.byteLength)).to.not.throw();
        });

        it('multiple pieces with contiguous ranges: merged correctly', function () {
            // Piece 1: range 0-3 (4 bytes)
            const bytes1 = new Uint8Array([1, 2, 3, 4]).buffer;
            triggerFragmentLoaded(makeRequest({ full: false, buffer: false, range: '0-3' }), bytes1);

            // Piece 2: range 4-7 (4 bytes), full + buffer to trigger assembly
            const bytes2 = new Uint8Array([5, 6, 7, 8]).buffer;
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '4-7' }), bytes2);

            expect(loadedSpy.calledOnce).to.be.true; // jshint ignore:line
            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(chunk.bytes.byteLength).to.equal(8);
            expect(Array.from(new Uint8Array(chunk.bytes))).to.deep.equal([1, 2, 3, 4, 5, 6, 7, 8]);
        });

        it('multiple pieces with non-contiguous ranges: gap filled with zeros', function () {
            // Piece 1: range 0-1
            const bytes1 = new Uint8Array([10, 20]).buffer;
            triggerFragmentLoaded(makeRequest({ full: false, buffer: false, range: '0-1' }), bytes1);

            // Piece 2: range 4-5 (gap at 2-3)
            const bytes2 = new Uint8Array([50, 60]).buffer;
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '4-5' }), bytes2);

            expect(loadedSpy.calledOnce).to.be.true; // jshint ignore:line
            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(chunk.bytes.byteLength).to.equal(6);
            expect(Array.from(new Uint8Array(chunk.bytes))).to.deep.equal([10, 20, 0, 0, 50, 60]);
        });

        it('pieces placed by range offset regardless of insertion order', function () {
            // Insert range 4-7 first, then 0-3
            const bytes1 = new Uint8Array([5, 6, 7, 8]).buffer;
            triggerFragmentLoaded(makeRequest({ full: false, buffer: false, range: '4-7' }), bytes1);

            const bytes2 = new Uint8Array([1, 2, 3, 4]).buffer;
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-3' }), bytes2);

            expect(loadedSpy.calledOnce).to.be.true; // jshint ignore:line
            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(Array.from(new Uint8Array(chunk.bytes))).to.deep.equal([1, 2, 3, 4, 5, 6, 7, 8]);
        });

        it('NaN index matching for init segments', function () {
            const initLoadedSpy = sinon.spy();
            eventBus.on(Events.INIT_FRAGMENT_LOADED, initLoadedSpy, testListener);

            const bytes1 = new Uint8Array([0xAA, 0xBB]).buffer;
            triggerFragmentLoaded(makeRequest({
                full: false, buffer: false, range: '0-1',
                index: NaN, isInitializationRequest: () => true,
            }), bytes1);

            const bytes2 = new Uint8Array([0xCC, 0xDD]).buffer;
            triggerFragmentLoaded(makeRequest({
                full: true, buffer: true, range: '2-3',
                index: NaN, isInitializationRequest: () => true,
            }), bytes2);

            expect(initLoadedSpy.calledOnce).to.be.true; // jshint ignore:line
            const chunk = initLoadedSpy.firstCall.args[0].chunk;
            expect(chunk.bytes.byteLength).to.equal(4);
            expect(Array.from(new Uint8Array(chunk.bytes))).to.deep.equal([0xAA, 0xBB, 0xCC, 0xDD]);

            eventBus.off(Events.INIT_FRAGMENT_LOADED, initLoadedSpy, testListener);
        });

        // A padding init cycle after all non-padding ones is the designated
        // assembly point: it holds the release until after the padding, and
        // its own response is never accumulated, so only the earlier real
        // pieces are assembled.
        it('a padding cycle carrying full assembles the earlier real pieces and not its own bytes', function () {
            const initLoadedSpy = sinon.spy();
            eventBus.on(Events.INIT_FRAGMENT_LOADED, initLoadedSpy, testListener);

            const initCycle = { index: NaN, isInitializationRequest: () => true, type: 'InitializationSegment' };

            triggerFragmentLoaded(makeRequest(Object.assign({
                full: false, buffer: false, range: '0-1'
            }, initCycle)), new Uint8Array([0x11, 0x22]).buffer);

            triggerFragmentLoaded(makeRequest(Object.assign({
                full: false, buffer: false, range: '2-3'
            }, initCycle)), new Uint8Array([0x33, 0x44]).buffer);

            triggerFragmentLoaded(makeRequest(Object.assign({
                full: true, buffer: true, padding: true, range: '0-49'
            }, initCycle)), new Uint8Array(50).fill(0xAA).buffer);

            expect(initLoadedSpy.calledOnce).to.be.true; // jshint ignore:line
            const chunk = initLoadedSpy.firstCall.args[0].chunk;
            expect(Array.from(new Uint8Array(chunk.bytes))).to.deep.equal([0x11, 0x22, 0x33, 0x44]);
        });

        // SW-7: a segment the player already has, fetched again after a resume.
        describe('a refetched segment', function () {
            let bufferController, paddingSpy, paddingListener;

            beforeEach(function () {
                handler.reset();
                bufferController = { appendUpgrade: sinon.stub().resolves(true), onPaddingLoaded: sinon.stub() };
                const scheduleController = {
                    setShouldCheckPlaybackQuality: sinon.stub(), startScheduleTimer: sinon.stub()
                };
                handler = DodgeHandler(context).create({
                    eventBus, events: Events, settings,
                    streamController: streamControllerMock({ getActiveStreamProcessors: () => [{ getType: () => 'video',
                        getBufferController: () => bufferController,
                        getScheduleController: () => scheduleController }] }),
                    mediaPlayer: mediaPlayerMock(context)
                });
                handler.registerEvents();
                paddingListener = {};
                paddingSpy = sinon.spy();
                eventBus.on(Events.PADDING_LOADED, paddingSpy, paddingListener);
            });

            afterEach(function () {
                eventBus.off(Events.PADDING_LOADED, paddingSpy, paddingListener);
            });

            it('goes to the buffer controller whole once its last piece is in, and its responses stay padding', function () {
                const rep = { id: 'rep4', bandwidth: 4000000, adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                    mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } } };
                triggerFragmentLoaded(makeRequest({ padding: true, demoted: true, range: '0-3', representation: rep }), new Uint8Array([1, 2, 3, 4]).buffer);
                expect(bufferController.appendUpgrade.called).to.be.false; // jshint ignore:line
                triggerFragmentLoaded(makeRequest({ padding: true, demoted: true, demotedFull: true, range: '4-5', representation: rep }), new Uint8Array([5, 6]).buffer);
                expect(bufferController.appendUpgrade.calledOnce).to.be.true; // jshint ignore:line
                const chunk = bufferController.appendUpgrade.firstCall.args[0];
                expect(Array.from(new Uint8Array(chunk.bytes))).to.deep.equal([1, 2, 3, 4, 5, 6]);
                expect(chunk.index).to.equal(0);
                expect(chunk.representation).to.equal(rep);
                expect(paddingSpy.callCount).to.equal(2);
                expect(loadedSpy.called).to.be.false; // jshint ignore:line
            });

            it('is not passed on as an upgrade when its first bytes were never fetched again', function () {
                triggerFragmentLoaded(makeRequest({ padding: true, demoted: true, demotedFull: true, range: '4-5' }), new Uint8Array([5, 6]).buffer);
                expect(bufferController.appendUpgrade.called).to.be.false; // jshint ignore:line
            });

            it('is not passed on as an upgrade when it came from an alternate representation', function () {
                triggerFragmentLoaded(makeRequest({ padding: true, demoted: true, demotedFull: true, range: '0-1', homeRepresentationId: 'rep9' }), new Uint8Array([5, 6]).buffer);
                expect(bufferController.appendUpgrade.called).to.be.false; // jshint ignore:line
            });

            it('keeps a padding cycle out of it', function () {
                triggerFragmentLoaded(makeRequest({ padding: true, range: '0-1' }), new Uint8Array([9, 9]).buffer);
                triggerFragmentLoaded(makeRequest({ padding: true, demoted: true, demotedFull: true, range: '0-1' }), new Uint8Array([5, 6]).buffer);
                expect(Array.from(new Uint8Array(bufferController.appendUpgrade.firstCall.args[0].bytes)))
                    .to.deep.equal([5, 6]);
            });
        });

        it('a padding cycle response is not accumulated as a partial', function () {
            triggerFragmentLoaded(makeRequest({ full: false, buffer: false, padding: true, range: '0-3' }),
                new Uint8Array(4).buffer);
            expect(handler.getStreamStats('stream-1').partialSegments).to.equal(0);
        });

        it('unmatched pieces are not consumed: different mediaType is not assembled', function () {
            // Partial for audio
            triggerFragmentLoaded(makeRequest({
                full: false, buffer: false, range: '0-3', mediaType: 'audio',
                representation: {
                    id: 'rep0', bandwidth: 1000,
                    adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                    mediaInfo: { type: 'audio', streamInfo: { id: 'stream-1' } }
                },
            }), new Uint8Array([1, 2, 3, 4]).buffer);

            // Full+buffer for video should not pick up the audio partial
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-1' }), new Uint8Array([9, 10]).buffer);

            expect(loadedSpy.calledOnce).to.be.true; // jshint ignore:line
            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(chunk.bytes.byteLength).to.equal(2);
            expect(Array.from(new Uint8Array(chunk.bytes))).to.deep.equal([9, 10]);

            // The audio partial should still be in the queue
            expect(handler.getStreamStats('stream-1').partialSegments).to.equal(1);
        });

        it('originalRange is used when available, range overrides it', function () {
            // The code first parses originalRange, then range. The range values override.
            // originalRange: '100-199', range: '0-3' -> rangeStart = 0, rangeEnd = 3
            const bytes1 = new Uint8Array([1, 2, 3, 4]).buffer;
            triggerFragmentLoaded(makeRequest({
                full: false, buffer: false, originalRange: '100-199', range: '0-3',
            }), bytes1);

            const bytes2 = new Uint8Array([5, 6, 7, 8]).buffer;
            triggerFragmentLoaded(makeRequest({
                full: true, buffer: true, originalRange: '200-299', range: '4-7',
            }), bytes2);

            expect(loadedSpy.calledOnce).to.be.true; // jshint ignore:line
            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(chunk.bytes.byteLength).to.equal(8);
            expect(Array.from(new Uint8Array(chunk.bytes))).to.deep.equal([1, 2, 3, 4, 5, 6, 7, 8]);
        });

        it('matched pieces are removed from partialSegments array', function () {
            // Add two partials for index 0
            triggerFragmentLoaded(makeRequest({ full: false, buffer: false, index: 0, range: '0-3' }), new Uint8Array(4).buffer);
            triggerFragmentLoaded(makeRequest({ full: false, buffer: false, index: 0, range: '4-7' }), new Uint8Array(4).buffer);
            expect(handler.getStreamStats('stream-1').partialSegments).to.equal(2);

            // Assemble with full+buffer
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, index: 0, range: '8-11' }), new Uint8Array(4).buffer);
            expect(handler.getStreamStats('stream-1').partialSegments).to.equal(0);
        });
    });

    describe('Range-ignoring origin detection, _onFragmentLoadingCompleted', function () {
        let handler, eventBus, settings, loggerSpy;
        let loadedSpy, initLoadedSpy, partialSpy, testListener;

        function makeRequest(overrides) {
            return Object.assign({
                full: false, padding: false, buffer: false, trail: false,
                index: 0, mediaType: 'video', type: 'MediaSegment', quality: 0,
                duration: 4, startTime: 0, mediaStartTime: 0,
                originalRange: null, range: null, bandwidth: 1000,
                url: 'https://example.com/seg.m4s',
                representation: {
                    id: 'rep0', bandwidth: 1000,
                    adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                    mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
                },
                isInitializationRequest: () => false,
            }, overrides || {});
        }

        function triggerFragmentLoaded(request, byteCount) {
            const e = {
                sender: { context: 'test' },
                request,
                response: new Uint8Array(byteCount).fill(0x7f).buffer,
                error: null,
            };
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, e, { streamId: 'stream-1' });
            return e;
        }

        function rangeErrors() {
            return loggerSpy.error.getCalls().filter(
                c => c.args[0] && c.args[0].indexOf('Range header') !== -1
            );
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            loggerSpy = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
            };
            sinon.stub(Debug(context).getInstance(), 'getLogger').returns(loggerSpy);

            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context)
            });
            handler.registerEvents();

            testListener = {};
            loadedSpy = sinon.spy();
            initLoadedSpy = sinon.spy();
            partialSpy = sinon.spy();
            eventBus.on(Events.MEDIA_FRAGMENT_LOADED, loadedSpy, testListener);
            eventBus.on(Events.INIT_FRAGMENT_LOADED, initLoadedSpy, testListener);
            eventBus.on(Events.MEDIA_FRAGMENT_PARTIAL, partialSpy, testListener);
        });

        afterEach(function () {
            eventBus.off(Events.MEDIA_FRAGMENT_LOADED, loadedSpy, testListener);
            eventBus.off(Events.INIT_FRAGMENT_LOADED, initLoadedSpy, testListener);
            eventBus.off(Events.MEDIA_FRAGMENT_PARTIAL, partialSpy, testListener);
            handler.reset();
        });

        // An origin that ignores Range answers with the whole resource and a
        // 200, which HTTPLoader accepts as success. Assembling from it throws
        // out of an unguarded event handler, and, worse, means every cycle is
        // fetching the entire segment.

        it('a full request whose response exceeds its range does not throw', function () {
            expect(() => triggerFragmentLoaded(
                makeRequest({ full: true, buffer: true, range: '0-3' }), 5000
            )).to.not.throw();
        });

        it('a partial request whose response exceeds its range does not throw', function () {
            expect(() => triggerFragmentLoaded(
                makeRequest({ full: false, buffer: false, range: '0-3' }), 5000
            )).to.not.throw();
        });

        it('an over-length response fires no fragment loaded event', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-3' }), 5000);
            expect(loadedSpy.called).to.be.false; // jshint ignore:line
            expect(partialSpy.called).to.be.false; // jshint ignore:line
        });

        it('an over-length response logs an error naming the URL and both sizes', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-3' }), 5000);
            expect(rangeErrors().length).to.equal(1);
            const msg = rangeErrors()[0].args[0];
            expect(msg).to.include('https://example.com/seg.m4s');
            expect(msg).to.include('5000');
            expect(msg).to.include('4');
        });

        it('an over-length response stalls by nulling e.sender', function () {
            const e = triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-3' }), 5000);
            expect(e.sender).to.be.null; // jshint ignore:line
        });

        // Nulling e.sender is not enough on its own. StreamProcessor restarts the
        // schedule timer for text before it reads the error or the sender, and a
        // seek or PLAYBACK_STARTED restarts it for any media type, so the stall
        // has to be recorded the way a download failure records it (STALL-5).
        it('an over-length response records the stall for its stream and media type', function () {
            expect(handler.isStalled('stream-1', 'video')).to.be.false; // jshint ignore:line
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-3' }), 5000);
            expect(handler.isStalled('stream-1', 'video')).to.be.true; // jshint ignore:line
        });

        it('the stall from an over-length response is scoped to the media type that failed', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-3' }), 5000);
            expect(handler.isStalled('stream-1', 'audio')).to.be.false; // jshint ignore:line
            expect(handler.isStalled('stream-1', 'text')).to.be.false; // jshint ignore:line
        });

        it('a text response that exceeds its range records the stall like any other media type', function () {
            triggerFragmentLoaded(
                makeRequest({ full: true, buffer: true, range: '0-3', mediaType: 'text' }), 5000
            );
            expect(handler.isStalled('stream-1', 'text')).to.be.true; // jshint ignore:line
        });

        it('a response within its declared range records no stall', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-3' }), 4);
            expect(handler.isStalled('stream-1', 'video')).to.be.false; // jshint ignore:line
        });

        // The oversized body must not enter partialSegments: a later cycle at
        // the same index would otherwise assemble from it.
        it('an over-length response is not accumulated as a partial', function () {
            triggerFragmentLoaded(makeRequest({ full: false, buffer: false, range: '0-3' }), 5000);
            expect(handler.getStreamStats('stream-1').partialSegments).to.equal(0);
        });

        it('a response exactly matching the declared range is accepted', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-3' }), 4);
            expect(loadedSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(rangeErrors().length).to.equal(0);
        });

        // A range that runs past the end of the resource is answered with a short 206, which a well-behaved
        // origin gives too; so is a file changed since its sizes were measured. Either way, the response is not
        // the size the plan put on the wire for it, and another member of the set sends the size the plan says.
        it('a response shorter than its declared range stalls the stream, as a longer one does', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-99' }), 10);
            expect(loadedSpy.called).to.be.false; // jshint ignore:line
            expect(rangeErrors().length).to.equal(1);
            expect(handler.isStalled('stream-1', 'video')).to.be.true; // jshint ignore:line
        });

        it('a padding response shorter than its declared range stalls the stream too', function () {
            triggerFragmentLoaded(makeRequest({ full: false, padding: true, buffer: false, range: '0-99' }), 10);
            expect(handler.isStalled('stream-1', 'video')).to.be.true; // jshint ignore:line
        });

        it('an empty response stalls the stream', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-99' }), 0);
            expect(loadedSpy.called).to.be.false; // jshint ignore:line
            expect(handler.isStalled('stream-1', 'video')).to.be.true; // jshint ignore:line
        });

        it('an open-ended range pins no length and is not checked', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '44-' }), 5000);
            expect(loadedSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(rangeErrors().length).to.equal(0);
        });

        it('a request with no range at all is not checked', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: null, originalRange: null }), 5000);
            expect(loadedSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(rangeErrors().length).to.equal(0);
        });

        // A cycle range always pins its start: DefenseRegistry rejects an
        // omitted one, because "-3" is a suffix range under RFC 7233 and means
        // the last three bytes, which the assembler cannot place without
        // knowing the resource length.
        it('an explicit start of 0 is checked from 0', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: '0-3' }), 5000);
            expect(rangeErrors().length).to.equal(1);
            expect(loadedSpy.called).to.be.false; // jshint ignore:line
        });

        it('originalRange is checked when range is absent', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, range: null, originalRange: '0-3' }), 5000);
            expect(rangeErrors().length).to.equal(1);
            expect(loadedSpy.called).to.be.false; // jshint ignore:line
        });

        // range overrides originalRange in _concatPartialSegments, so the
        // check has to use the same precedence or the two disagree.
        it('range overrides originalRange for the check', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true, originalRange: '0-3', range: '0-4999' }), 5000);
            expect(rangeErrors().length).to.equal(0);
            expect(loadedSpy.calledOnce).to.be.true; // jshint ignore:line
        });

        it('an init segment whose response exceeds its range is rejected', function () {
            triggerFragmentLoaded(makeRequest({
                full: true, buffer: true, range: '0-855',
                index: NaN, type: 'InitializationSegment',
                isInitializationRequest: () => true,
            }), 5000);
            expect(rangeErrors().length).to.equal(1);
            expect(initLoadedSpy.called).to.be.false; // jshint ignore:line
        });

        // Vanilla requests return before the check, so a non-Dodge SegmentBase
        // fetch keeps whatever behavior dash.js gives it.
        it('a vanilla request is not checked and keeps its sender', function () {
            const e = triggerFragmentLoaded(makeRequest({
                full: undefined, padding: undefined, range: '0-3'
            }), 5000);
            expect(e.sender).to.not.be.null; // jshint ignore:line
            expect(rangeErrors().length).to.equal(0);
        });
    });

    describe('rejectIfDynamic, post-parse dynamic MPD gate', function () {
        let eventBus, settings, errorSpy, listener;

        function parsed(type) {
            return type === undefined ? {} : { type };
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            listener = {};
            errorSpy = sinon.spy();
            eventBus.on(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
        });

        afterEach(function () {
            eventBus.off(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
            settings.update({ dodge: { strictMode: false } });
        });

        it('a dynamic manifest is rejected', function () {
            expect(dodgeHandler.rejectIfDynamic(parsed('dynamic'), 'http://example.com/v.json')).to.be.true; // jshint ignore:line
        });

        it('a static manifest passes', function () {
            expect(dodgeHandler.rejectIfDynamic(parsed('static'), 'x')).to.be.false; // jshint ignore:line
            expect(errorSpy.called).to.be.false; // jshint ignore:line
        });

        // @type defaults to static when the attribute is absent.
        it('a manifest with no type passes', function () {
            expect(dodgeHandler.rejectIfDynamic(parsed(undefined), 'x')).to.be.false; // jshint ignore:line
            expect(errorSpy.called).to.be.false; // jshint ignore:line
        });

        it('a null manifest passes', function () {
            expect(dodgeHandler.rejectIfDynamic(null, 'x')).to.be.false; // jshint ignore:line
            expect(errorSpy.called).to.be.false; // jshint ignore:line
        });

        it('rejection fires INTERNAL_MANIFEST_LOADED with the dynamic manifest error code', function () {
            dodgeHandler.rejectIfDynamic(parsed('dynamic'), 'http://example.com/v.json');
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            const payload = errorSpy.firstCall.args[0];
            expect(payload.manifest).to.be.null; // jshint ignore:line
            expect(payload.error.code).to.equal(DodgeErrors.DODGE_DYNAMIC_MANIFEST_ERROR_CODE);
        });

        // SRC-5: dash.js reports an error to the application only through errHandler, which a Dodge refusal
        // does not reach, so without Events.ERROR a refused source looks like a player that hung.
        it('rejection is reported to the application with the dynamic manifest error code', function () {
            const errorEventSpy = sinon.spy();
            const errorListener = {};
            eventBus.on(Events.ERROR, errorEventSpy, errorListener);
            try {
                dodgeHandler.rejectIfDynamic(parsed('dynamic'), 'http://example.com/v.json');
            } finally {
                eventBus.off(Events.ERROR, errorEventSpy, errorListener);
            }
            expect(errorEventSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(errorEventSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_DYNAMIC_MANIFEST_ERROR_CODE);
        });

        it('the error is distinct from the strict mode error', function () {
            expect(DodgeErrors.DODGE_DYNAMIC_MANIFEST_ERROR_CODE)
                .to.not.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
        });

        it('the error message includes the URL', function () {
            const url = 'http://example.com/live.exmfst.json';
            dodgeHandler.rejectIfDynamic(parsed('dynamic'), url);
            expect(errorSpy.firstCall.args[0].error.message).to.include(url);
        });

        // A live stream has no cycles for the segments it will add, so there is
        // no partial defense to degrade to. Fatal in every mode.
        [false, 'representation', 'manifest', 'max'].forEach(function (mode) {
            it('is fatal under strictMode ' + JSON.stringify(mode), function () {
                settings.update({ dodge: { strictMode: mode } });
                expect(dodgeHandler.rejectIfDynamic(parsed('dynamic'), 'x')).to.be.true; // jshint ignore:line
                expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            });
        });

        it('registry content is cleared so no stale defense survives the rejection', function () {
            const m = {
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'video_1000k', init: [{ range: '0-9' }], data: [{ index: 0, buffer: true }] }]
            };
            expect(dodgeHandler.tryProcessExtendedManifest(JSON.stringify(m), 'x')).to.exist; // jshint ignore:line
            expect(DefenseRegistry(context).getInstance().hasContent()).to.be.true; // jshint ignore:line
            dodgeHandler.rejectIfDynamic(parsed('dynamic'), 'x');
            expect(DefenseRegistry(context).getInstance().hasContent()).to.be.false; // jshint ignore:line
        });

        // The point of reading the parsed value: every legal spelling of the
        // attribute has to be caught, and a string scan cannot do that.
        describe('every legal spelling is caught once dash.js has parsed it', function () {
            const dashParser = DashParser({}).create({ debug: new DebugMock() });
            const TAIL = '<Period id="p0" duration="PT10S"><AdaptationSet mimeType="video/mp4">'
                + '<Representation id="v0" bandwidth="1000"><BaseURL>x/</BaseURL></Representation>'
                + '</AdaptationSet></Period></MPD>';

            const spellings = [
                ['double quotes', '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" minBufferTime="PT1S">'],
                ['single quotes', '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type=\'dynamic\' minBufferTime="PT1S">'],
                ['spaces around the equals sign', '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type = "dynamic" minBufferTime="PT1S">'],
                ['type as the last attribute', '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" minBufferTime="PT1S" type="dynamic">']
            ];

            spellings.forEach(function (entry) {
                it(entry[0] + ' is rejected', function () {
                    const manifest = dashParser.parse(entry[1] + TAIL);
                    expect(dodgeHandler.rejectIfDynamic(manifest, 'x')).to.be.true; // jshint ignore:line
                });
            });

            it('an equivalent static MPD is not rejected', function () {
                const manifest = dashParser.parse(
                    '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" minBufferTime="PT1S">' + TAIL);
                expect(dodgeHandler.rejectIfDynamic(manifest, 'x')).to.be.false; // jshint ignore:line
            });

            it('an MPD with no type attribute is not rejected', function () {
                const manifest = dashParser.parse(
                    '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" minBufferTime="PT1S">' + TAIL);
                expect(dodgeHandler.rejectIfDynamic(manifest, 'x')).to.be.false; // jshint ignore:line
            });
        });
    });

    describe('rejectIfRangeDiscovery, SegmentBase detection', function () {
        let eventBus, settings, handler, loggerSpy, errorSpy, listener;
        const dashParser = DashParser({}).create({ debug: new DebugMock() });

        // A representation whose init or index ranges are absent forces dash.js
        // to discover them by probing the media file (SegmentBaseLoader walks
        // 0-1500, 0-3000, 0-4500 ... until it finds moov, and a comparable walk
        // for sidx). That request sequence is a function of the file's box
        // layout, and it runs outside the cycle plan entirely.
        function mpd(body) {
            return '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" minBufferTime="PT1S">'
                + '<Period id="p0" duration="PT10S">' + body + '</Period></MPD>';
        }

        function videoSet(inner, setAttrs) {
            return '<AdaptationSet mimeType="video/mp4"' + (setAttrs || '') + '>' + inner + '</AdaptationSet>';
        }

        function rep(id, inner) {
            return '<Representation id="' + id + '" bandwidth="1000"><BaseURL>v.mp4</BaseURL>'
                + (inner || '') + '</Representation>';
        }

        function check(strictMode, xml) {
            settings.update({ dodge: { strictMode } });
            return handler.rejectIfRangeDiscovery(dashParser.parse(xml), 'http://example.com/v.json');
        }

        function warnings() {
            return loggerSpy.warn.getCalls().filter(c => c.args[0] && c.args[0].indexOf('range') !== -1);
        }

        function errors(term) {
            return loggerSpy.error.getCalls().filter(c => c.args[0] && c.args[0].indexOf(term) !== -1);
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            loggerSpy = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
            };
            sinon.stub(Debug(context).getInstance(), 'getLogger').returns(loggerSpy);

            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });

            listener = {};
            errorSpy = sinon.spy();
            eventBus.on(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
        });

        afterEach(function () {
            eventBus.off(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
            settings.update({ dodge: { strictMode: false } });
            handler.reset();
        });

        describe('detection', function () {
            it('SegmentBase with neither index range nor initialization range', function () {
                expect(check('max', mpd(videoSet(rep('v0', '<SegmentBase/>'))))).to.be.true; // jshint ignore:line
            });

            // @indexRange present: the sidx fetch is a single ranged request,
            // but the init range is still discovered by the ladder.
            it('SegmentBase with an index range but no initialization range', function () {
                expect(check('max', mpd(videoSet(rep('v0', '<SegmentBase indexRange="0-999"/>'))))).to.be.true; // jshint ignore:line
            });

            it('SegmentBase with an initialization range but no index range', function () {
                expect(check('max', mpd(videoSet(rep('v0',
                    '<SegmentBase><Initialization range="0-855"/></SegmentBase>'))))).to.be.true; // jshint ignore:line
            });

            // No segment info element at all: dash.js treats the BaseURL as a
            // single file and probes for both.
            it('a BaseURL-only representation', function () {
                expect(check('max', mpd(videoSet(rep('v0'))))).to.be.true; // jshint ignore:line
            });

            // ObjectIron pushes SegmentBase down from the AdaptationSet, so the
            // check has to see the inherited element, not just a local one.
            it('SegmentBase inherited from the AdaptationSet', function () {
                expect(check('max', mpd(videoSet('<SegmentBase/>' + rep('v0'))))).to.be.true; // jshint ignore:line
            });

            it('one unranged representation among several ranged ones', function () {
                const good = '<SegmentBase indexRange="0-99"><Initialization range="0-9"/></SegmentBase>';
                expect(check('max', mpd(videoSet(rep('v0', good) + rep('v1', '<SegmentBase/>'))))).to.be.true; // jshint ignore:line
            });
        });

        // RepresentationController sets up the representations of video, audio and fragmented text only, so a
        // thumbnail track and a sidecar text file are never probed, whatever their segment information says.
        describe('tracks dash.js never probes', function () {
            const THUMBNAILS = '<AdaptationSet mimeType="image/jpeg" contentType="image">'
                + '<EssentialProperty schemeIdUri="http://dashif.org/guidelines/thumbnail_tile" value="10x1"/>'
                + '<SegmentTemplate media="$RepresentationID$/tile_$Number$.jpg" duration="4"/>'
                + '<Representation id="thumbs" bandwidth="10000" width="3200" height="180"/></AdaptationSet>';
            const SIDECAR = '<AdaptationSet mimeType="text/vtt" contentType="text">'
                + '<Representation id="t0" bandwidth="1000"><BaseURL>en.vtt</BaseURL></Representation>'
                + '</AdaptationSet>';
            const TEMPLATED = videoSet(rep('v0',
                '<SegmentTemplate initialization="init.mp4" media="$Number$.m4s" duration="4"/>'));

            ['max', 'manifest', 'representation'].forEach(function (mode) {
                it('a thumbnail track without an initialization is not refused under ' + mode, function () {
                    expect(check(mode, mpd(TEMPLATED + THUMBNAILS))).to.be.false; // jshint ignore:line
                    expect(errorSpy.called).to.be.false; // jshint ignore:line
                });

                it('a sidecar text file is not refused under ' + mode, function () {
                    expect(check(mode, mpd(TEMPLATED + SIDECAR))).to.be.false; // jshint ignore:line
                    expect(errorSpy.called).to.be.false; // jshint ignore:line
                });
            });

            // dash.js gives a StreamProcessor to video, audio and text alone: an adaptation set of another type, an
            // event message track, say, is never set up, and a muxed one is refused by dash.js itself.
            it('an adaptation set of no type dash.js plays is not refused', function () {
                const metadata = '<AdaptationSet mimeType="application/mp4" codecs="evte">'
                    + rep('m0', '<SegmentBase/>') + '</AdaptationSet>';
                expect(check('max', mpd(TEMPLATED + metadata))).to.be.false; // jshint ignore:line
            });

            it('a fragmented text track whose ranges are not pinned is refused', function () {
                const fragmented = '<AdaptationSet mimeType="application/mp4" contentType="text" codecs="stpp">'
                    + rep('t0', '<SegmentBase/>') + '</AdaptationSet>';
                expect(check('representation', mpd(TEMPLATED + fragmented))).to.be.true; // jshint ignore:line
                expect(errors('probing')[0].args[0]).to.include('t0');
            });
        });

        describe('representations that need no discovery', function () {
            it('SegmentTemplate with an initialization attribute', function () {
                expect(check('max', mpd(videoSet(rep('v0',
                    '<SegmentTemplate initialization="init.mp4" media="$Number$.m4s" duration="4"/>'))))).to.be.false; // jshint ignore:line
            });

            it('SegmentList with an Initialization sourceURL', function () {
                expect(check('max', mpd(videoSet(rep('v0',
                    '<SegmentList duration="4"><Initialization sourceURL="init.mp4"/>'
                    + '<SegmentURL media="0.m4s"/></SegmentList>'))))).to.be.false; // jshint ignore:line
            });

            it('no error is fired and nothing is warned', function () {
                check('max', mpd(videoSet(rep('v0',
                    '<SegmentTemplate initialization="init.mp4" media="$Number$.m4s" duration="4"/>'))));
                expect(errorSpy.called).to.be.false; // jshint ignore:line
                expect(warnings().length).to.equal(0);
                expect(loggerSpy.error.called).to.be.false; // jshint ignore:line
            });
        });

        // The walk follows the file's own box layout: refused wherever strict mode enforces anything.
        describe('strict mode gradation', function () {
            const UNRANGED = mpd(videoSet(rep('v0', '<SegmentBase/>')));

            ['max', 'manifest', 'representation'].forEach(function (mode) {
                it(mode + ' blocks and fires the strict mode error', function () {
                    expect(check(mode, UNRANGED)).to.be.true; // jshint ignore:line
                    expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
                    expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
                    expect(warnings().length).to.equal(0);
                });
            });

            it('strictMode false is silent', function () {
                expect(check(false, UNRANGED)).to.be.false; // jshint ignore:line
                expect(warnings().length).to.equal(0);
                expect(loggerSpy.error.called).to.be.false; // jshint ignore:line
                expect(errorSpy.called).to.be.false; // jshint ignore:line
            });

            it('the diagnostic names the affected representation', function () {
                check('representation', UNRANGED);
                expect(errors('probing')[0].args[0]).to.include('v0');
            });

            it('the diagnostic names every affected representation', function () {
                check('representation', mpd(videoSet(rep('v0', '<SegmentBase/>') + rep('v1', '<SegmentBase/>'))));
                const msg = errors('probing')[0].args[0];
                expect(msg).to.include('v0');
                expect(msg).to.include('v1');
            });
        });

        // With both ranges pinned, SegmentsController still fetches every SegmentBase representation's sidx when it
        // sets the representation up, outside the cycle plan, and the response's size follows the number of segments.
        describe('SegmentBase with both ranges pinned, whose index dash.js fetches at setup', function () {
            const RANGED = mpd(videoSet(rep('v0',
                '<SegmentBase indexRange="0-999"><Initialization range="0-855"/></SegmentBase>')));

            ['max', 'manifest'].forEach(function (mode) {
                it(mode + ' blocks and fires the strict mode error', function () {
                    expect(check(mode, RANGED)).to.be.true; // jshint ignore:line
                    expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
                    expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
                });
            });

            it('representation warns and does not block', function () {
                expect(check('representation', RANGED)).to.be.false; // jshint ignore:line
                expect(errorSpy.called).to.be.false; // jshint ignore:line
                const indexWarnings = loggerSpy.warn.getCalls().filter(c => c.args[0] && c.args[0].indexOf('index') !== -1);
                expect(indexWarnings.length).to.equal(1);
                expect(indexWarnings[0].args[0]).to.include('v0');
            });

            it('strictMode false is silent', function () {
                expect(check(false, RANGED)).to.be.false; // jshint ignore:line
                expect(loggerSpy.warn.called).to.be.false; // jshint ignore:line
                expect(errorSpy.called).to.be.false; // jshint ignore:line
            });

            it('SegmentBase inherited from the AdaptationSet is seen', function () {
                expect(check('manifest', mpd(videoSet(
                    '<SegmentBase indexRange="0-999"><Initialization range="0-855"/></SegmentBase>' + rep('v0'))))).to.be.true; // jshint ignore:line
            });

            it('beside an unranged representation, representation blocks for the unranged one', function () {
                const xml = mpd(videoSet(rep('v0', '<SegmentBase indexRange="0-999"><Initialization range="0-855"/></SegmentBase>')
                    + rep('v1', '<SegmentBase/>')));
                expect(check('representation', xml)).to.be.true; // jshint ignore:line
                expect(errors('probing')[0].args[0]).to.include('v1');
            });
        });
    });

    describe('tryProcessExtendedManifest leaves MPD structure to the post-parse gate', function () {

        it('a thumbnail manifest is accepted under max and judged after parsing', function () {
            const settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: 'max' } });

            const extended = {
                start: {
                    mpd: '<MPD><Period><AdaptationSet><EssentialProperty schemeIdUri="http://dashif.org/thumbnail_tile" value="10x1"/></AdaptationSet></Period></MPD>',
                    base_uri: 'https://example.com/'
                },
                streams: [{ label: 'v', init: [{}], data: [{ index: 0, buffer: true }] }]
            };
            const result = dodgeHandler.tryProcessExtendedManifest(JSON.stringify(extended), 'u');

            expect(result).to.exist; // jshint ignore:line
            expect(result.mpd).to.include('thumbnail_tile');
            settings.update({ dodge: { strictMode: false } });
        });
    });

    // Post-parse detection of channels the cycle plan does not shape

    describe('rejectIfUnshapedTracks and rejectIfSideChannels, post-parse', function () {
        let eventBus, settings, handler, loggerSpy, errorSpy, listener;
        const dashParser = DashParser({}).create({ debug: new DebugMock() });

        function mpd(body, mpdAttrs) {
            return '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:xlink="http://www.w3.org/1999/xlink" '
                + 'type="static" minBufferTime="PT1S"' + (mpdAttrs || '') + '>' + body + '</MPD>';
        }

        function period(body, attrs) {
            return '<Period id="p0" duration="PT10S"' + (attrs || '') + '>' + body + '</Period>';
        }

        const VIDEO = '<AdaptationSet mimeType="video/mp4"><SegmentTemplate initialization="init.m4s" media="$Number$.m4s"/>'
            + '<Representation id="v0" bandwidth="1000"/></AdaptationSet>';

        function check(strictMode, xml) {
            settings.update({ dodge: { strictMode } });
            return handler.rejectIfUnshapedTracks(dashParser.parse(xml), 'http://example.com/v.json');
        }

        function warnedAbout(term) {
            settings.update({ dodge: { strictMode: 'representation' } });
            return loggerSpy.warn.getCalls().some(c => c.args[0] && c.args[0].indexOf(term) !== -1);
        }

        // rejectParsedManifest also cross-checks the MPD against the registered
        // extended manifest, so register one that covers the fixtures' v0. A source
        // keeps the strict mode it was accepted under (CFG-7): strictMode false is
        // set before it is registered, and the warning that strict mode is off
        // (SRC-4) is not what these tests ask about.
        function gateAll(strictMode, xml) {
            if (strictMode === false) {
                settings.update({ dodge: { strictMode } });
            }
            handler.tryProcessExtendedManifest(JSON.stringify({
                start: { mpd: xml, base_uri: 'https://example.com/' },
                streams: [{ label: 'v0', init: [{}], data: [{ index: 0, buffer: true }] }]
            }), 'u');
            if (strictMode === false) {
                loggerSpy.warn.resetHistory();
            }
            settings.update({ dodge: { strictMode } });
            return handler.rejectParsedManifest(dashParser.parse(xml), 'u');
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            loggerSpy = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
            };
            sinon.stub(Debug(context).getInstance(), 'getLogger').returns(loggerSpy);

            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });

            listener = {};
            errorSpy = sinon.spy();
            eventBus.on(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
        });

        afterEach(function () {
            eventBus.off(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
            settings.update({ dodge: { strictMode: false } });
            handler.reset();
        });
        
        describe('text tracks', function () {
            const FRAGMENTED_TTML = '<AdaptationSet mimeType="application/ttml+xml">'
                + '<SegmentTemplate initialization="init.m4s" media="$Number$.ttml"/>'
                + '<Representation id="t0" bandwidth="100"/></AdaptationSet>';
            const SIDECAR_VTT = '<AdaptationSet mimeType="text/vtt">'
                + '<Representation id="t0" bandwidth="100"><BaseURL>subs.vtt</BaseURL></Representation>'
                + '</AdaptationSet>';

            it('a fragmented text track is not flagged', function () {
                expect(check('max', mpd(period(VIDEO + FRAGMENTED_TTML)))).to.be.false; // jshint ignore:line
            });

            // It goes through DashHandler as an init request, which its stream's init cycles shape (REQ-3); one
            // without a stream entry is refused by the check against the MPD (SRC-9).
            it('a sidecar text track is not flagged', function () {
                expect(check('max', mpd(period(VIDEO + SIDECAR_VTT)))).to.be.false; // jshint ignore:line
                expect(errorSpy.called).to.be.false; // jshint ignore:line
            });

            it('a sidecar text track is not warned about', function () {
                expect(check('representation', mpd(period(VIDEO + SIDECAR_VTT)))).to.be.false; // jshint ignore:line
                expect(warnedAbout('text')).to.be.false; // jshint ignore:line
            });
        });

        // dash.js hands a font a DVB text track names to the browser (FontFace), which fetches it unpadded from
        // an address the title chooses.
        describe('DVB font downloads', function () {
            const FONT_TTML = '<AdaptationSet mimeType="application/ttml+xml">'
                + '<SupplementalProperty schemeIdUri="urn:dvb:dash:fontdownload:2014" value="1" '
                + 'xmlns:dvb="urn:dvb:dash-extensions:2014-1" dvb:url="https://fonts.example.com/f.woff" '
                + 'dvb:mimeType="application/font-woff" dvb:fontFamily="F"/>'
                + '<SegmentTemplate initialization="init.m4s" media="$Number$.ttml"/>'
                + '<Representation id="t0" bandwidth="100"/></AdaptationSet>';

            it('a text track whose font is downloaded is flagged', function () {
                expect(check('max', mpd(period(VIDEO + FONT_TTML)))).to.be.true; // jshint ignore:line
            });

            it('a text track whose font is downloaded is refused under manifest', function () {
                expect(check('manifest', mpd(period(VIDEO + FONT_TTML)))).to.be.true; // jshint ignore:line
            });

            it('a text track whose font is downloaded warns rather than rejects under representation', function () {
                expect(check('representation', mpd(period(VIDEO + FONT_TTML)))).to.be.false; // jshint ignore:line
                expect(warnedAbout('font')).to.be.true; // jshint ignore:line
            });
        });

        describe('thumbnail tracks', function () {
            const THUMBS = '<AdaptationSet mimeType="image/jpeg">'
                + '<SegmentTemplate initialization="init.m4s" media="$Number$.jpg"/>'
                + '<Representation id="th0" bandwidth="10">'
                + '<EssentialProperty schemeIdUri="http://dashif.org/thumbnail_tile" value="10x1"/>'
                + '</Representation></AdaptationSet>';

            it('a thumbnail track is flagged', function () {
                expect(check('max', mpd(period(VIDEO + THUMBS)))).to.be.true; // jshint ignore:line
            });

            it('a plain video track is not flagged', function () {
                expect(check('max', mpd(period(VIDEO)))).to.be.false; // jshint ignore:line
            });
        });

        describe('XLink', function () {
            it('an xlink:href on a Period is flagged', function () {
                const xml = mpd('<Period id="p0" duration="PT10S" xlink:href="https://example.com/p.xml" '
                    + 'xlink:actuate="onLoad">' + VIDEO + '</Period>');
                expect(check('max', xml)).to.be.true; // jshint ignore:line
            });

            // The characters appear in the document but not as an attribute the
            // parser records, so dash.js would never resolve anything.
            it('the literal text "xlink:href" inside an element is not flagged', function () {
                const xml = mpd(period('<AdaptationSet mimeType="video/mp4">'
                    + '<Label>see xlink:href in the spec</Label>'
                    + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s"/>'
                    + '<Representation id="v0" bandwidth="1000"/></AdaptationSet>'));
                expect(check('max', xml)).to.be.false; // jshint ignore:line
            });
        });

        // MPD events with a network side effect. The callback scheme GETs a URL
        // from the event payload; the reload scheme refetches the manifest. Both
        // fire at content-relative times no cycle plan describes. Only value 1
        // has the effect, and an inband event is ignored unless its scheme is
        // declared in the MPD, so both are part of the match.
        describe('event streams with network side effects', function () {
            const CALLBACK = 'urn:mpeg:dash:event:callback:2015';
            const RELOAD = 'urn:mpeg:dash:event:2012';

            function withEventStream(scheme, value) {
                return mpd(period(VIDEO + '<EventStream schemeIdUri="' + scheme + '" value="' + value + '">'
                    + '<Event presentationTime="0" duration="1" id="1"/></EventStream>'));
            }

            function withInbandStream(scheme, value) {
                return mpd(period('<AdaptationSet mimeType="video/mp4">'
                    + '<InbandEventStream schemeIdUri="' + scheme + '" value="' + value + '"/>'
                    + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s"/>'
                    + '<Representation id="v0" bandwidth="1000"/></AdaptationSet>'));
            }

            it('a callback EventStream is flagged', function () {
                expect(check('max', withEventStream(CALLBACK, 1))).to.be.true; // jshint ignore:line
            });

            it('a reload EventStream is flagged', function () {
                expect(check('max', withEventStream(RELOAD, 1))).to.be.true; // jshint ignore:line
            });

            it('a callback InbandEventStream is flagged', function () {
                expect(check('max', withInbandStream(CALLBACK, 1))).to.be.true; // jshint ignore:line
            });

            it('an InbandEventStream on a Representation is flagged', function () {
                const xml = mpd(period('<AdaptationSet mimeType="video/mp4">'
                    + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s"/>'
                    + '<Representation id="v0" bandwidth="1000">'
                    + '<InbandEventStream schemeIdUri="' + RELOAD + '" value="1"/>'
                    + '</Representation></AdaptationSet>'));
                expect(check('max', xml)).to.be.true; // jshint ignore:line
            });

            // Inert schemes carry no network effect and must not be flagged.
            it('an SCTE-35 EventStream is not flagged', function () {
                expect(check('max', withEventStream('urn:scte:scte35:2013:xml', 1))).to.be.false; // jshint ignore:line
            });

            it('an ID3 metadata InbandEventStream is not flagged', function () {
                expect(check('max', withInbandStream('https://aomedia.org/emsg/ID3', 1))).to.be.false; // jshint ignore:line
            });

            // EventController gates the effect on value 1; other values fall
            // through to a plain event bus dispatch with no request.
            it('the reload scheme with a value other than 1 is not flagged', function () {
                expect(check('max', withEventStream(RELOAD, 2))).to.be.false; // jshint ignore:line
            });

            it('an event stream is refused under manifest', function () {
                expect(check('manifest', withEventStream(CALLBACK, 1))).to.be.true; // jshint ignore:line
            });

            it('an event stream warns rather than rejecting under representation', function () {
                expect(check('representation', withEventStream(CALLBACK, 1))).to.be.false; // jshint ignore:line
                expect(warnedAbout('event')).to.be.true; // jshint ignore:line
            });
        });

        describe('refused under manifest and max, warned under representation', function () {
            const THUMBS = '<AdaptationSet mimeType="image/jpeg">'
                + '<SegmentTemplate initialization="init.jpg" media="$Number$.jpg"/>'
                + '<Representation id="th0" bandwidth="10">'
                + '<EssentialProperty schemeIdUri="http://dashif.org/thumbnail_tile" value="10x1"/>'
                + '</Representation></AdaptationSet>';

            it('thumbnails warn under representation', function () {
                expect(check('representation', mpd(period(VIDEO + THUMBS)))).to.be.false; // jshint ignore:line
                expect(warnedAbout('thumbnail')).to.be.true; // jshint ignore:line
            });

            it('thumbnails are refused under manifest', function () {
                expect(check('manifest', mpd(period(VIDEO + THUMBS)))).to.be.true; // jshint ignore:line
                expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
                expect(warnedAbout('thumbnail')).to.be.false; // jshint ignore:line
            });

            it('XLink warns under representation', function () {
                const xml = mpd('<Period id="p0" duration="PT10S" xlink:href="https://example.com/p.xml">'
                    + VIDEO + '</Period>');
                expect(check('representation', xml)).to.be.false; // jshint ignore:line
                expect(warnedAbout('XLink')).to.be.true; // jshint ignore:line
            });

            // A refusal under manifest returns before ManifestLoader resolves XLink, so no external XML is requested.
            it('XLink is refused under manifest', function () {
                const xml = mpd('<Period id="p0" duration="PT10S" xlink:href="https://example.com/p.xml">'
                    + VIDEO + '</Period>');
                expect(check('manifest', xml)).to.be.true; // jshint ignore:line
            });

            it('several findings are reported in one message', function () {
                const xml = mpd('<Period id="p0" duration="PT10S" xlink:href="https://example.com/p.xml">'
                    + VIDEO + THUMBS + '</Period>');
                expect(check('max', xml)).to.be.true; // jshint ignore:line
                const errors = loggerSpy.error.getCalls().filter(c => c.args[0] && c.args[0].indexOf('bypass Dodge defense') !== -1);
                expect(errors.length).to.equal(1);
                expect(errors[0].args[0]).to.include('thumbnail');
                expect(errors[0].args[0]).to.include('XLink');
            });
        });

        // License and certificate requests and DVB reports are raw requests the padding does not reach, and their
        // count, timing and payloads follow the title.
        describe('side channels: refused under max, warned below it', function () {
            const DRM = mpd(period('<AdaptationSet mimeType="video/mp4">'
                + '<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>'
                + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s"/>'
                + '<Representation id="v0" bandwidth="1000"/></AdaptationSet>'));
            const REPORTING = mpd(period(VIDEO)
                + '<Metrics metrics="HttpList"><Reporting schemeIdUri="urn:dvb:dash:reporting:2014" value="1"/></Metrics>');

            it('ContentProtection is refused under max', function () {
                expect(gateAll('max', DRM)).to.be.true; // jshint ignore:line
                expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
                expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
                expect(loggerSpy.error.getCalls().some(c => c.args[0] && c.args[0].indexOf('DRM') !== -1)).to.be.true; // jshint ignore:line
            });

            ['manifest', 'representation'].forEach(function (mode) {
                it('ContentProtection warns about DRM under ' + mode, function () {
                    expect(gateAll(mode, DRM)).to.be.false; // jshint ignore:line
                    expect(warnedAbout('DRM')).to.be.true; // jshint ignore:line
                });
            });

            // 'urn:uuid:' in an unrelated value used to be read as DRM.
            it('a urn:uuid: value outside ContentProtection does not warn about DRM', function () {
                const xml = mpd(period('<AdaptationSet mimeType="video/mp4">'
                    + '<SupplementalProperty schemeIdUri="urn:example:x" value="urn:uuid:1234"/>'
                    + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s"/>'
                    + '<Representation id="v0" bandwidth="1000"/></AdaptationSet>'));
                expect(gateAll('max', xml)).to.be.false; // jshint ignore:line
                expect(warnedAbout('DRM')).to.be.false; // jshint ignore:line
            });

            // Content steering also moves media between hosts at its server's direction, so it is refused while it
            // can act (SRC-11) rather than reported here.
            it('ContentSteering does not warn', function () {
                const xml = mpd('<ContentSteering defaultServiceLocation="a">https://example.com/steer</ContentSteering>'
                    + period(VIDEO));
                expect(gateAll('max', xml)).to.be.true; // jshint ignore:line
                expect(warnedAbout('ContentSteering')).to.be.false; // jshint ignore:line
            });

            it('nothing warns when strictMode is false', function () {
                const xml = mpd('<ContentSteering defaultServiceLocation="a">https://example.com/steer</ContentSteering>'
                    + period('<AdaptationSet mimeType="video/mp4">'
                        + '<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>'
                        + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s"/>'
                        + '<Representation id="v0" bandwidth="1000"/></AdaptationSet>'));
                // gateAll loads the extended manifest under the default strict mode,
                // where turning on synthetic stall events (PLAY-3) warns; settled here, with
                // the ABR rules Dodge does not support (SW-1, which logs them at info), so only
                // the MPD gate under strictMode false is being asked about.
                settings.update({ streaming: {
                    buffer: { syntheticStallEvents: { enabled: true } },
                    abr: { rules: { abandonRequestsRule: { active: false }, droppedFramesRule: { active: false },
                        l2ARule: { active: false }, loLPRule: { active: false } } }
                } });
                gateAll(false, xml);
                expect(loggerSpy.warn.called).to.be.false; // jshint ignore:line
            });

            it('DVB Reporting is refused under max', function () {
                expect(gateAll('max', REPORTING)).to.be.true; // jshint ignore:line
                expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            });

            it('DVB Reporting warns under manifest', function () {
                expect(gateAll('manifest', REPORTING)).to.be.false; // jshint ignore:line
                expect(warnedAbout('Reporting')).to.be.true; // jshint ignore:line
            });

            it('both are named in one message', function () {
                const xml = mpd(period('<AdaptationSet mimeType="video/mp4">'
                    + '<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>'
                    + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s"/>'
                    + '<Representation id="v0" bandwidth="1000"/></AdaptationSet>')
                    + '<Metrics metrics="HttpList"><Reporting schemeIdUri="urn:dvb:dash:reporting:2014" value="1"/></Metrics>');
                expect(gateAll('max', xml)).to.be.true; // jshint ignore:line
                const refusals = loggerSpy.error.getCalls().filter(c => c.args[0] && c.args[0].indexOf('DRM') !== -1);
                expect(refusals.length).to.equal(1);
                expect(refusals[0].args[0]).to.include('Reporting');
            });
        });

        describe('strict mode gradation', function () {
            const THUMBS = '<AdaptationSet mimeType="image/jpeg">'
                + '<SegmentTemplate initialization="init.jpg" media="$Number$.jpg"/>'
                + '<Representation id="th0" bandwidth="10">'
                + '<EssentialProperty schemeIdUri="http://dashif.org/thumbnail_tile" value="10x1"/>'
                + '</Representation></AdaptationSet>';

            ['max', 'manifest'].forEach(function (mode) {
                it(mode + ' rejects and fires the strict mode error', function () {
                    expect(check(mode, mpd(period(VIDEO + THUMBS)))).to.be.true; // jshint ignore:line
                    expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
                });
            });

            it('strictMode false neither warns nor rejects', function () {
                expect(check(false, mpd(period(VIDEO + THUMBS)))).to.be.false; // jshint ignore:line
                expect(loggerSpy.warn.called).to.be.false; // jshint ignore:line
                expect(errorSpy.called).to.be.false; // jshint ignore:line
            });
        });
    });

    // The browser adds the page's own URL as Referer to a request on the page's origin, and the page's cookies,
    // after the padding has measured the request,
    describe('rejectIfSameOriginMedia, media on the page\'s own origin', function () {
        let eventBus, settings, handler, loggerSpy, errorSpy, listener;
        const dashParser = DashParser({}).create({ debug: new DebugMock() });
        const PAGE = window.location.origin;

        function mpd(body) {
            return '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" minBufferTime="PT1S">'
                + '<Period id="p0" duration="PT10S">' + body + '</Period></MPD>';
        }

        function videoSet(reps) {
            return '<AdaptationSet mimeType="video/mp4">'
                + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s" duration="2"/>'
                + reps + '</AdaptationSet>';
        }

        function rep(id, baseUrl) {
            return '<Representation id="' + id + '" bandwidth="1000">'
                + (baseUrl ? '<BaseURL>' + baseUrl + '</BaseURL>' : '') + '</Representation>';
        }

        function gate(strictMode, xml, baseUri, manifestUrl) {
            if (strictMode === false) {
                settings.update({ dodge: { strictMode } });
            }
            handler.tryProcessExtendedManifest(JSON.stringify({
                start: { mpd: xml, base_uri: baseUri },
                streams: [{ label: 'v0', init: [{}], data: [{ index: 0, buffer: true }] },
                    { label: 'v1', init: [{}], data: [{ index: 0, buffer: true }] }]
            }), manifestUrl || 'https://cdn.example.com/v.json');
            loggerSpy.warn.resetHistory();
            settings.update({ dodge: { strictMode } });
            return handler.rejectIfSameOriginMedia(dashParser.parse(xml), manifestUrl || 'https://cdn.example.com/v.json');
        }

        function messages(spy) {
            return spy.getCalls().filter(c => c.args[0] && c.args[0].indexOf('origin') !== -1);
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            loggerSpy = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
            };
            sinon.stub(Debug(context).getInstance(), 'getLogger').returns(loggerSpy);
            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
            listener = {};
            errorSpy = sinon.spy();
            eventBus.on(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
        });

        afterEach(function () {
            eventBus.off(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
            settings.update({ dodge: { strictMode: false } });
            handler.reset();
        });

        it('media on the page\'s origin is refused under max', function () {
            expect(gate('max', mpd(videoSet(rep('v0') + rep('v1'))), PAGE + '/media/')).to.be.true; // jshint ignore:line
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
            expect(messages(loggerSpy.error)[0].args[0]).to.include(PAGE);
        });

        ['manifest', 'representation'].forEach(function (mode) {
            it('media on the page\'s origin is warned about under ' + mode, function () {
                expect(gate(mode, mpd(videoSet(rep('v0') + rep('v1'))), PAGE + '/media/')).to.be.false; // jshint ignore:line
                expect(errorSpy.called).to.be.false; // jshint ignore:line
                expect(messages(loggerSpy.warn).length).to.equal(1);
            });
        });

        it('strictMode false is silent', function () {
            expect(gate(false, mpd(videoSet(rep('v0') + rep('v1'))), PAGE + '/media/')).to.be.false; // jshint ignore:line
            expect(messages(loggerSpy.warn).length).to.equal(0);
            expect(errorSpy.called).to.be.false; // jshint ignore:line
        });

        it('media on another origin passes silently', function () {
            expect(gate('max', mpd(videoSet(rep('v0') + rep('v1'))), 'https://cdn.example.com/media/')).to.be.false; // jshint ignore:line
            expect(messages(loggerSpy.warn).length).to.equal(0);
            expect(errorSpy.called).to.be.false; // jshint ignore:line
        });

        it('a relative base URI resolves against the extended manifest\'s URL', function () {
            expect(gate('max', mpd(videoSet(rep('v0') + rep('v1'))), 'media/', PAGE + '/v.json')).to.be.true; // jshint ignore:line
        });

        it('an absolute BaseURL on another origin in every representation leaves the page\'s origin unused', function () {
            const xml = mpd(videoSet(rep('v0', 'https://cdn.example.com/a/') + rep('v1', 'https://cdn.example.com/b/')));
            expect(gate('max', xml, PAGE + '/media/')).to.be.false; // jshint ignore:line
        });

        it('an absolute BaseURL on the page\'s origin in one representation is refused under max', function () {
            const xml = mpd(videoSet(rep('v0', 'https://cdn.example.com/a/') + rep('v1', PAGE + '/b/')));
            expect(gate('max', xml, 'https://cdn.example.com/media/')).to.be.true; // jshint ignore:line
        });

        it('a BaseURL on the page\'s origin at the period applies to the representations below it', function () {
            const xml = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" minBufferTime="PT1S">'
                + '<Period id="p0" duration="PT10S"><BaseURL>' + PAGE + '/p/</BaseURL>'
                + videoSet(rep('v0') + rep('v1')) + '</Period></MPD>';
            expect(gate('max', xml, 'https://cdn.example.com/media/')).to.be.true; // jshint ignore:line
        });

        // The URLs are resolved as dash.js resolves them (DashManifestModel.getBaseURLsFromElement and
        // BaseURLController.resolve), not by reading absolute ones alone.
        it('a protocol-relative BaseURL takes its requests to its own host', function () {
            const xml = mpd(videoSet(rep('v0', '//cdn.example.com/a/') + rep('v1', '//cdn.example.com/b/')));
            expect(gate('max', xml, PAGE + '/media/')).to.be.false; // jshint ignore:line
        });

        it('a relative BaseURL ahead of an absolute one at the same level is the one dash.js uses', function () {
            const xml = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" minBufferTime="PT1S">'
                + '<BaseURL>media/</BaseURL><BaseURL>https://cdn.example.com/</BaseURL>'
                + '<Period id="p0" duration="PT10S">' + videoSet(rep('v0') + rep('v1')) + '</Period></MPD>';
            expect(gate('max', xml, PAGE + '/m/')).to.be.true; // jshint ignore:line
        });

        it('an absolute segment template on the page\'s origin is refused whatever the BaseURL', function () {
            const xml = mpd('<AdaptationSet mimeType="video/mp4">'
                + '<SegmentTemplate initialization="' + PAGE + '/i/$RepresentationID$.m4s" media="'
                + PAGE + '/s/$RepresentationID$/$Number$.m4s" duration="2"/>' + rep('v0') + rep('v1')
                + '</AdaptationSet>');
            expect(gate('max', xml, 'https://cdn.example.com/media/')).to.be.true; // jshint ignore:line
        });

        it('an absolute segment template on another origin leaves a base URI on the page\'s unused', function () {
            const xml = mpd('<AdaptationSet mimeType="video/mp4">'
                + '<SegmentTemplate initialization="https://cdn.example.com/i/$RepresentationID$.m4s" '
                + 'media="https://cdn.example.com/s/$RepresentationID$/$Number$.m4s" duration="2"/>'
                + rep('v0') + rep('v1') + '</AdaptationSet>');
            expect(gate('max', xml, PAGE + '/media/')).to.be.false; // jshint ignore:line
        });
    });

    // Cross-validation of the extended manifest against the embedded MPD

    describe('rejectIfManifestMismatch, extended manifest against the MPD', function () {
        let eventBus, settings, handler, loggerSpy, errorSpy, listener;
        const dashParser = DashParser({}).create({ debug: new DebugMock() });
        
        function mpd(periods) {
            return '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" minBufferTime="PT1S">'
                + periods + '</MPD>';
        }

        function period(body, id) {
            return '<Period id="' + (id || 'p0') + '" start="PT0S" duration="PT10S">' + body + '</Period>';
        }

        function videoSet(ids) {
            return '<AdaptationSet mimeType="video/mp4">'
                + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s"/>'
                + ids.map((id) => '<Representation id="' + id + '" bandwidth="1000"/>').join('')
                + '</AdaptationSet>';
        }

        function entry(label, extra) {
            return Object.assign({ label: label, init: [{}], data: [{ index: 0, buffer: true }] }, extra || {});
        }

        function gate(strictMode, xml, streams) {
            // Register under the default mode, then switch: the gate reads the
            // mode when it runs, and 'max' would reject unrelated things here.
            // A source keeps the mode it was accepted under (CFG-7), so a lower
            // one, strictMode false, is set before it is registered.
            if (strictMode === false) {
                settings.update({ dodge: { strictMode } });
            }
            handler.tryProcessExtendedManifest(JSON.stringify({
                start: { mpd: xml, base_uri: 'https://example.com/' },
                streams: streams
            }), 'http://example.com/v.json');
            settings.update({ dodge: { strictMode } });
            return handler.rejectIfManifestMismatch(dashParser.parse(xml), 'http://example.com/v.json');
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            loggerSpy = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
            };
            sinon.stub(Debug(context).getInstance(), 'getLogger').returns(loggerSpy);

            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });

            listener = {};
            errorSpy = sinon.spy();
            eventBus.on(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
        });

        afterEach(function () {
            eventBus.off(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
            settings.update({ dodge: { strictMode: false } });
            handler.reset();
        });

        it('a manifest whose labels and coverage match is accepted', function () {
            const xml = mpd(period(videoSet(['v0', 'v1'])));
            expect(gate('representation', xml, [entry('v0'), entry('v1')])).to.be.false; // jshint ignore:line
        });

        // Segment index coverage. A cycle naming an index the representation
        // cannot supply resolves to no segment, so no request is ever built and
        // the scheduler retries it forever with nothing reaching the wire. The
        // set defining a segment count is what these vary; a template with
        // neither a duration nor a timeline leaves the count open and is
        // deliberately not checked.
        function timedVideoSet(ids, segmentDuration) {
            return '<AdaptationSet mimeType="video/mp4">'
                + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s" duration="'
                + segmentDuration + '" timescale="1"/>'
                + ids.map((id) => '<Representation id="' + id + '" bandwidth="1000"/>').join('')
                + '</AdaptationSet>';
        }

        function listVideoSet(ids, urlCount) {
            const urls = new Array(urlCount).fill('<SegmentURL media="s.m4s"/>').join('');
            return '<AdaptationSet mimeType="video/mp4">'
                + '<SegmentList duration="2">' + urls + '</SegmentList>'
                + ids.map((id) => '<Representation id="' + id + '" bandwidth="1000"/>').join('')
                + '</AdaptationSet>';
        }

        function cycles(indices) {
            return { init: [{}], data: indices.map((index) => ({ index, buffer: true })) };
        }

        it('cycles within the declared segment count are accepted', function () {
            // PT10S at two seconds a segment is five segments, indices 0 to 4.
            const xml = mpd(period(timedVideoSet(['v0'], 2)));
            expect(gate('representation', xml, [entry('v0', cycles([0, 1, 2, 3, 4]))])).to.be.false; // jshint ignore:line
        });

        // A template duration that is not positive gives no count, so nothing is refused for being past it.
        it('a template whose duration is not positive leaves the count open', function () {
            const xml = mpd(period(timedVideoSet(['v0'], -2)));
            expect(gate('representation', xml, [entry('v0', cycles([0, 1, 2, 3, 4]))])).to.be.false; // jshint ignore:line
        });

        it('a cycle naming a segment index past the end of the presentation is rejected', function () {
            const xml = mpd(period(timedVideoSet(['v0'], 2)));
            expect(gate('representation', xml, [entry('v0', cycles([0, 1, 5]))])).to.be.true; // jshint ignore:line
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
        });

        it('the refusal names the index and the count', function () {
            const xml = mpd(period(timedVideoSet(['v0'], 2)));
            gate('representation', xml, [entry('v0', cycles([0, 7]))]);
            const message = loggerSpy.error.args.map((args) => args.join(' ')).join(' | ');
            expect(message).to.contain('7');
            expect(message).to.contain('5 segment');
        });

        it('trailing padding past the end is rejected like any other cycle', function () {
            // The shape that loses a defense its whole trailing phase: cycles
            // cover the presentation, then padding runs off the end.
            const xml = mpd(period(timedVideoSet(['v0'], 2)));
            const data = [0, 1, 2, 3, 4].map((index) => ({ index, buffer: true }))
                .concat([5, 6, 7].map((index) => ({ index, padding: true, buffer: true })));
            expect(gate('representation', xml, [entry('v0', { init: [{}], data })])).to.be.true; // jshint ignore:line
        });

        it('a SegmentList count comes from its SegmentURL entries', function () {
            const xml = mpd(period(listVideoSet(['v0'], 3)));
            expect(gate('representation', xml, [entry('v0', cycles([0, 1, 2]))])).to.be.false; // jshint ignore:line
        });

        it('a cycle past the end of a SegmentList is rejected', function () {
            const xml = mpd(period(listVideoSet(['v0'], 3)));
            expect(gate('representation', xml, [entry('v0', cycles([0, 3]))])).to.be.true; // jshint ignore:line
        });

        function timelineVideoSet(ids, entries) {
            return '<AdaptationSet mimeType="video/mp4">'
                + '<SegmentTemplate initialization="init.m4s" media="$Time$.m4s" timescale="1">'
                + '<SegmentTimeline>' + entries + '</SegmentTimeline></SegmentTemplate>'
                + ids.map((id) => '<Representation id="' + id + '" bandwidth="1000"/>').join('')
                + '</AdaptationSet>';
        }

        // Each S entry is one segment and @r more.
        it('a SegmentTimeline count comes from its entries and their repeats', function () {
            const xml = mpd(period(timelineVideoSet(['v0'], '<S t="0" d="2" r="2"/><S d="4"/>')));
            expect(gate('representation', xml, [entry('v0', cycles([0, 1, 2, 3]))])).to.be.false; // jshint ignore:line
        });

        it('a cycle past the end of a SegmentTimeline is rejected', function () {
            const xml = mpd(period(timelineVideoSet(['v0'], '<S t="0" d="2" r="2"/><S d="4"/>')));
            expect(gate('representation', xml, [entry('v0', cycles([0, 4]))])).to.be.true; // jshint ignore:line
            const message = loggerSpy.error.args.map((args) => args.join(' ')).join(' | ');
            expect(message).to.contain('4 segment');
        });

        // A negative @r repeats to the end of the period, which the entries alone do
        // not count.
        it('a SegmentTimeline that repeats to the period end is not checked', function () {
            const xml = mpd(period(timelineVideoSet(['v0'], '<S t="0" d="2" r="-1"/>')));
            expect(gate('representation', xml, [entry('v0', cycles([0, 99]))])).to.be.false; // jshint ignore:line
        });

        it('a template that declares no segment count is not checked', function () {
            // videoSet carries no duration and no timeline, so the MPD does not
            // say how many segments there are. Refusing here would fault a
            // manifest on a count that was guessed.
            const xml = mpd(period(videoSet(['v0'])));
            expect(gate('representation', xml, [entry('v0', cycles([0, 99]))])).to.be.false; // jshint ignore:line
        });

        it('a label naming no representation is rejected', function () {
            const xml = mpd(period(videoSet(['v0'])));
            expect(gate('representation', xml, [entry('v0'), entry('typo')])).to.be.true; // jshint ignore:line
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
        });

        it('a representation with no stream entry is rejected', function () {
            const xml = mpd(period(videoSet(['v0', 'v1'])));
            expect(gate('representation', xml, [entry('v0')])).to.be.true; // jshint ignore:line
        });

        it('a period index beyond the manifest is rejected', function () {
            const xml = mpd(period(videoSet(['v0'])));
            expect(gate('representation', xml, [entry('v0', { period: 3 })])).to.be.true; // jshint ignore:line
        });

        it('an entry scoped to the wrong period is rejected', function () {
            const xml = mpd(period(videoSet(['v0']), 'p0') + period(videoSet(['v1']), 'p1'));
            // v1 lives in period 1, the entry claims period 0.
            expect(gate('representation', xml, [entry('v0', { period: 0 }), entry('v1', { period: 0 })])).to.be.true; // jshint ignore:line
        });

        it('a string quality naming no sibling is rejected', function () {
            const xml = mpd(period(videoSet(['v0', 'v1'])));
            const streams = [entry('v0', { data: [{ index: 0, buffer: true, quality: 'nope' }] }), entry('v1')];
            expect(gate('representation', xml, streams)).to.be.true; // jshint ignore:line
        });

        it('a string quality naming a sibling is accepted', function () {
            const xml = mpd(period(videoSet(['v0', 'v1'])));
            const streams = [entry('v0', {
                init: [{ buffer: true }, { quality: 'v1', buffer: true }],
                data: [{ index: 0, buffer: true, quality: 'v1' }]
            }), entry('v1')];
            expect(gate('representation', xml, streams)).to.be.false; // jshint ignore:line
        });

        it('an integer quality beyond the sibling count is rejected', function () {
            const xml = mpd(period(videoSet(['v0', 'v1'])));
            const streams = [entry('v0', { data: [{ index: 0, buffer: true, quality: 5 }] }), entry('v1')];
            expect(gate('representation', xml, streams)).to.be.true; // jshint ignore:line
        });

        it('an integer quality within the sibling count is accepted', function () {
            const xml = mpd(period(videoSet(['v0', 'v1'])));
            const streams = [entry('v0', {
                init: [{ buffer: true }, { quality: 1, buffer: true }],
                data: [{ index: 0, buffer: true, quality: 1 }]
            }), entry('v1')];
            expect(gate('representation', xml, streams)).to.be.false; // jshint ignore:line
        });

        it('an init cycle quality is checked too', function () {
            const xml = mpd(period(videoSet(['v0', 'v1'])));
            const streams = [entry('v0', { init: [{ quality: 'nope' }] }), entry('v1')];
            expect(gate('representation', xml, streams)).to.be.true; // jshint ignore:line
        });

        // An entry with no period matches its label in every period (MAN-10), so in an MPD of more than one period it
        // would serve one plan to each of them, a question the extended manifest leaves open.
        describe('an MPD of two periods', function () {
            function twoPeriods() {
                return mpd('<Period id="p0" start="PT0S" duration="PT10S">' + videoSet(['v0']) + '</Period>' +
                    '<Period id="p1" start="PT10S" duration="PT10S">' + videoSet(['v0']) + '</Period>');
            }

            ['representation', 'manifest', 'max'].forEach(function (mode) {
                it('with an entry of no period is refused under ' + mode, function () {
                    expect(gate(mode, twoPeriods(), [entry('v0')])).to.be.true; // jshint ignore:line
                    expect(loggerSpy.error.getCalls().some(c => c.args[0] && c.args[0].indexOf('no period') !== -1)).to.be.true; // jshint ignore:line
                });
            });

            it('with an entry of no period is warned about under strictMode false', function () {
                expect(gate(false, twoPeriods(), [entry('v0')])).to.be.false; // jshint ignore:line
                expect(loggerSpy.warn.getCalls().some(c => c.args[0] && c.args[0].indexOf('no period') !== -1)).to.be.true; // jshint ignore:line
            });

            it('with an entry for each period is accepted', function () {
                expect(gate('max', twoPeriods(), [entry('v0', { period: 0 }), entry('v0', { period: 1 })])).to.be.false; // jshint ignore:line
            });
        });

        // A thumbnail track never reaches DashHandler, so it has no cycles by design.
        it('a thumbnail representation needs no stream entry', function () {
            const thumbs = '<AdaptationSet mimeType="image/jpeg">'
                + '<SegmentTemplate initialization="init.jpg" media="$Number$.jpg"/>'
                + '<Representation id="th0" bandwidth="10">'
                + '<EssentialProperty schemeIdUri="http://dashif.org/thumbnail_tile" value="10x1"/>'
                + '</Representation></AdaptationSet>';
            const xml = mpd(period(videoSet(['v0']) + thumbs));
            expect(gate('representation', xml, [entry('v0')])).to.be.false; // jshint ignore:line
        });

        // A sidecar text track is fetched through DashHandler as an init request (REQ-3): without a stream entry it
        // would be blocked at request time (COV-4), a subtitle missing with no error, so the source is refused here.
        describe('a sidecar text representation', function () {
            const SIDECAR = '<AdaptationSet mimeType="text/vtt">'
                + '<Representation id="t0" bandwidth="100"><BaseURL>subs.vtt</BaseURL></Representation>'
                + '</AdaptationSet>';

            ['representation', 'manifest', 'max'].forEach(function (mode) {
                it('without a stream entry is refused under ' + mode, function () {
                    const xml = mpd(period(videoSet(['v0']) + SIDECAR));
                    expect(gate(mode, xml, [entry('v0')])).to.be.true; // jshint ignore:line
                    expect(loggerSpy.error.getCalls().some(c => c.args[0] && c.args[0].indexOf('"t0"') !== -1)).to.be.true; // jshint ignore:line
                });
            });

            it('with init cycles of its own is accepted', function () {
                const xml = mpd(period(videoSet(['v0']) + SIDECAR));
                expect(gate('max', xml, [entry('v0'), { label: 't0', init: [{ buffer: true }] }])).to.be.false; // jshint ignore:line
            });
        });

        // Unlike the side-channel gates, a mismatch is a playback failure rather
        // than a leak, so it is fatal in every mode that enforces anything.
        it('manifest and max reject it as well', function () {
            const xml = mpd(period(videoSet(['v0'])));
            expect(gate('manifest', xml, [entry('typo')])).to.be.true; // jshint ignore:line
            handler.reset();
            expect(gate('max', xml, [entry('typo')])).to.be.true; // jshint ignore:line
        });

        // A defended representation still plays its plan under strictMode false, so a reference that does not
        // resolve still stalls it partway through: warned at load, refused nowhere.
        it('strictMode false checks and warns, refusing nothing', function () {
            const xml = mpd(period(videoSet(['v0', 'v1'])));
            expect(gate(false, xml, [entry('typo')])).to.be.false; // jshint ignore:line
            expect(loggerSpy.error.called).to.be.false; // jshint ignore:line
            expect(errorSpy.called).to.be.false; // jshint ignore:line
            const warnings = loggerSpy.warn.getCalls().filter(c => c.args[0] && c.args[0].indexOf('does not match') !== -1);
            expect(warnings.length).to.equal(1);
            expect(warnings[0].args[0]).to.include('"typo"');
        });

        it('strictMode false warns about a cycle index past the representation\'s end', function () {
            const xml = mpd('<Period id="p0" start="PT0S" duration="PT10S"><AdaptationSet mimeType="video/mp4">'
                + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s" duration="2"/>'
                + '<Representation id="v0" bandwidth="1000"/></AdaptationSet></Period>');
            expect(gate(false, xml, [entry('v0', { data: [{ index: 0, buffer: true }, { index: 9, buffer: true }] })])).to.be.false; // jshint ignore:line
            expect(loggerSpy.warn.getCalls().some(c => c.args[0] && c.args[0].indexOf('segment index 9') !== -1)).to.be.true; // jshint ignore:line
        });

        it('strictMode false is silent when the references resolve', function () {
            const xml = mpd(period(videoSet(['v0'])));
            expect(gate(false, xml, [entry('v0')])).to.be.false; // jshint ignore:line
            expect(loggerSpy.warn.getCalls().some(c => c.args[0] && c.args[0].indexOf('does not match') !== -1)).to.be.false; // jshint ignore:line
        });
    });

    // SRC-11. The plan fixes what a defended stream sends; dash.js still decides from the MPD when it is
    // sent and through which loader, and these features would make that the title's own.
    describe('rejectIfTitleShapesTraffic, MPD features that shape the plan\'s own traffic', function () {
        let eventBus, settings, handler, loggerSpy, errorSpy, listener;
        const dashParser = DashParser({}).create({ debug: new DebugMock() });

        function mpd(body, mpdAttrs) {
            return '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" minBufferTime="PT1S" '
                + 'mediaPresentationDuration="PT10S"' + (mpdAttrs || '') + '>' + body + '</MPD>';
        }

        function period(set) {
            return '<Period id="p0" duration="PT10S">' + set + '</Period>';
        }

        function videoSet({ template = '', set = '', rep = '', timeline = null } = {}) {
            return '<AdaptationSet mimeType="video/mp4">' + set
                + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s" timescale="1"'
                + (timeline ? '' : ' duration="2"') + template + '>'
                + (timeline ? '<SegmentTimeline>' + timeline + '</SegmentTimeline>' : '') + '</SegmentTemplate>'
                + '<Representation id="v0" bandwidth="1000">' + rep + '</Representation></AdaptationSet>';
        }

        function check(strictMode, xml) {
            settings.update({ dodge: { strictMode } });
            return handler.rejectIfTitleShapesTraffic(dashParser.parse(xml), 'http://example.com/v.json');
        }

        function errors() {
            return loggerSpy.error.getCalls().map(c => c.args.join(' ')).join(' | ');
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            loggerSpy = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
            };
            sinon.stub(Debug(context).getInstance(), 'getLogger').returns(loggerSpy);
            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
            listener = {};
            errorSpy = sinon.spy();
            eventBus.on(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
        });

        afterEach(function () {
            eventBus.off(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
            settings.reset();
            handler.reset();
        });

        // dash.js turns low-latency mode on for a static MPD as well: the scheduler polls without waiting,
        // leaves the segment duration out of its buffer test, and media goes through the Fetch API.
        describe('low-latency mode', function () {
            it('a segment template whose segments are declared incomplete is refused', function () {
                expect(check('representation', mpd(period(videoSet({ template: ' availabilityTimeComplete="false"' })))))
                    .to.be.true; // jshint ignore:line
            });

            it('a BaseURL whose segments are declared incomplete is refused', function () {
                const rep = '<BaseURL availabilityTimeComplete="false">https://cdn.example.com/</BaseURL>';
                expect(check('representation', mpd(period(videoSet({ rep }))))).to.be.true; // jshint ignore:line
            });

            it('a segment template split into parts is refused', function () {
                expect(check('representation', mpd(period(videoSet({ template: ' k="2"' }))))).to.be.true; // jshint ignore:line
            });

            // dash.js turns the mode on when it initializes a track carrying the property and recomputes it from the
            // two attributes above when it selects the track's first representation, before any request. Text
            // initializes after video and audio, and their switches alone recompute it, so on a text track the
            // mode lasts until the first quality switch, alike in every member that declares it.
            describe('a DVB low-latency property', function () {
                const property = '<SupplementalProperty schemeIdUri="urn:dvb:dash:lowlatency:critical:2019" value="true"/>';

                it('on a video track is accepted', function () {
                    expect(check('max', mpd(period(videoSet({ set: property }))))).to.be.false; // jshint ignore:line
                });

                it('on a text track is accepted', function () {
                    const text = '<AdaptationSet mimeType="application/ttml+xml">' + property
                        + '<SegmentTemplate initialization="init.m4s" media="$Number$.ttml" duration="2"/>'
                        + '<Representation id="t0" bandwidth="100"/></AdaptationSet>';
                    expect(check('max', mpd(period(videoSet() + text)))).to.be.false; // jshint ignore:line
                });
            });

            it('segments declared complete, in one part, are accepted', function () {
                expect(check('max', mpd(period(videoSet({ template: ' availabilityTimeComplete="true" k="1"' })))))
                    .to.be.false; // jshint ignore:line
            });
        });

        // dash.js refreshes a static MPD that asks for it, at an interval and from an address the title chooses,
        // and a refreshed extended manifest would replace the defense in the middle of playback.
        describe('manifest refresh', function () {
            it('MPD@minimumUpdatePeriod is refused', function () {
                expect(check('representation', mpd(period(videoSet()), ' minimumUpdatePeriod="PT30S"'))).to.be.true; // jshint ignore:line
            });

            // dash.js reads a Location only to choose where a refresh fetches from, so on its own it changes nothing.
            it('a Location is accepted', function () {
                expect(check('max', mpd('<Location>https://example.com/next.mpd</Location>' + period(videoSet()))))
                    .to.be.false; // jshint ignore:line
            });

            // Likewise a PatchLocation, which a refresh fetches first and applies when it matches the MPD.
            it('a PatchLocation is accepted', function () {
                expect(check('max', mpd('<PatchLocation>https://example.com/p.mpp</PatchLocation>' + period(videoSet()))))
                    .to.be.false; // jshint ignore:line
            });
        });

        // ServiceDescriptionController applies these to a static presentation too, unless
        // streaming.applyServiceDescription is off.
        describe('service description', function () {
            const reporting = '<ClientDataReporting serviceLocations="a" adaptationSets="1"/>';
            const steering = '<ContentSteering>https://steer.example.com/</ContentSteering>';

            function described(inner) {
                return mpd('<ServiceDescription id="0">' + inner + '</ServiceDescription>' + period(videoSet()));
            }

            it('an operating bandwidth, which every member of a set can declare alike, is accepted', function () {
                expect(check('max', described('<OperatingBandwidth min="1000" max="4000000"/>')))
                    .to.be.false; // jshint ignore:line
            });

            it('client data reporting, which turns CMCD on with the MPD\'s parameters, is refused', function () {
                expect(check('representation', described(reporting))).to.be.true; // jshint ignore:line
            });

            it('client data reporting is refused while CMCD is on: it chooses the requests that carry it', function () {
                settings.update({ streaming: { cmcd: { enabled: true, applyParametersFromMpd: false } } });
                expect(check('representation', described(reporting))).to.be.true; // jshint ignore:line
            });

            it('client data reporting is accepted with CMCD off and the MPD\'s parameters not applied', function () {
                settings.update({ streaming: { cmcd: { enabled: false, applyParametersFromMpd: false } } });
                expect(check('max', described(reporting))).to.be.false; // jshint ignore:line
            });

            it('content steering is refused while content steering is applied', function () {
                expect(check('representation', described(steering))).to.be.true; // jshint ignore:line
            });

            it('content steering is accepted while content steering is not applied', function () {
                settings.update({ streaming: { applyContentSteering: false } });
                expect(check('max', described(steering))).to.be.false; // jshint ignore:line
            });

            it('both are accepted while service descriptions are not applied', function () {
                settings.update({ streaming: { applyServiceDescription: false } });
                expect(check('max', described(reporting + steering))).to.be.false; // jshint ignore:line
            });

            it('latency and playback rate, which act on live presentations only, are accepted', function () {
                expect(check('max', described('<Latency target="3000"/><PlaybackRate min="0.9" max="1.1"/>')))
                    .to.be.false; // jshint ignore:line
            });
        });

        // The MPD's own ContentSteering element does what a ServiceDescription's does, and dash.js prefers it;
        // streaming.applyServiceDescription does not reach it.
        describe('content steering on the MPD', function () {
            const steering = '<ContentSteering defaultServiceLocation="a">https://steer.example.com/</ContentSteering>';

            it('is refused while content steering is applied', function () {
                expect(check('representation', mpd(steering + period(videoSet())))).to.be.true; // jshint ignore:line
            });

            it('is refused while content steering is applied, whether service descriptions are or not', function () {
                settings.update({ streaming: { applyServiceDescription: false } });
                expect(check('representation', mpd(steering + period(videoSet())))).to.be.true; // jshint ignore:line
            });

            it('is accepted while content steering is not applied', function () {
                settings.update({ streaming: { applyContentSteering: false } });
                expect(check('max', mpd(steering + period(videoSet())))).to.be.false; // jshint ignore:line
            });
        });

        // The scheduler's buffer test, the mock buffer and the switch guard read a representation's segment
        // duration as nominal; a timeline's changes with every segment.
        describe('segment durations', function () {
            it('a timeline whose segments are not one duration is refused', function () {
                expect(check('representation', mpd(period(videoSet({ timeline: '<S t="0" d="2" r="2"/><S d="3"/><S d="2"/>' })))))
                    .to.be.true; // jshint ignore:line
            });

            it('a timeline of one duration and a shorter last segment is accepted', function () {
                expect(check('max', mpd(period(videoSet({ timeline: '<S t="0" d="2" r="3"/><S d="1"/>' })))))
                    .to.be.false; // jshint ignore:line
            });

            it('a timeline whose last segment is longer is refused', function () {
                expect(check('representation', mpd(period(videoSet({ timeline: '<S t="0" d="2" r="3"/><S d="3"/>' })))))
                    .to.be.true; // jshint ignore:line
            });
        });

        it('the plain static MPD is accepted in every mode', function () {
            ['representation', 'manifest', 'max'].forEach((mode) => {
                expect(check(mode, mpd(period(videoSet())))).to.be.false; // jshint ignore:line
            });
            expect(errorSpy.called).to.be.false; // jshint ignore:line
        });

        it('manifest and max refuse as well', function () {
            ['manifest', 'max'].forEach((mode) => {
                expect(check(mode, mpd(period(videoSet()), ' minimumUpdatePeriod="PT30S"'))).to.be.true; // jshint ignore:line
            });
        });

        it('strictMode false checks nothing', function () {
            expect(check(false, mpd(period(videoSet()), ' minimumUpdatePeriod="PT30S"'))).to.be.false; // jshint ignore:line
            expect(errorSpy.called).to.be.false; // jshint ignore:line
        });

        it('the refusal names every finding in one message and fires the strict mode error', function () {
            check('representation', mpd(period(videoSet({ template: ' k="2"' })), ' minimumUpdatePeriod="PT30S"'));
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
            expect(errors()).to.include('minimumUpdatePeriod');
            expect(errors()).to.include('v0');
        });
    });

    // SRC-12. CapabilitiesFilter removes what this device cannot decode after the post-parse gates have run,
    // and a title's resolution, codec, and frame rate are its own: a member that loses a rung plays another ladder
    // than its set, and a quality override naming a removed representation, or an index the removal moved, fetches
    // what the plan did not measure.
    describe('rejectIfFilteredRepresentations, after the device\'s capability check', function () {
        let eventBus, settings, handler, loggerSpy, errorSpy, listener;
        const dashParser = DashParser({}).create({ debug: new DebugMock() });
        const XML = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" minBufferTime="PT1S">'
            + '<Period id="p0" duration="PT10S"><AdaptationSet mimeType="video/mp4">'
            + '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s" duration="2" timescale="1"/>'
            + '<Representation id="v0" bandwidth="1000"/><Representation id="v1" bandwidth="2000"/>'
            + '<Representation id="v2" bandwidth="4000"/></AdaptationSet></Period></MPD>';

        function load(streams, strictMode = 'representation') {
            // A source keeps the strict mode it was accepted under (CFG-7).
            if (strictMode === false) {
                settings.update({ dodge: { strictMode } });
            }
            handler.tryProcessExtendedManifest(JSON.stringify({
                start: { mpd: XML, base_uri: 'https://example.com/' }, streams
            }), 'http://example.com/v.json');
            settings.update({ dodge: { strictMode } });
            const manifest = dashParser.parse(XML);
            expect(handler.rejectParsedManifest(manifest, 'http://example.com/v.json')).to.be.false; // jshint ignore:line
            return manifest;
        }

        function removeRepresentation(manifest, id) {
            const set = manifest.Period[0].AdaptationSet[0];
            set.Representation = set.Representation.filter(r => r.id !== id);
        }

        function entry(label, extra) {
            return Object.assign({ label, init: [{ buffer: true }], data: [{ index: 0, buffer: true }] }, extra || {});
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            loggerSpy = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
            };
            sinon.stub(Debug(context).getInstance(), 'getLogger').returns(loggerSpy);
            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });
            listener = {};
            errorSpy = sinon.spy();
            eventBus.on(Events.ERROR, errorSpy, listener);
        });

        afterEach(function () {
            eventBus.off(Events.ERROR, errorSpy, listener);
            settings.update({ dodge: { strictMode: false } });
            handler.reset();
        });

        it('nothing removed: accepted', function () {
            const manifest = load([entry('v0'), entry('v1'), entry('v2')]);
            expect(handler.rejectIfFilteredRepresentations(manifest)).to.be.false; // jshint ignore:line
            expect(errorSpy.called).to.be.false; // jshint ignore:line
        });

        it('a defended representation the device cannot decode is refused, and the application told', function () {
            const manifest = load([entry('v0'), entry('v1'), entry('v2')]);
            removeRepresentation(manifest, 'v2');
            expect(handler.rejectIfFilteredRepresentations(manifest)).to.be.true; // jshint ignore:line
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
            expect(loggerSpy.error.getCalls().map(c => c.args.join(' ')).join(' ')).to.include('v2');
        });

        it('a quality override naming a removed representation is refused', function () {
            const manifest = load([entry('v0'), entry('v1'), entry('v2', {
                init: [{ buffer: true }, { quality: 'v1', buffer: true }],
                data: [{ index: 0, quality: 'v1', buffer: true }]
            })]);
            removeRepresentation(manifest, 'v1');
            expect(handler.rejectIfFilteredRepresentations(manifest)).to.be.true; // jshint ignore:line
            // Named for the override too, not only for v1's own entry.
            const message = loggerSpy.error.getCalls().map(c => c.args.join(' ')).join(' ');
            expect(message).to.include('stream "v2" quality "v1" was removed');
        });

        it('an index quality the removal moves to another representation is refused', function () {
            const manifest = load([entry('v0'), entry('v1'), entry('v2', {
                init: [{ buffer: true }, { quality: 1, buffer: true }],
                data: [{ index: 0, quality: 1, buffer: true }]
            })]);
            // Removing v0 moves index 1 from v1 to v2.
            removeRepresentation(manifest, 'v0');
            expect(handler.rejectIfFilteredRepresentations(manifest)).to.be.true; // jshint ignore:line
            const message = loggerSpy.error.getCalls().map(c => c.args.join(' ')).join(' ');
            expect(message).to.include('quality 1');
            expect(message).to.include('"v2"');
        });

        it('strictMode false checks nothing', function () {
            const manifest = load([entry('v0'), entry('v1'), entry('v2')], false);
            removeRepresentation(manifest, 'v2');
            expect(handler.rejectIfFilteredRepresentations(manifest)).to.be.false; // jshint ignore:line
        });
    });

    describe('rejectParsedManifest, the single post-parse gate', function () {
        let eventBus, settings, handler, loggerSpy, errorSpy, listener;
        const dashParser = DashParser({}).create({ debug: new DebugMock() });

        const HEAD = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" minBufferTime="PT1S" type=';
        const RANGED = '<SegmentBase indexRange="0-999"><Initialization range="0-855"/></SegmentBase>';
        const TEMPLATE = '<SegmentTemplate initialization="init.m4s" media="$Number$.m4s" duration="2"/>';

        function mpd(type, repInner) {
            return HEAD + '"' + type + '"><Period id="p0" duration="PT10S">'
                + '<AdaptationSet mimeType="video/mp4">'
                + '<Representation id="v0" bandwidth="1000"><BaseURL>v.mp4</BaseURL>'
                + (repInner || '') + '</Representation>'
                + '</AdaptationSet></Period></MPD>';
        }

        function gate(strictMode, xml) {
            // ManifestLoader only reaches this gate for a source that was
            // accepted as an extended manifest, so register a matching one:
            // rejectIfManifestMismatch checks the MPD against what is stored.
            handler.tryProcessExtendedManifest(JSON.stringify({
                start: { mpd: xml, base_uri: 'https://example.com/' },
                streams: [{ label: 'v0', init: [{}], data: [{ index: 0, buffer: true }] }]
            }), 'http://example.com/v.json');
            settings.update({ dodge: { strictMode } });
            return handler.rejectParsedManifest(dashParser.parse(xml), 'http://example.com/v.json');
        }

        function rangeWarnings() {
            return loggerSpy.warn.getCalls().filter(c => c.args[0] && c.args[0].indexOf('range') !== -1);
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            loggerSpy = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
            };
            sinon.stub(Debug(context).getInstance(), 'getLogger').returns(loggerSpy);

            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, updateSettings: () => {} })
            });

            listener = {};
            errorSpy = sinon.spy();
            eventBus.on(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
        });

        afterEach(function () {
            eventBus.off(Events.INTERNAL_MANIFEST_LOADED, errorSpy, listener);
            settings.update({ dodge: { strictMode: false } });
            handler.reset();
        });

        // ManifestLoader calls this one function, so a new post-parse check is
        // added here rather than in the dash.js core.

        it('runs the dynamic gate', function () {
            expect(gate('representation', mpd('dynamic', RANGED))).to.be.true; // jshint ignore:line
            expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_DYNAMIC_MANIFEST_ERROR_CODE);
        });

        it('runs the same-origin media gate', function () {
            const xml = HEAD + '"static"><Period id="p0" duration="PT10S"><AdaptationSet mimeType="video/mp4">'
                + '<Representation id="v0" bandwidth="1000"><BaseURL>' + window.location.origin + '/v.mp4</BaseURL>'
                + TEMPLATE + '</Representation></AdaptationSet></Period></MPD>';
            expect(gate('max', xml)).to.be.true; // jshint ignore:line
            expect(loggerSpy.error.getCalls().some(c => c.args[0] && c.args[0].indexOf('origin') !== -1)).to.be.true; // jshint ignore:line
        });

        it('runs the range discovery gate', function () {
            expect(gate('max', mpd('static'))).to.be.true; // jshint ignore:line
            expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
        });

        it('runs the gate for MPD features that shape the plan\'s traffic', function () {
            const xml = HEAD + '"static" minimumUpdatePeriod="PT30S"><Period id="p0" duration="PT10S">'
                + '<AdaptationSet mimeType="video/mp4"><Representation id="v0" bandwidth="1000"><BaseURL>v.mp4</BaseURL>'
                + RANGED + '</Representation></AdaptationSet></Period></MPD>';
            expect(gate('representation', xml)).to.be.true; // jshint ignore:line
            expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
        });

        it('a static manifest addressed by a template passes every gate', function () {
            expect(gate('max', mpd('static', TEMPLATE))).to.be.false; // jshint ignore:line
            expect(errorSpy.called).to.be.false; // jshint ignore:line
            expect(rangeWarnings().length).to.equal(0);
        });

        // A rejected manifest is not played, so the later gates have nothing to
        // report on and must not add a second diagnostic for the same source.
        // Real thumbnail tracks carry no initialization, and a sidecar
        // subtitle is one file: neither is ever probed.
        describe('with the tracks dash.js does not probe', function () {
            const VIDEO = '<AdaptationSet mimeType="video/mp4"><Representation id="v0" bandwidth="1000">'
                + TEMPLATE + '</Representation></AdaptationSet>';
            const THUMBNAILS = '<AdaptationSet mimeType="image/jpeg" contentType="image">'
                + '<EssentialProperty schemeIdUri="http://dashif.org/guidelines/thumbnail_tile" value="10x1"/>'
                + '<SegmentTemplate media="$RepresentationID$/tile_$Number$.jpg" duration="4"/>'
                + '<Representation id="thumbs" bandwidth="10000" width="3200" height="180"/></AdaptationSet>';
            const SIDECAR = '<AdaptationSet mimeType="text/vtt" contentType="text">'
                + '<Representation id="t0" bandwidth="1000"><BaseURL>en.vtt</BaseURL></Representation>'
                + '</AdaptationSet>';

            function period(body) {
                return HEAD + '"static"><Period id="p0" duration="PT10S">' + body + '</Period></MPD>';
            }

            function gateWith(strictMode, xml, streams) {
                handler.tryProcessExtendedManifest(JSON.stringify({
                    start: { mpd: xml, base_uri: 'https://example.com/' },
                    streams: streams
                }), 'http://example.com/v.json');
                settings.update({ dodge: { strictMode } });
                return handler.rejectParsedManifest(dashParser.parse(xml), 'http://example.com/v.json');
            }

            it('a thumbnail track without an initialization plays under the default strict mode', function () {
                const streams = [{ label: 'v0', init: [{}], data: [{ index: 0, buffer: true }] }];
                expect(gateWith('representation', period(VIDEO + THUMBNAILS), streams)).to.be.false; // jshint ignore:line
                expect(errorSpy.called).to.be.false; // jshint ignore:line
            });

            it('a sidecar text track with init cycles of its own passes every gate under max', function () {
                const streams = [
                    { label: 'v0', init: [{}], data: [{ index: 0, buffer: true }] },
                    { label: 't0', init: [{ buffer: true }] }
                ];
                expect(gateWith('max', period(VIDEO + SIDECAR), streams)).to.be.false; // jshint ignore:line
                expect(errorSpy.called).to.be.false; // jshint ignore:line
            });
        });

        it('stops at the first rejection', function () {
            expect(gate('representation', mpd('dynamic'))).to.be.true; // jshint ignore:line
            expect(errorSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(errorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_DYNAMIC_MANIFEST_ERROR_CODE);
            expect(rangeWarnings().length).to.equal(0);
        });

        it('a non-blocking warning still lets the manifest through', function () {
            expect(gate('representation', mpd('static', RANGED))).to.be.false; // jshint ignore:line
            expect(loggerSpy.warn.getCalls().filter(c => c.args[0] && c.args[0].indexOf('index') !== -1).length).to.equal(1);
            expect(errorSpy.called).to.be.false; // jshint ignore:line
        });
    });

    describe('_createDataChunk via _onFragmentLoadingCompleted', function () {
        let handler, eventBus, settings;
        let loadedSpy, testListener;

        function makeRequest(overrides) {
            return Object.assign({
                full: true, padding: false, buffer: true, trail: false,
                index: 5, mediaType: 'video', type: 'MediaSegment', quality: 3,
                duration: 4, startTime: 20, mediaStartTime: 20,
                originalRange: null, range: null, bandwidth: 1000,
                adaptationIndex: 0, timescale: 1,
                availabilityStartTime: 0, availabilityEndTime: Infinity,
                availabilityTimeComplete: true, wallStartTime: 0,
                replacementNumber: 5, replacementTime: 0,
                representation: {
                    id: 'rep0', bandwidth: 1000,
                    adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                    mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
                },
                isInitializationRequest: () => false,
            }, overrides || {});
        }

        function triggerFragmentLoaded(request, responseBytes) {
            const e = {
                sender: { context: 'test' },
                request,
                response: responseBytes || new ArrayBuffer(8),
                error: null,
            };
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, e, { streamId: 'stream-1' });
            return e;
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context)
            });
            handler.registerEvents();

            testListener = {};
            loadedSpy = sinon.spy();
            eventBus.on(Events.MEDIA_FRAGMENT_LOADED, loadedSpy, testListener);
        });

        afterEach(function () {
            eventBus.off(Events.MEDIA_FRAGMENT_LOADED, loadedSpy, testListener);
            handler.reset();
        });

        it('populates chunk fields from request properties', function () {
            triggerFragmentLoaded(makeRequest());
            expect(loadedSpy.calledOnce).to.be.true; // jshint ignore:line
            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(chunk.streamId).to.equal('stream-1');
            expect(chunk.segmentType).to.equal('MediaSegment');
            expect(chunk.start).to.equal(20);
            expect(chunk.duration).to.equal(4);
            expect(chunk.end).to.equal(24);
            expect(chunk.index).to.equal(5);
            expect(chunk.quality).to.equal(3);
            expect(chunk.representation.id).to.equal('rep0');
        });

        it('homeRepresentationId defaults to null when not set on request', function () {
            triggerFragmentLoaded(makeRequest());
            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(chunk.homeRepresentationId).to.be.null; // jshint ignore:line
        });

        it('homeRepresentationId is set when present on request', function () {
            triggerFragmentLoaded(makeRequest({ homeRepresentationId: 'video_500k' }));
            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(chunk.homeRepresentationId).to.equal('video_500k');
        });

        it('endFragment is true for full buffered segments', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true }));
            const chunk = loadedSpy.firstCall.args[0].chunk;
            expect(chunk.endFragment).to.be.true; // jshint ignore:line
        });
    });

    describe('getStreamStats', function () {
        let handler, eventBus, settings;

        function makeRequest(overrides) {
            return Object.assign({
                full: false, padding: false, buffer: false, trail: false,
                index: 0, mediaType: 'video', type: 'MediaSegment', quality: 0,
                duration: 4, startTime: 0, mediaStartTime: 0,
                originalRange: null, range: null, bandwidth: 1000,
                adaptationIndex: 0, timescale: 1,
                availabilityStartTime: 0, availabilityEndTime: Infinity,
                availabilityTimeComplete: true, wallStartTime: 0,
                replacementNumber: 0, replacementTime: 0,
                representation: {
                    id: 'rep0', bandwidth: 1000,
                    adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                    mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
                },
                isInitializationRequest: () => false,
            }, overrides || {});
        }

        function triggerFragmentLoaded(request, streamId) {
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                sender: { context: 'test' },
                request,
                response: new ArrayBuffer(8),
                error: null,
            }, { streamId: streamId || 'stream-1' });
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context)
            });
            handler.registerEvents();
        });

        afterEach(function () {
            handler.reset();
        });

        it('returns zeros for unknown streamId', function () {
            const stats = handler.getStreamStats('nonexistent-stream');
            expect(stats.partialSegments).to.equal(0);
            expect(stats.pendingInit).to.equal(0);
            expect(stats.pendingMedia).to.equal(0);
        });

        it('returns correct counts after partials and pending segments accumulate', function () {
            // Add a partial (non-full, non-padding)
            triggerFragmentLoaded(makeRequest({ full: false, padding: false }));
            expect(handler.getStreamStats('stream-1').partialSegments).to.equal(1);

            // Add a pending media (full without buffer) - this also consumes the partial
            triggerFragmentLoaded(makeRequest({ full: true, buffer: false, index: 0 }));
            expect(handler.getStreamStats('stream-1').pendingMedia).to.equal(1);
            // The partial was consumed during assembly, so partialSegments should be 0
            expect(handler.getStreamStats('stream-1').partialSegments).to.equal(0);
        });

        it('tracks streams independently by streamId', function () {
            triggerFragmentLoaded(makeRequest({ full: false, padding: false }), 'stream-1');

            // stream-2 needs its own representation with matching streamInfo
            triggerFragmentLoaded(makeRequest({
                full: false, padding: false,
                representation: {
                    id: 'rep0', bandwidth: 1000,
                    adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                    mediaInfo: { type: 'video', streamInfo: { id: 'stream-2' } }
                },
            }), 'stream-2');

            expect(handler.getStreamStats('stream-1').partialSegments).to.equal(1);
            expect(handler.getStreamStats('stream-2').partialSegments).to.equal(1);
        });
    });
    
    describe('Error fragment stalling, _onFragmentLoadingCompleted', function () {
        let handler, eventBus, settings, scheduleControllers;
        let mediaLoadedSpy, partialSpy, paddingSpy, initLoadedSpy, testListener;

        function makeRequest(overrides) {
            return Object.assign({
                full: true, padding: false, buffer: true, trail: false,
                index: 0, mediaType: 'video', type: 'MediaSegment', quality: 0,
                duration: 4, startTime: 0, mediaStartTime: 0,
                originalRange: null, range: null, bandwidth: 1000,
                adaptationIndex: 0, timescale: 1,
                availabilityStartTime: 0, availabilityEndTime: Infinity,
                availabilityTimeComplete: true, wallStartTime: 0,
                replacementNumber: 0, replacementTime: 0,
                url: 'https://example.com/seg.m4s',
                representation: {
                    id: 'rep0', bandwidth: 1000,
                    adaptation: { index: 0, period: { index: 0, start: 0, duration: 100 } },
                    mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } }
                },
                isInitializationRequest: () => false,
            }, overrides || {});
        }

        function triggerFragmentLoaded(request, error) {
            const e = {
                sender: { context: 'test' },
                request,
                response: new ArrayBuffer(8),
                error: error || null,
            };
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED, e, { streamId: 'stream-1' });
            return e;
        }

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();

            scheduleControllers = {};
            const processors = ['video', 'audio', 'text'].map((type) => {
                scheduleControllers[type] = { startScheduleTimer: sinon.stub(), setShouldCheckPlaybackQuality: sinon.stub() };
                return { getType: () => type, getScheduleController: () => scheduleControllers[type] };
            });
            handler = DodgeHandler(context).create({
                eventBus, events: Events, settings,
                streamController: streamControllerMock({ getActiveStreamProcessors: () => processors }),
                mediaPlayer: mediaPlayerMock(context)
            });
            handler.registerEvents();

            testListener = {};
            mediaLoadedSpy = sinon.spy();
            partialSpy = sinon.spy();
            paddingSpy = sinon.spy();
            initLoadedSpy = sinon.spy();
            eventBus.on(Events.MEDIA_FRAGMENT_LOADED, mediaLoadedSpy, testListener);
            eventBus.on(Events.MEDIA_FRAGMENT_PARTIAL, partialSpy, testListener);
            eventBus.on(Events.PADDING_LOADED, paddingSpy, testListener);
            eventBus.on(Events.INIT_FRAGMENT_LOADED, initLoadedSpy, testListener);
        });

        afterEach(function () {
            eventBus.off(Events.MEDIA_FRAGMENT_LOADED, mediaLoadedSpy, testListener);
            eventBus.off(Events.MEDIA_FRAGMENT_PARTIAL, partialSpy, testListener);
            eventBus.off(Events.PADDING_LOADED, paddingSpy, testListener);
            eventBus.off(Events.INIT_FRAGMENT_LOADED, initLoadedSpy, testListener);
            handler.reset();
        });

        it('errored Dodge request does not fire any Dodge events', function () {
            triggerFragmentLoaded(makeRequest({ full: true, buffer: true }), new Error('network'));
            expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
            expect(partialSpy.called).to.be.false; // jshint ignore:line
            expect(paddingSpy.called).to.be.false; // jshint ignore:line
            expect(initLoadedSpy.called).to.be.false; // jshint ignore:line
        });

        it('errored Dodge request does not accumulate partial segments', function () {
            triggerFragmentLoaded(makeRequest({ full: false, buffer: false }), new Error('network'));
            expect(handler.getStreamStats('stream-1').partialSegments).to.equal(0);
        });

        it('errored vanilla request passes through without sender nulling', function () {
            const e = triggerFragmentLoaded(makeRequest({ full: undefined, padding: undefined }), new Error('network'));
            expect(e.sender).to.not.be.null; // jshint ignore:line
            expect(mediaLoadedSpy.called).to.be.false; // jshint ignore:line
        });

        // StreamProcessor._onFragmentLoadingCompleted does not read e.sender,
        // so nulling it does not stop _handleFragmentLoadingError. That handler is
        // gated on exactly the expression asserted below. Left open, it rebuilds
        // a request every time the retry fails, which loops forever.
        it('errored Dodge media request: StreamProcessor\'s error handler guard cannot fire', function () {
            const e = triggerFragmentLoaded(
                makeRequest({ full: true, serviceLocation: 'https://example.com/' }),
                new Error('network'));
            expect(Boolean(e.error && e.request.serviceLocation)).to.be.false; // jshint ignore:line
        });

        it('errored Dodge init request: StreamProcessor\'s error handler guard cannot fire', function () {
            const e = triggerFragmentLoaded(
                makeRequest({
                    full: true,
                    type: 'InitializationSegment',
                    isInitializationRequest: () => true,
                    serviceLocation: 'https://example.com/'
                }),
                new Error('network'));
            expect(Boolean(e.error && e.request.serviceLocation)).to.be.false; // jshint ignore:line
        });

        // STALL-3: a request that failed after HTTPLoader's retries is requested again, after dash.js's retry
        // interval for its type: the DashHandler override builds it again from the plan at the same place.
        it('errored Dodge request records no stall: its stream is scheduled again after the retry interval', function () {
            triggerFragmentLoaded(makeRequest(), { code: 1 });
            expect(handler.isStalled('stream-1', 'video')).to.be.false; // jshint ignore:line
            expect(scheduleControllers.video.startScheduleTimer.calledOnceWith(1000)).to.be.true; // jshint ignore:line
            expect(scheduleControllers.audio.startScheduleTimer.called).to.be.false; // jshint ignore:line
        });

        it('the retry waits the retry interval set for the request\'s type', function () {
            settings.update({ streaming: { retryIntervals: { InitializationSegment: 2500 } } });
            triggerFragmentLoaded(makeRequest({ type: 'InitializationSegment', isInitializationRequest: () => true }),
                { code: 1 });
            expect(scheduleControllers.video.startScheduleTimer.calledOnceWith(2500)).to.be.true; // jshint ignore:line
        });

        it('the stall is scoped to the media type that failed', function () {
            handler.recordStall('stream-1', 'video');
            expect(handler.isStalled('stream-1', 'video')).to.be.true; // jshint ignore:line
            expect(handler.isStalled('stream-1', 'audio')).to.be.false; // jshint ignore:line
            expect(handler.isStalled('stream-1', 'text')).to.be.false; // jshint ignore:line
        });

        it('the stall is scoped to the stream that failed', function () {
            handler.recordStall('stream-1', 'video');
            expect(handler.isStalled('stream-2', 'video')).to.be.false; // jshint ignore:line
        });

        it('a text download failure is scheduled again like any other media type', function () {
            const request = makeRequest({ mediaType: 'text' });
            request.representation.mediaInfo.type = 'text';
            triggerFragmentLoaded(request, { code: 1 });
            expect(handler.isStalled('stream-1', 'text')).to.be.false; // jshint ignore:line
            expect(scheduleControllers.text.startScheduleTimer.calledOnceWith(1000)).to.be.true; // jshint ignore:line
        });

        it('a successful Dodge request records no stall', function () {
            triggerFragmentLoaded(makeRequest());
            expect(handler.isStalled('stream-1', 'video')).to.be.false; // jshint ignore:line
        });

        it('an errored vanilla request records no stall, and leaves its scheduling to dash.js', function () {
            triggerFragmentLoaded(makeRequest({ full: undefined, padding: undefined }), { code: 1 });
            expect(handler.isStalled('stream-1', 'video')).to.be.false; // jshint ignore:line
            expect(scheduleControllers.video.startScheduleTimer.called).to.be.false; // jshint ignore:line
        });

        it('reset clears the recorded stalls', function () {
            handler.recordStall('stream-1', 'video');
            handler.reset();
            expect(handler.isStalled('stream-1', 'video')).to.be.false; // jshint ignore:line
        });

        it('errored Dodge request leaves e.error intact for application listeners', function () {
            const e = triggerFragmentLoaded(
                makeRequest({ full: true, serviceLocation: 'https://example.com/' }),
                new Error('network'));
            expect(e.error).to.be.an('error');
        });

        it('errored vanilla request keeps its service location', function () {
            const e = triggerFragmentLoaded(
                makeRequest({ full: undefined, padding: undefined, serviceLocation: 'https://example.com/' }),
                new Error('network'));
            expect(e.request.serviceLocation).to.equal('https://example.com/');
        });

        it('successful Dodge request keeps its service location', function () {
            const e = triggerFragmentLoaded(
                makeRequest({ full: true, buffer: true, serviceLocation: 'https://example.com/' }));
            expect(e.request.serviceLocation).to.equal('https://example.com/');
        });
    });

    // The refusal reaching the application

    describe('strict mode error reporting', function () {
        let eventBus, settings, publicErrorSpy, internalSpy, listener;

        beforeEach(function () {
            eventBus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: 'manifest' } });

            listener = {};
            publicErrorSpy = sinon.spy();
            internalSpy = sinon.spy();
            eventBus.on(Events.ERROR, publicErrorSpy, listener);
            eventBus.on(Events.INTERNAL_MANIFEST_LOADED, internalSpy, listener);
        });

        afterEach(function () {
            eventBus.off(Events.ERROR, publicErrorSpy, listener);
            eventBus.off(Events.INTERNAL_MANIFEST_LOADED, internalSpy, listener);
            settings.update({ dodge: { strictMode: false } });
        });

        it('a refusal fires the public ERROR event, not only the internal one', function () {
            dodgeHandler.tryProcessExtendedManifest('<MPD/>', 'http://example.com/video.mpd');

            expect(publicErrorSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(publicErrorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
        });

        it('the public error carries the same message as the internal one', function () {
            const url = 'http://example.com/video.mpd';
            dodgeHandler.tryProcessExtendedManifest('<MPD/>', url);

            const publicError = publicErrorSpy.firstCall.args[0].error;
            expect(publicError.message).to.equal(internalSpy.firstCall.args[0].error.message);
            expect(publicError.message).to.include(url);
        });

        it('a manifest that is refused after parsing also reports', function () {
            // The gates that run on the parsed manifest go through the same
            // funnel, so a coverage gap has to reach the application too.
            const manifest = {
                Period: [{
                    AdaptationSet: [{
                        mimeType: 'video/mp4',
                        Representation: [{ id: 'v0' }]
                    }]
                }]
            };
            dodgeHandler.tryProcessExtendedManifest(JSON.stringify({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'other', init: [{ buffer: true }], data: [{ index: 0, buffer: true }] }]
            }), 'http://example.com/video.exmfst.json');
            publicErrorSpy.resetHistory();

            dodgeHandler.rejectParsedManifest(manifest, 'http://example.com/video.exmfst.json');

            expect(publicErrorSpy.calledOnce).to.be.true; // jshint ignore:line
            expect(publicErrorSpy.firstCall.args[0].error.code).to.equal(DodgeErrors.DODGE_STRICT_MODE_ERROR_CODE);
        });

        it('a source that is accepted reports nothing', function () {
            dodgeHandler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()), 'http://example.com/valid.exmfst.json');

            expect(publicErrorSpy.called).to.be.false; // jshint ignore:line
        });
    });

    // Logger wiring across the bundle boundary

    describe('logger wiring', function () {

        function makeRecordingDebug() {
            const logger = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(),
                info: sinon.spy(), debug: sinon.spy()
            };
            return { logger, debug: { getLogger: sinon.stub().returns(logger) } };
        }

        function createHandler(mediaPlayer) {
            const ctx = createDodgeContext();
            const ctxSettings = Settings(ctx).getInstance();
            ctxSettings.update({ dodge: { strictMode: 'manifest' } });
            return DodgeHandler(ctx).create({
                eventBus: EventBus(ctx).getInstance(),
                events: Events,
                settings: ctxSettings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(ctx, mediaPlayer)
            });
        }

        function errorsMatching(logger, text) {
            return logger.error.getCalls().filter(c => String(c.args[0]).indexOf(text) !== -1);
        }

        it('logs through the player\'s Debug instance, not the copy in the Dodge bundle', function () {
            const recording = makeRecordingDebug();
            const handler = createHandler({ extend: () => {}, getDebug: () => recording.debug });

            handler.tryProcessExtendedManifest('<MPD/>', 'https://example.com/source.mpd');

            expect(errorsMatching(recording.logger, 'Dodge strict mode is enabled')).to.have.lengthOf(1);
        });

        it('records the player\'s Settings for the loader overrides', function () {
            const ctx = createDodgeContext();
            const playerSettings = Settings(createDodgeContext()).getInstance();
            expect(playerSettings).to.not.equal(Settings(ctx).getInstance());

            const handler = DodgeHandler(ctx).create({
                eventBus: EventBus(ctx).getInstance(),
                events: Events,
                settings: playerSettings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(ctx, { extend: () => {}, getDebug: () => Debug(ctx).getInstance() })
            });

            expect(handler).to.exist; // jshint ignore:line
            expect(getDodgeSettings(ctx)).to.equal(playerSettings);
        });

        it('the defense registry logs through that same instance', function () {
            const recording = makeRecordingDebug();
            const handler = createHandler({ extend: () => {}, getDebug: () => recording.debug });

            // A stream entry with no label: rejected by DefenseRegistry, which
            // is a separate singleton and needs the same instance to be heard.
            handler.tryProcessExtendedManifest(
                JSON.stringify({ start: { mpd: '<MPD/>', base_uri: 'https://example.com/' }, streams: [{}] }),
                'https://example.com/source.json');

            expect(errorsMatching(recording.logger, 'Extended manifest rejected')).to.have.lengthOf.at.least(1);
        });

        it('falls back to the context Debug when the player exposes none', function () {
            const ctx = createDodgeContext();
            const logger = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(),
                info: sinon.spy(), debug: sinon.spy()
            };
            const ctxSettings = Settings(ctx).getInstance();
            ctxSettings.update({ dodge: { strictMode: 'manifest' } });
            sinon.stub(Debug(ctx).getInstance(), 'getLogger').returns(logger);

            const handler = DodgeHandler(ctx).create({
                eventBus: EventBus(ctx).getInstance(),
                events: Events,
                settings: ctxSettings,
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(ctx)
            });
            handler.tryProcessExtendedManifest('<MPD/>', 'https://example.com/source.mpd');

            expect(errorsMatching(logger, 'Dodge strict mode is enabled')).to.have.lengthOf(1);
        });
    });


    // PACE-11: the clock a defended stream's buffer level is measured against.
    describe('the playhead clock', function () {
        let bus, timers;

        function now() {
            return Date.now() / 1000;
        }

        beforeEach(function () {
            timers = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date'] });
            bus = EventBus(context).getInstance();
            dodgeHandler.registerEvents();
        });

        afterEach(function () {
            timers.restore();
        });

        // The clock stands until a media type has said where its media ends, as a defended stream does at its first
        // level update after its first request (PACE-11).
        function reportMedia() {
            dodgeHandler.getPlayheadClock().setEnd('video', 60);
        }

        it('starts where playback starts', function () {
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.NaN; // jshint ignore:line
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 4 });
            reportMedia();
            timers.tick(1500);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.closeTo(5.5, 1e-9);
        });

        // The element starts once its own appends are in, a moment each member's segments set; playback is asked
        // for (dash.js's play(), the element's `play`) at a moment the plan sets (PACE-11).
        it('starts where playback is asked for, not where the element starts playing', function () {
            bus.trigger(Events.PLAYBACK_STARTED, { startTime: 4 });
            reportMedia();
            timers.tick(300);
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 4 });
            timers.tick(1200);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.closeTo(5.5, 1e-9);
        });

        // dash.js starts the presentation at a time the MPD and the application set (INITIAL_STREAM_SWITCH), the same
        // in every member. Where a member's first frame lies past it, dash.js moves the element there before
        // playback; with a start level, playback is asked for only after that move, and the clock started at each
        // member's own first frame, ahead of a set-mate's by as much for the whole session.
        it('starts where dash.js starts the presentation, not where the element stands when playback is asked for', function () {
            bus.trigger(Events.INITIAL_STREAM_SWITCH, { startTime: 0 });
            bus.trigger(Events.PLAYBACK_STARTED, { startTime: 0.04 });
            reportMedia();
            timers.tick(1500);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.closeTo(1.5, 1e-9);
        });

        it('starts at the target of a seek of the viewer\'s made before playback', function () {
            bus.trigger(Events.INITIAL_STREAM_SWITCH, { startTime: 0 });
            bus.trigger(Events.PLAYBACK_SEEKING, { seekTime: 30 });
            bus.trigger(Events.PLAYBACK_STARTED, { startTime: 30.04 });
            reportMedia();
            timers.tick(1500);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.closeTo(31.5, 1e-9);
        });

        // Where the clock will start, for the level a stream reports before playback.
        it('says where the clock will start: the presentation\'s start, or a viewer\'s seek made before playback', function () {
            expect(dodgeHandler.getClockStartInSeconds()).to.be.NaN; // jshint ignore:line
            bus.trigger(Events.INITIAL_STREAM_SWITCH, { startTime: 0 });
            expect(dodgeHandler.getClockStartInSeconds()).to.equal(0);
            bus.trigger(Events.PLAYBACK_SEEKING, { seekTime: 30 });
            expect(dodgeHandler.getClockStartInSeconds()).to.equal(30);
        });

        // The start applies before the first play of a source only. Read afterwards, it would have the level of a
        // stream whose clock is forgotten during playback (a manifest refreshed under strictMode false) measured from
        // where the presentation started, and the clock anchored there again at the next `playing`.
        it('says no start once playback has begun', function () {
            bus.trigger(Events.INITIAL_STREAM_SWITCH, { startTime: 0 });
            bus.trigger(Events.PLAYBACK_STARTED, { startTime: 0.04 });
            expect(dodgeHandler.getClockStartInSeconds()).to.be.NaN; // jshint ignore:line
        });

        it('anchors at the element where the clock is forgotten during playback', function () {
            bus.trigger(Events.INITIAL_STREAM_SWITCH, { startTime: 0 });
            bus.trigger(Events.PLAYBACK_STARTED, { startTime: 0.04 });
            timers.tick(30000);
            dodgeHandler.getPlayheadClock().forget();
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 30.02 });
            reportMedia();
            timers.tick(1000);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.closeTo(31.02, 1e-9);
        });

        it('says the start again for the next source', function () {
            bus.trigger(Events.INITIAL_STREAM_SWITCH, { startTime: 0 });
            bus.trigger(Events.PLAYBACK_STARTED, { startTime: 0.04 });
            bus.trigger(Events.STREAM_TEARDOWN_COMPLETE, {});
            bus.trigger(Events.INITIAL_STREAM_SWITCH, { startTime: 5 });
            expect(dodgeHandler.getClockStartInSeconds()).to.equal(5);
        });

        it('starts where the element plays where dash.js has not said where the presentation starts', function () {
            bus.trigger(Events.PLAYBACK_STARTED, { startTime: 0.04 });
            reportMedia();
            timers.tick(1500);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.closeTo(1.54, 1e-9);
        });

        // A player plays on without text once text is switched off, and dash.js stops reporting the text level
        // then: the clock waits for text only while the player has text enabled.
        it('waits for text only while the player has text enabled', function () {
            let isTextEnabled = true;
            dodgeHandler.reset();
            dodgeHandler = DodgeHandler(context).create({
                eventBus: bus, events: Events, settings: Settings(context).getInstance(), streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context, { extend: () => {}, isTextEnabled: () => isTextEnabled })
            });
            dodgeHandler.registerEvents();
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            const playheadClock = dodgeHandler.getPlayheadClock();
            playheadClock.setEnd('video', 20);
            playheadClock.setEnd('text', 1);
            timers.tick(5000);
            expect(playheadClock.getTime(now())).to.be.closeTo(1, 1e-9);
            isTextEnabled = false;
            timers.tick(2000);
            expect(playheadClock.getTime(now())).to.be.closeTo(3, 1e-9);
        });

        // How far back every member still has its media is measured from where the clock stood when a seek of the
        // viewer's moved it (SW-12).
        it('keeps where it stood when a seek of the viewer\'s moved it', function () {
            expect(dodgeHandler.getViewerSeekFrom()).to.be.NaN; // jshint ignore:line
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            reportMedia();
            timers.tick(30000);
            bus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 5 });
            expect(dodgeHandler.getViewerSeekFrom()).to.be.closeTo(30, 1e-9);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.equal(5);
        });

        it('leaves where it stood unknown at a seek before playback starts, and forgets it at a reset', function () {
            bus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 5 });
            expect(dodgeHandler.getViewerSeekFrom()).to.be.NaN; // jshint ignore:line
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 5 });
            reportMedia();
            timers.tick(10000);
            bus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 2 });
            expect(dodgeHandler.getViewerSeekFrom()).to.be.closeTo(15, 1e-9);
            dodgeHandler.reset();
            expect(dodgeHandler.getViewerSeekFrom()).to.be.NaN; // jshint ignore:line
        });

        it('stands still while playback is paused', function () {
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            reportMedia();
            timers.tick(1000);
            bus.trigger(Events.PLAYBACK_PAUSED, { ended: false });
            timers.tick(5000);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.closeTo(1, 1e-9);
        });

        it('runs at the playback rate', function () {
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            reportMedia();
            bus.trigger(Events.PLAYBACK_RATE_CHANGED, { playbackRate: 2 });
            timers.tick(1000);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.closeTo(2, 1e-9);
        });

        // PLAY-3: a synthetic stall halts the real playhead with a rate of 0 when a member's own
        // media runs out; the clock stops where a player without holes would, at the buffer's
        // nominal end, so it runs on.
        it('runs on through a synthetic stall\'s rate of 0', function () {
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            reportMedia();
            timers.tick(1000);
            bus.trigger(Events.PLAYBACK_RATE_CHANGED, { playbackRate: 0 });
            timers.tick(1000);
            bus.trigger(Events.PLAYBACK_RATE_CHANGED, { playbackRate: 1 });
            timers.tick(1000);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.closeTo(3, 1e-9);
        });

        // PACE-11: the element plays again once the member's own appends of the target's segment are in;
        // the clock waits for the media released after the seek instead.
        it('a seek of the viewer\'s moves it to the target at once, where it waits for media', function () {
            const clock = dodgeHandler.getPlayheadClock();
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            clock.setEnd('video', 12);
            timers.tick(1000);
            bus.trigger(Events.PLAYBACK_SEEKING, { seekTime: 60, streamId: 'stream-1' });
            expect(clock.getTime(now())).to.be.closeTo(60, 1e-9);
            timers.tick(500);
            expect(clock.getTime(now())).to.be.closeTo(60, 1e-9);
            clock.setEnd('video', 62);
            timers.tick(300);
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 60 });
            timers.tick(700);
            expect(clock.getTime(now())).to.be.closeTo(61, 1e-9);
        });

        it('a seek before playback starts leaves it to start where playback is asked for', function () {
            bus.trigger(Events.PLAYBACK_SEEKING, { seekTime: 30, streamId: 'stream-1' });
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.NaN; // jshint ignore:line
            bus.trigger(Events.PLAYBACK_STARTED, { startTime: 30 });
            reportMedia();
            timers.tick(1000);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.closeTo(31, 1e-9);
        });

        it('a torn-down source forgets it', function () {
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            bus.trigger(Events.STREAM_TEARDOWN_COMPLETE);
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.NaN; // jshint ignore:line
        });

        it('a new extended manifest forgets it', function () {
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            dodgeHandler.tryProcessExtendedManifest(JSON.stringify(makeValidManifest()));
            expect(dodgeHandler.getPlayheadClock().getTime(now())).to.be.NaN; // jshint ignore:line
        });
    });

    // A defended stream that resumes several bursts back on a switch switches up only once its buffer covers the
    // refetch. ABR proposes 4 Mbps from 1 Mbps; shouldHoldSwitch says which switches wait.
    describe('applySwitchGuard, the switch ABR\'s check makes', function () {
        const reps = [1000000, 2000000, 4000000].map((bandwidth) => ({
            id: 'video_' + bandwidth / 1000 + 'k', bandwidth, mediaInfo: { type: 'video' }
        }));
        let held, seen;

        function guard() {
            return dodgeHandler.applySwitchGuard({
                streamId: 'stream-1', type: 'video', from: reps[0], to: reps[2],
                abrController: { getPossibleVoRepresentationsFilteredBySettings: () => reps.slice().reverse() },
                dashMetrics: { getCurrentBufferLevel: (type) => type === 'video' ? 7.25 : NaN },
                throughputController: {
                    getSafeAverageThroughput: (type) => type === 'video' ? 9000 : NaN,
                    getAverageLatency: (type) => type === 'video' ? 12 : NaN
                }
            });
        }

        beforeEach(function () {
            held = new Set();
            seen = [];
            dodgeHandler.shouldHoldSwitch = (streamId, type, from, to, abrInputs) => {
                seen.push({ streamId, type, from: from.id, to: to.id, abrInputs });
                return held.has(to.id);
            };
        });

        it('switches as the rules say when the guard holds nothing', function () {
            expect(guard()).to.equal(reps[2]);
        });

        it('switches to the highest representation in between whose switch the buffer covers', function () {
            held.add('video_4000k');
            expect(guard()).to.equal(reps[1]);
        });

        it('stays when every switch up waits', function () {
            held.add('video_4000k');
            held.add('video_2000k');
            expect(guard()).to.equal(reps[0]);
        });

        // The guard prices a switch against the level the scheduler reads, which for a defended stream is measured
        // against the playhead clock and so is the same in every member of a set, and against what ABR reads of the
        // network.
        it('hands the guard the buffer level the scheduler reads, and ABR\'s throughput and latency', function () {
            guard();
            expect(seen).to.deep.equal([{ streamId: 'stream-1', type: 'video', from: 'video_1000k', to: 'video_4000k',
                abrInputs: { bufferLevel: 7.25, throughputInKbit: 9000, latencyInMs: 12 } }]);
        });
    });

    describe('shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb', function () {
        let handler, bus, settings;

        // Two qualities of one plan: a burst a segment of 2 s, each carrying the next
        // segment's first piece, so a switch resumes a burst back (prefetchBursts 1).
        // With the cursor at cycle 4 (segments 0 and 1 released), a switch fetches
        // cycles 2 to 5 of the new quality, four requests of 50 kB, before segment
        // 2 is released, after its init cycle: at 1600 kbit/s and 50 ms a request, 1.25 s.
        function rung(label, prefetchBursts) {
            const stream = {
                label,
                init: [{ range: '0-855' }],
                data: [
                    { index: 0, range: '0-99999' },
                    { index: 1, range: '0-49999', buffer: [0] },
                    { index: 1, range: '50000-99999' },
                    { index: 2, range: '0-49999', buffer: [1] },
                    { index: 2, range: '50000-99999' },
                    { index: 3, range: '0-49999', buffer: [2] },
                    { index: 3, range: '50000-99999' },
                    { index: 4, range: '0-49999', buffer: [3] },
                    { index: 4, range: '50000-99999', buffer: [4] }
                ]
            };
            if (prefetchBursts !== undefined) {
                stream.prefetchBursts = prefetchBursts;
            }
            return stream;
        }

        function load(prefetchBursts) {
            handler.tryProcessExtendedManifest(JSON.stringify({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [rung('video_1000k', prefetchBursts), rung('video_2000k', prefetchBursts)]
            }));
        }

        function representation(id, bandwidth) {
            return { id, bandwidth, segmentDuration: 2, adaptation: { index: 0, period: { index: 0 } } };
        }

        // The response of the cycle before `position` on a quality (1000k unless said) has come in.
        function cursorAt(position, label = 'video_1000k', streamId = 'stream-1') {
            bus.trigger(Events.FRAGMENT_LOADING_COMPLETED, {
                sender: { context: 'test' },
                request: {
                    full: true, buffer: false, padding: false, trail: false, index: 0, cyclePosition: position - 1,
                    mediaType: 'video', type: 'MediaSegment', quality: 0, duration: 2, startTime: 0,
                    mediaStartTime: 0, originalRange: null, range: null, bandwidth: 1000000, adaptationIndex: 0,
                    timescale: 1, availabilityStartTime: 0, availabilityEndTime: Infinity,
                    availabilityTimeComplete: true, wallStartTime: 0, replacementNumber: 0, replacementTime: 0,
                    representation: {
                        id: label, bandwidth: label === 'video_1000k' ? 1000000 : 2000000,
                        adaptation: { index: 0, period: { index: 0, start: 0, duration: 10 } },
                        mediaInfo: { type: 'video', streamInfo: { id: streamId } }
                    },
                    isInitializationRequest: () => false
                },
                response: new ArrayBuffer(8),
                error: null
            }, { streamId });
        }

        function holds(from, to, bufferLevel, streamId = 'stream-1') {
            return handler.shouldHoldSwitch(streamId, 'video', from, to,
                { bufferLevel, throughputInKbit: 1600, latencyInMs: 12.5 });
        }

        const r1000 = representation('video_1000k', 1000000);
        const r2000 = representation('video_2000k', 2000000);

        // The floor the video stream's last resume was made for (DashHandler.getSwitchFloor), and the same for a
        // second stream, a period loading while the first plays.
        let switchFloor = -Infinity;
        let loadingSwitchFloor = -Infinity;

        function videoProcessor(floor) {
            return {
                getScheduleController: () => ({
                    startScheduleTimer: () => {}, setShouldCheckPlaybackQuality: () => {}
                }),
                getType: () => 'video',
                getBufferController: () => ({ onPaddingLoaded: () => {} }),
                getDashHandler: () => ({ getSwitchFloor: floor })
            };
        }

        function makeHandler() {
            const playing = videoProcessor(() => switchFloor);
            const loading = videoProcessor(() => loadingSwitchFloor);
            const created = DodgeHandler(context).create({
                eventBus: bus,
                events: Events,
                settings,
                streamController: streamControllerMock({
                    getActiveStreamProcessors: () => [playing],
                    getStreamById: (id) => ({ 'stream-1': { getStreamProcessors: () => [playing] },
                        'stream-2': { getStreamProcessors: () => [loading] } })[id] || null
                }),
                mediaPlayer: mediaPlayerMock(context)
            });
            created.registerEvents();
            return created;
        }

        beforeEach(function () {
            bus = EventBus(context).getInstance();
            settings = Settings(context).getInstance();
            settings.update({ dodge: { scheduleWaitBase: 25, scheduleWaitRandom: 25 } });
            switchFloor = -Infinity;
            loadingSwitchFloor = -Infinity;
            handler = makeHandler();
        });

        afterEach(function () {
            handler.reset();
            settings.reset();
        });

        // A later period's stream, one request a segment: its first cycle releases segment 0, so before any response
        // the plan still has every buffer directive to go.
        it('does not take a plan whose first cycle releases a segment for one whose buffer directives have all gone out', function () {
            const own = (label) => ({ label, init: [{ range: '0-855' }],
                data: [{ index: 0, range: '0-99999', buffer: true }, { index: 1, range: '0-99999', buffer: true }] });
            handler.tryProcessExtendedManifest(JSON.stringify({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [own('video_1000k'), own('video_2000k')]
            }));
            expect(holds(r2000, r1000, 0)).to.be.false; // jshint ignore:line
        });

        it('holds a switch up, once playback has begun, while the buffer does not cover the refetch and a segment', function () {
            load(1);
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            cursorAt(4);
            expect(holds(r1000, r2000, 3.1)).to.be.true; // jshint ignore:line
            expect(holds(r1000, r2000, 3.3)).to.be.false; // jshint ignore:line
        });

        // ABR is consulted at every data buffer directive (SW-2), the demoted ones of a resume's
        // refetch included. A switch made there resumes for the floor that refetch is for (SW-3),
        // which the cursor has not reached, so it is priced from that floor. With three bursts of
        // prefetch every resume here starts at cycle 0: from the cursor at 2 (floor 1) the
        // refetch would run to cycle 3, 250 kB in four requests, 1.45 s; for floor 3 it
        // runs to cycle 7, 450 kB in eight, 2.65 s; the init cycle adds 0.05 s to each.
        it('prices a switch made during a refetch from the floor that refetch resumes for, not from the cursor', function () {
            load(3);
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            cursorAt(2);
            expect(holds(r1000, r2000, 4)).to.be.false; // jshint ignore:line
            switchFloor = 3;
            expect(holds(r1000, r2000, 4)).to.be.true; // jshint ignore:line
            expect(holds(r1000, r2000, 4.8)).to.be.false; // jshint ignore:line
            // A floor the cursor has passed changes nothing.
            switchFloor = 0;
            expect(holds(r1000, r2000, 4)).to.be.false; // jshint ignore:line
        });

        // A period loading while an earlier one plays is priced from its own resume, not the playing period's.
        it('prices a switch from the floor of the stream it is asked about, not the playing stream\'s', function () {
            load(3);
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            cursorAt(2, 'video_1000k', 'stream-2');
            loadingSwitchFloor = 3;
            expect(holds(r1000, r2000, 4, 'stream-2')).to.be.true; // jshint ignore:line
        });

        it('never holds a switch down: staying would drain the buffer faster', function () {
            load(1);
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            cursorAt(4);
            expect(holds(r2000, r1000, 0)).to.be.false; // jshint ignore:line
        });

        it('never holds before playback has begun while a start level holds playback through the refetch', function () {
            settings.update({ streaming: { buffer: { initialBufferLevel: 3 } } });
            load(1);
            cursorAt(4);
            expect(holds(r1000, r2000, 0)).to.be.false; // jshint ignore:line
        });

        it('holds a switch up before playback has begun without a start level, since playback begins with the first segment', function () {
            load(1);
            cursorAt(4);
            expect(holds(r1000, r2000, 3.1)).to.be.true; // jshint ignore:line
            expect(holds(r1000, r2000, 3.3)).to.be.false; // jshint ignore:line
        });

        it('never holds a stream without prefetchBursts, which resumes at the burst of the segment it needs', function () {
            load(undefined);
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            cursorAt(4);
            expect(holds(r1000, r2000, 0)).to.be.false; // jshint ignore:line
        });

        it('holds every switch, down too, once every segment has been released', function () {
            // Nothing new can come of it, and the new representation's init, which
            // the runtime does not fetch again once the plan is done (SW-6), would
            // leave the stream without an end.
            load(1);
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            cursorAt(9);
            cursorAt(9, 'video_2000k');
            expect(holds(r1000, r2000, 100)).to.be.true; // jshint ignore:line
            expect(holds(r2000, r1000, 0)).to.be.true; // jshint ignore:line
        });

        it('holds a switch of a stream without prefetchBursts once every segment has been released', function () {
            load(undefined);
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            cursorAt(9, 'video_2000k');
            expect(holds(r2000, r1000, 0)).to.be.true; // jshint ignore:line
        });

        // Two members of a set at the same cursor, one in its trailing padding (every
        // segment released) and one still with a segment to release: the plan's sizes
        // and buffer directives are the same in both, so must be the guard's answers.
        // Until the last buffer directive the plan still has requests whose wire a
        // switch changes; past it, every switch waits in both.
        const LONG = [
            { index: 0, range: '0-49999' }, { index: 0, range: '50000-99999', buffer: true },
            { index: 1, range: '0-49999' }, { index: 1, range: '50000-99999', buffer: true },
            { index: 2, range: '0-49999' }, { index: 2, range: '50000-99999', buffer: true },
            { index: 3, range: '0-49999' }, { index: 3, range: '50000-99999', buffer: true }
        ];
        const SHORT = [
            { index: 0, range: '0-49999' }, { index: 0, range: '50000-99999', buffer: true },
            { index: 1, range: '0-49999' }, { index: 1, range: '50000-99999', buffer: true },
            { index: 1, range: '0-49999', padding: true }, { index: 1, range: '50000-99999', padding: true, buffer: true },
            { index: 1, range: '0-49999', padding: true }, { index: 1, range: '50000-99999', padding: true, buffer: true }
        ];

        function answers(data, position, cases) {
            handler.reset();
            handler = makeHandler();
            handler.tryProcessExtendedManifest(JSON.stringify({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: ['video_1000k', 'video_2000k'].map(label => ({ label, init: [{ range: '0-855' }], data, prefetchBursts: 1 }))
            }));
            bus.trigger(Events.PLAYBACK_PLAYING, { playingTime: 0 });
            cursorAt(position);
            cursorAt(position, 'video_2000k');
            return cases.map(([from, to, level]) => holds(from, to, level));
        }

        it('answers alike for a member in its trailing padding and one with a segment still to release', function () {
            // A switch down, a switch up the buffer covers, and one it does not.
            const cases = [[r2000, r1000, 0], [r1000, r2000, 100], [r1000, r2000, 0]];
            for (const position of [5, 6, 7]) {
                const long = answers(LONG, position, cases);
                const short = answers(SHORT, position, cases);
                expect(short, 'cursor ' + position).to.deep.equal(long);
                expect(long, 'cursor ' + position).to.deep.equal([false, false, true]);
            }
        });

        it('holds every switch in both once no buffer directive is left', function () {
            const cases = [[r2000, r1000, 0], [r1000, r2000, 100]];
            const long = answers(LONG, 8, cases);
            const short = answers(SHORT, 8, cases);
            expect(long).to.deep.equal([true, true]);
            expect(short).to.deep.equal([true, true]);
        });
    });
});
